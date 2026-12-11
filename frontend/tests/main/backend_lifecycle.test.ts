// Packaging P1-4~P1-7 — BackendLifecycleManager 骨架单测。
//
// 覆盖三轴 (真机 spawn / waitReady / SIGTERM 留给后续 dogfood):
//   (a) start() 仅在 packaged 模式 spawn, 且注入三 env + cwd=DATA_ROOT;
//   (b) waitReady() 就绪判定: ready / 锁表(busy)退避 / 缺表→超时返回 false;
//   (c) stop() 发 SIGTERM, 超时升级 SIGKILL。
//
// 全部 mock 掉 child_process.spawn / better-sqlite3 / electron / cli_runner / db,
// 不触碰真实进程或 SQLite 文件。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { EventEmitter } from 'events'
// vi.mock('fs') 下面会 hoist; 这里 import 拿到的是 mock 版 (用于断言 drain 落盘调用)。
// mkdtempSync/rmSync/writeFileSync 未被 mock 覆盖 (spread actual 透传) → 真实 fs,
// 供 readDbIntegrityFailure 的真实临时文件测试用。
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { fileURLToPath } from 'url'

// ---- electron app mock (isPackaged 可切换) ---------------------------------

const appMock = { isPackaged: false } as {
  isPackaged: boolean
  on: ReturnType<typeof vi.fn>
  quit: ReturnType<typeof vi.fn>
}
// before-quit 钩子收集器 + quit 放行断言点 (registerBackendQuitHook 等 stop 后补发 app.quit)
appMock.on = vi.fn()
appMock.quit = vi.fn()

// serve-api 软门控就绪时会向所有窗口广播 'mailagent:api-ready' (速赢包 §4b) → 需要
// BrowserWindow.getAllWindows。fakeWindows 由各测试填, 默认空数组 (无窗口 = 不发)。
const windowSend = vi.fn()
const fakeWindows: Array<{ isDestroyed(): boolean; webContents: { send: typeof windowSend } }> = []
const browserWindowMock = { getAllWindows: () => fakeWindows }

vi.mock('electron', () => ({ app: appMock, BrowserWindow: browserWindowMock }))

// ---- child_process.spawn mock ----------------------------------------------

interface FakeChild extends EventEmitter {
  kill: ReturnType<typeof vi.fn>
  killed: boolean
  /** 仿真实 ChildProcess.pid — F2 排除名单 (start() 收集自家活子进程 pid) 断言用。 */
  pid: number
  /** 仿真实 ChildProcess: stdio=['ignore','pipe','pipe'] → stdout/stderr 是可读流。
   *  attachLogDrain 必须挂 .on('data') 抽干它们 (防 pipe 背压死锁), 测试据此断言消费。 */
  stdout: EventEmitter
  stderr: EventEmitter
}

const spawnCalls: Array<{ bin: string; args: string[]; opts: Record<string, unknown> }> = []
let lastChild: FakeChild | null = null
/** 多 service 测试: 按子命令 (serve / serve-api) 取对应 fake child。 */
const childByArgs = new Map<string, FakeChild>()
function childFor(arg: 'serve' | 'serve-api'): FakeChild {
  const c = childByArgs.get(arg)
  if (!c) throw new Error(`no spawned child for "${arg}"`)
  return c
}

let _nextFakePid = 40_000

function makeFakeChild(): FakeChild {
  const ee = new EventEmitter() as FakeChild
  ee.pid = _nextFakePid++
  // 仿真实 Node: kill() 成功发出信号后把 killed 置 true (表示"信号已发送", 不是
  // "进程已退出")。stop() 必须靠 'exit' 事件而非 child.killed 判断进程是否真退出 —
  // 这个 fake 行为能抓住误用 child.killed 做 SIGKILL 升级条件的回归 (codex #4)。
  ee.kill = vi.fn((_sig?: string) => {
    ee.killed = true
    return true
  })
  ee.killed = false
  // pipe drain 的消费目标。真实 ChildProcess 的 stdout/stderr 也是 EventEmitter
  // (Readable)。attachLogDrain 会 child.stdout?.on('data', ...) —— 给真 EventEmitter
  // 让「消费者已挂上」可被 listenerCount('data') 断言 (防 pipe 背压死锁回归)。
  ee.stdout = new EventEmitter()
  ee.stderr = new EventEmitter()
  return ee
}

vi.mock('child_process', () => ({
  spawn: vi.fn((bin: string, args: string[], opts: Record<string, unknown>) => {
    spawnCalls.push({ bin, args, opts })
    lastChild = makeFakeChild()
    childByArgs.set(args[0], lastChild)
    return lastChild
  }),
  // killStaleBackendListeners 默认 io.run = execFileSync (真实 lsof/ps)。单测全部注入
  // io.run, 此 mock 仅保证「谁忘了注入」会拿到可断言的 vi.fn 而非真跑系统命令。
  execFileSync: vi.fn(() => {
    throw new Error('execFileSync mocked: inject io.run in tests')
  })
}))

// ---- fs mock (log drain 落盘流; 不碰真实磁盘) -------------------------------
//
// attachLogDrain 用 mkdirSync(DATA_ROOT/logs) + createWriteStream(.../*.log) 抽干
// stdout/stderr。测试里 DATA_ROOT=/fake/... 不存在, 真 fs 会 ENOENT。把这三个写操作
// 换成 no-op fake stream, 让 drain 走「成功接上」路径 (而非 catch 里 resume() 丢弃),
// 这样能断言 child.stdout/stderr 确实被 on('data') 消费。existsSync 仍透传真实 (probeDbReady
// / db.ts 路径判断用 — 但 db 已整体 mock, 这里 existsSync 透传不影响)。
const fakeWriteStream = () => ({
  write: vi.fn(),
  end: vi.fn()
})
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>()
  return {
    ...actual,
    mkdirSync: vi.fn(),
    createWriteStream: vi.fn(() => fakeWriteStream())
  }
})

// ---- http.get mock (serve-api probeApiHealth 用) ----------------------------
//
// probeApiHealth 用 `import { get as httpGet } from 'http'` 发真实 GET /api/health。
// 这里把它换成可编程 fake: 每个 probeApiHealth 单测设 `httpHandler` 决定本次响应
// (200+ok / 非200 / ECONNREFUSED / 超时 / 坏 JSON)。registry 多 service 测试不依赖
// 它 (统一注入 apiProbe), 故这层 mock 对那些测试无副作用。
type HttpScenario =
  | { kind: 'json'; statusCode: number; body: string }
  | { kind: 'refused' }
  | { kind: 'timeout' }
let httpHandler: HttpScenario = { kind: 'refused' }

interface FakeReq extends EventEmitter {
  destroy: ReturnType<typeof vi.fn>
}
interface FakeRes extends EventEmitter {
  statusCode: number
  setEncoding: (enc: string) => void
  resume: ReturnType<typeof vi.fn>
  destroy: ReturnType<typeof vi.fn>
}

const httpGetMock = vi.fn((_opts: unknown, cb?: (res: FakeRes) => void): FakeReq => {
  const req = new EventEmitter() as FakeReq
  req.destroy = vi.fn(() => {
    // 真实 http: req.destroy() 触发 'error' (ECONNRESET-ish)。probeApiHealth 的
    // timeout handler 调 req.destroy() 后靠这条 'error' 收敛成 false。
    queueMicrotask(() => req.emit('error', new Error('socket destroyed')))
  })
  const scenario = httpHandler
  if (scenario.kind === 'refused') {
    // uvicorn 还没 bind → ECONNREFUSED 走 req 'error'。
    queueMicrotask(() => req.emit('error', new Error('connect ECONNREFUSED 127.0.0.1:8200')))
    return req
  }
  if (scenario.kind === 'timeout') {
    // 不回 response, 模拟 socket timeout → probeApiHealth req.on('timeout') 触发。
    queueMicrotask(() => req.emit('timeout'))
    return req
  }
  // json 场景: 构造 fake response, 异步喂 data/end。
  const res = new EventEmitter() as FakeRes
  res.statusCode = scenario.statusCode
  res.setEncoding = () => {}
  res.resume = vi.fn()
  res.destroy = vi.fn()
  queueMicrotask(() => {
    cb?.(res)
    queueMicrotask(() => {
      if (scenario.body) res.emit('data', scenario.body)
      res.emit('end')
    })
  })
  return req
})

vi.mock('http', () => ({
  get: (opts: unknown, cb?: (res: FakeRes) => void) => httpGetMock(opts, cb)
}))

// ---- cli_runner / db mocks (bin + 路径解析) --------------------------------

vi.mock('../../src/electron/main/cli_runner', () => ({
  getMailagentBin: () => '/fake/Resources/python/bin/mailagent',
  // 08-12 win-port: spawnService 改经 getMailagentCommand (非 win 打包态语义 =
  // {exe: getMailagentBin(), argsPrefix: []}), mock 保持既有 call.bin 断言不变。
  getMailagentCommand: () => ({
    exe: '/fake/Resources/python/bin/mailagent',
    argsPrefix: [] as string[]
  })
}))

vi.mock('../../src/electron/main/db', () => ({
  resolveDataRoot: () => '/fake/DATA_ROOT',
  resolveDbPath: () => '/fake/DATA_ROOT/data/sync_store.db'
}))

import type { ReadinessResult } from '../../src/electron/main/backend_lifecycle'

// ---- 被测模块 (mock 后再 import) -------------------------------------------

const {
  BackendLifecycleManager,
  EXPECTED_DB_VERSION,
  REQUIRED_TABLES,
  DEFAULT_API_PORT,
  DEFAULT_SSE_PORT,
  DB_INTEGRITY_MARKER_FILENAME,
  LOG_ROTATION_KEEP,
  STALE_CMD_MARKER,
  killStaleBackendListeners,
  probeApiHealth,
  readDbIntegrityFailure,
  resolveSsePort,
  rotateLogChain,
  registerBackendQuitDrain,
  registerBackendQuitHook,
  registerBackendStopHook,
  _resetBackendLifecycleForTests
} = await import('../../src/electron/main/backend_lifecycle')

beforeEach(() => {
  appMock.isPackaged = false
  spawnCalls.length = 0
  lastChild = null
  childByArgs.clear()
  // 默认 serve-api gate **关** → 既有单测走「serve-only」向后兼容 lane (行为与改造前
  // 逐字节一致: 只 spawn serve, 不触 http probe)。开 serve-api 的多 service 测试在各自
  // describe 内 enableGate() (删 MAILAGENT_REMOTE_ACCESS_ENABLED + 设 CF_AUDIENCE)。
  process.env.MAILAGENT_REMOTE_ACCESS_ENABLED = 'false'
  delete process.env.MAILAGENT_API_PORT
  // D1: serveApiEnabled() 只看 MAILAGENT_REMOTE_ACCESS_ENABLED (serve-api 是 Electron
  // 本地写面, 本地 token 恒可用, 不再要求 CF_AUDIENCE)。beforeEach 设 flag='false' → gate
  // off, 既有单测走 serve-only 向后兼容 lane; 多 service 测试在 describe 内 enableGate()
  // (删 flag → serveApiEnabled true)。CF_AUDIENCE 仅影响 serveApiEnv 透传 (远程 CF 腿) +
  // 相关 env 注入断言, 不再 gate spawn。
  delete process.env.CF_AUDIENCE
  delete process.env.CF_TEAM_DOMAIN
  delete process.env.MAILAGENT_API_ALLOWED_EMAIL
  delete process.env.MAILAGENT_MEM_LIMIT_MB // 防宿主 env 污染 buildBaseEnv 默认值断言
  delete process.env.MAILAGENT_AI_GATEWAY_PORT // task A: 防宿主 env 污染 gateway 端口默认断言
  httpHandler = { kind: 'refused' } // 默认: uvicorn 没起, probe 失败
  _resetBackendLifecycleForTests()
})

afterEach(() => {
  delete process.env.MAILAGENT_REMOTE_ACCESS_ENABLED
  delete process.env.MAILAGENT_API_PORT
  delete process.env.SSE_LOCAL_PORT
  delete process.env.CF_AUDIENCE
  delete process.env.CF_TEAM_DOMAIN
  delete process.env.MAILAGENT_API_ALLOWED_EMAIL
  delete process.env.MAILAGENT_MEM_LIMIT_MB
  delete process.env.MAILAGENT_AI_GATEWAY_PORT
  vi.clearAllMocks()
})

// 就绪判据 helper — 构造 probe 返回值
function readyResult(over: Partial<ReadinessResult> = {}): ReadinessResult {
  return { ...okResult(), ...over }
}
function okResult(): ReadinessResult {
  return {
    ready: true,
    dbAccessible: true,
    dbVersion: EXPECTED_DB_VERSION,
    missingTables: [],
    busy: false
  }
}

describe('BackendLifecycleManager.start — env 注入 + dev 不接管', () => {
  test('dev 模式 (isPackaged=false) 不 spawn', () => {
    appMock.isPackaged = false
    const mgr = new BackendLifecycleManager()
    mgr.start()
    expect(spawnCalls).toHaveLength(0)
    expect(mgr.isManaged()).toBe(false)
  })

  test('packaged 模式 spawn `mailagent serve`, cwd=DATA_ROOT, 注入三 env', () => {
    appMock.isPackaged = true
    const mgr = new BackendLifecycleManager()
    mgr.start()

    expect(spawnCalls).toHaveLength(1)
    const call = spawnCalls[0]
    expect(call.bin).toBe('/fake/Resources/python/bin/mailagent')
    expect(call.args).toEqual(['serve'])
    expect(call.opts.cwd).toBe('/fake/DATA_ROOT')

    const env = call.opts.env as NodeJS.ProcessEnv
    expect(env.MAILAGENT_PROJECT_ROOT).toBe('/fake/DATA_ROOT')
    expect(env.MAILAGENT_ENV_FILE).toBe('/fake/DATA_ROOT/.env')
    expect(env.SYNC_STORE_DB_PATH).toBe('/fake/DATA_ROOT/data/sync_store.db')
  })

  test('packaged 模式重复 start 幂等 (不二次 spawn)', () => {
    appMock.isPackaged = true
    const mgr = new BackendLifecycleManager()
    mgr.start()
    mgr.start()
    expect(spawnCalls).toHaveLength(1)
  })
})

describe('BackendLifecycleManager.waitReady — 判定', () => {
  test('首次探测即 ready → true', async () => {
    appMock.isPackaged = true
    const mgr = new BackendLifecycleManager({ pollIntervalMs: 1, readyTimeoutMs: 1000 })
    const probe = vi.fn(() => readyResult())
    await expect(mgr.waitReady(probe)).resolves.toBe(true)
    expect(probe).toHaveBeenCalledTimes(1)
    expect(mgr.getState()).toBe('ready')
  })

  test('锁表 (busy) 先退避, 后续 ready → true (轮询多次)', async () => {
    appMock.isPackaged = true
    const mgr = new BackendLifecycleManager({ pollIntervalMs: 1, readyTimeoutMs: 1000 })
    const probe = vi
      .fn()
      .mockReturnValueOnce(readyResult({ ready: false, busy: true, dbVersion: null }))
      .mockReturnValueOnce(readyResult({ ready: false, missingTables: [...REQUIRED_TABLES] }))
      .mockReturnValueOnce(readyResult())
    await expect(mgr.waitReady(probe)).resolves.toBe(true)
    expect(probe).toHaveBeenCalledTimes(3)
  })

  test('始终缺表 → 超时返回 false (不死循环)', async () => {
    appMock.isPackaged = true
    const mgr = new BackendLifecycleManager({ pollIntervalMs: 1, readyTimeoutMs: 20 })
    const probe = vi.fn(() =>
      readyResult({ ready: false, missingTables: ['email_outbox'], dbVersion: EXPECTED_DB_VERSION })
    )
    await expect(mgr.waitReady(probe)).resolves.toBe(false)
    expect(probe.mock.calls.length).toBeGreaterThan(0)
  })

  test('db_version 不匹配 → not ready', async () => {
    appMock.isPackaged = true
    const mgr = new BackendLifecycleManager({ pollIntervalMs: 1, readyTimeoutMs: 15 })
    const probe = vi.fn(() => readyResult({ ready: false, dbVersion: EXPECTED_DB_VERSION - 1 }))
    await expect(mgr.waitReady(probe)).resolves.toBe(false)
  })
})

describe('BackendLifecycleManager.stop — SIGTERM', () => {
  test('packaged: stop 发 SIGTERM, 子进程及时退出不 SIGKILL', async () => {
    appMock.isPackaged = true
    const mgr = new BackendLifecycleManager({ stopGraceMs: 1000 })
    mgr.start()
    const child = lastChild!
    const stopP = mgr.stop()
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
    // 模拟子进程优雅退出
    child.emit('exit', 0, null)
    await stopP
    expect(child.kill).not.toHaveBeenCalledWith('SIGKILL')
    expect(mgr.getState()).toBe('stopped')
  })

  test('packaged: 额外停止钩子（DavMail）等后台进程退出后才跑，进行中的日历写入还要用它', async () => {
    appMock.isPackaged = true
    _resetBackendLifecycleForTests()
    const hook = vi.fn(() => Promise.resolve())
    registerBackendStopHook(hook)
    const mgr = new BackendLifecycleManager({ stopGraceMs: 1000 })
    mgr.start()
    const child = lastChild!
    const stopP = mgr.stop()
    await new Promise((r) => setTimeout(r, 0))
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
    expect(hook).not.toHaveBeenCalled()
    child.emit('exit', 0, null)
    await stopP
    expect(hook).toHaveBeenCalledTimes(1)
    _resetBackendLifecycleForTests()
  })

  test('packaged: 优雅退出超时 → 升级 SIGKILL', async () => {
    vi.useFakeTimers()
    appMock.isPackaged = true
    const mgr = new BackendLifecycleManager({ stopGraceMs: 100 })
    mgr.start()
    const child = lastChild!
    const stopP = mgr.stop()
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
    // 不 emit exit, 让 grace 超时 → 升级 SIGKILL
    await vi.advanceTimersByTimeAsync(150)
    expect(child.kill).toHaveBeenCalledWith('SIGKILL')
    // SIGKILL 后进程退出: stop() 现在会等真正 exit 再返回 (防 cpSync 与濒死后端 race),
    // 模拟内核回收进程 → 触发 exit, stopP 随即 resolve (不必走 SIGKILL_WAIT_MS 上限)。
    child.emit('exit', null, 'SIGKILL')
    await stopP
    expect(mgr.getState()).toBe('stopped')
    vi.useRealTimers()
  })

  test('dev 模式: 无子进程时 stop 安全 no-op', async () => {
    appMock.isPackaged = false
    const mgr = new BackendLifecycleManager()
    mgr.start()
    await expect(mgr.stop()).resolves.toBeUndefined()
    expect(mgr.getState()).toBe('stopped')
  })
})

// ===========================================================================
// V2 远程访问 — serve-api 多 service 化
// ===========================================================================

// 多 service 测试统一注入一个不触真实 http 的 apiProbe (默认返 false), 各测试按需覆盖,
// 避免软门控后台轮询打真实 socket / 拖到 apiReadyTimeout。
function neverReadyApiProbe(): () => Promise<boolean> {
  return vi.fn(async () => false)
}

// 构造 gate-on manager 的默认 opts: 注入恒 false 的 apiProbe + 极短软门控超时, 让
// fire-and-forget 的 waitApiReady 快速收敛 (不在测试结束后留 30s background poll)。
function fastApiOpts(extra: Record<string, unknown> = {}) {
  return { pollIntervalMs: 1, apiReadyTimeoutMs: 5, apiProbe: neverReadyApiProbe(), ...extra }
}

describe('serve-api gate — 向后兼容 (gate off → 只 spawn serve)', () => {
  test('gate off (MAILAGENT_REMOTE_ACCESS_ENABLED=false): packaged 只 spawn serve, 不 spawn serve-api', () => {
    appMock.isPackaged = true
    process.env.MAILAGENT_REMOTE_ACCESS_ENABLED = 'false'
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    // 与改造前逐字节一致: 只有 serve 一个进程。
    expect(spawnCalls).toHaveLength(1)
    expect(spawnCalls[0].args).toEqual(['serve'])
    expect(childByArgs.has('serve-api')).toBe(false)
  })

  test('gate off: getState 聚合只看 serve (serve ready → ready, 不被 disabled serve-api 影响)', async () => {
    appMock.isPackaged = true
    process.env.MAILAGENT_REMOTE_ACCESS_ENABLED = 'false'
    const mgr = new BackendLifecycleManager({
      pollIntervalMs: 1,
      readyTimeoutMs: 1000,
      apiProbe: neverReadyApiProbe()
    })
    mgr.start()
    await mgr.waitReady(() => readyResult())
    expect(mgr.getState()).toBe('ready')
  })
})

describe('serve-api gate — 默认开 (gate on → spawn serve + serve-api)', () => {
  // gate-on = 开关默认开 (删 flag) + CF_AUDIENCE 已配 (risk #2: 缺它 serve-api 不放行)。
  function enableGate() {
    delete process.env.MAILAGENT_REMOTE_ACCESS_ENABLED // 默认开
    process.env.CF_AUDIENCE = 'aud-test-tag'
  }

  test('packaged 默认开: spawn serve + serve-api 两个进程, args 正确', () => {
    appMock.isPackaged = true
    enableGate()
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    expect(spawnCalls).toHaveLength(2)
    const argsList = spawnCalls.map((c) => c.args)
    expect(argsList).toContainEqual(['serve'])
    expect(argsList).toContainEqual(['serve-api'])
  })

  test('serve-api spawn 注入三 env + MAILAGENT_API_PORT (默认 8200), cwd=DATA_ROOT', () => {
    appMock.isPackaged = true
    enableGate()
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    const apiCall = spawnCalls.find((c) => c.args[0] === 'serve-api')!
    expect(apiCall.bin).toBe('/fake/Resources/python/bin/mailagent')
    expect(apiCall.opts.cwd).toBe('/fake/DATA_ROOT')
    const env = apiCall.opts.env as NodeJS.ProcessEnv
    // 与 serve 同款三 env 注入。
    expect(env.MAILAGENT_PROJECT_ROOT).toBe('/fake/DATA_ROOT')
    expect(env.MAILAGENT_ENV_FILE).toBe('/fake/DATA_ROOT/.env')
    expect(env.SYNC_STORE_DB_PATH).toBe('/fake/DATA_ROOT/data/sync_store.db')
    // serve-api 额外注入端口。
    expect(env.MAILAGENT_API_PORT).toBe(String(DEFAULT_API_PORT))
  })

  test('MAILAGENT_API_PORT 自定义端口透传给 serve-api', () => {
    appMock.isPackaged = true
    enableGate()
    process.env.MAILAGENT_API_PORT = '9300'
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    const apiCall = spawnCalls.find((c) => c.args[0] === 'serve-api')!
    const env = apiCall.opts.env as NodeJS.ProcessEnv
    expect(env.MAILAGENT_API_PORT).toBe('9300')
  })

  test('serve 的 env 不带 MAILAGENT_API_PORT (端口只注入 serve-api)', () => {
    appMock.isPackaged = true
    enableGate()
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    const serveCall = spawnCalls.find((c) => c.args[0] === 'serve')!
    const env = serveCall.opts.env as NodeJS.ProcessEnv
    expect(env.MAILAGENT_API_PORT).toBeUndefined()
  })

  // task A — 远程 web 切 AI SDK: serve-api 的 ai_gateway_proxy 据 MAILAGENT_AI_GATEWAY_PORT 把
  // web 的 chat 请求转发到同机 loopback gateway。值 = resolveAiGatewayPort()（env 覆盖否则 8300），
  // 与 index.ts 注入 renderer 的 ?aiGatewayPort= / gateway listen 端口同一单源。
  test('serve-api 注入 MAILAGENT_AI_GATEWAY_PORT (默认 8300, 与 gateway 同源)', () => {
    appMock.isPackaged = true
    enableGate()
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    const apiCall = spawnCalls.find((c) => c.args[0] === 'serve-api')!
    const env = apiCall.opts.env as NodeJS.ProcessEnv
    expect(env.MAILAGENT_AI_GATEWAY_PORT).toBe('8300')
  })

  test('MAILAGENT_AI_GATEWAY_PORT 自定义端口透传给 serve-api (env 覆盖)', () => {
    appMock.isPackaged = true
    enableGate()
    process.env.MAILAGENT_AI_GATEWAY_PORT = '8765'
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    const apiCall = spawnCalls.find((c) => c.args[0] === 'serve-api')!
    const env = apiCall.opts.env as NodeJS.ProcessEnv
    expect(env.MAILAGENT_AI_GATEWAY_PORT).toBe('8765')
  })

  test('serve 与 serve-api 都注入 MAILAGENT_AI_GATEWAY_PORT (后台 loopback + web proxy 共用)', () => {
    appMock.isPackaged = true
    enableGate()
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    const serveCall = spawnCalls.find((c) => c.args[0] === 'serve')!
    const env = serveCall.opts.env as NodeJS.ProcessEnv
    expect(env.MAILAGENT_AI_GATEWAY_PORT).toBe('8300')
  })

  test('dev 模式 (isPackaged=false) 即便 gate on 也不 spawn 任何进程', () => {
    appMock.isPackaged = false
    enableGate()
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    expect(spawnCalls).toHaveLength(0)
  })

  test('重复 start 幂等: serve + serve-api 各只 spawn 一次', () => {
    appMock.isPackaged = true
    enableGate()
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    mgr.start()
    expect(spawnCalls.filter((c) => c.args[0] === 'serve')).toHaveLength(1)
    expect(spawnCalls.filter((c) => c.args[0] === 'serve-api')).toHaveLength(1)
  })
})

describe('serve-api 软门控 — waitReady 只 gate serve (向后兼容硬约束)', () => {
  function enableGate() {
    delete process.env.MAILAGENT_REMOTE_ACCESS_ENABLED
    process.env.CF_AUDIENCE = 'aud-test-tag'
  }

  test('serve-api probe 永不就绪也不阻塞 waitReady (软门控): serve ready → waitReady true', async () => {
    appMock.isPackaged = true
    enableGate()
    // apiProbe 恒 false (serve-api 起不来) — waitReady 不该因此 hang/false。
    const mgr = new BackendLifecycleManager({
      pollIntervalMs: 1,
      readyTimeoutMs: 1000,
      apiReadyTimeoutMs: 20,
      apiProbe: vi.fn(async () => false)
    })
    mgr.start()
    // waitReady 只看 serve 的 SQLite probe → serve ready 即 true, 与 serve-api 无关。
    await expect(mgr.waitReady(() => readyResult())).resolves.toBe(true)
  })

  test('serve-api 起来 → getServiceState(serve-api)=ready (软门控后台轮询置位)', async () => {
    appMock.isPackaged = true
    enableGate()
    const apiProbe = vi.fn(async () => true) // uvicorn /api/health 200 ok
    const mgr = new BackendLifecycleManager({
      pollIntervalMs: 1,
      apiReadyTimeoutMs: 1000,
      apiProbe
    })
    mgr.start()
    // 软门控是 fire-and-forget; 轮一小会儿等它置 ready。
    await vi.waitFor(() => expect(mgr.getServiceState('serve-api')).toBe('ready'), { timeout: 500 })
    expect(apiProbe).toHaveBeenCalled()
  })

  test('serve-api 就绪 → 向所有窗口广播 mailagent:api-ready (renderer 据此重取被打空的 query)', async () => {
    appMock.isPackaged = true
    enableGate()
    fakeWindows.push(
      { isDestroyed: () => false, webContents: { send: windowSend } },
      // 已销毁的窗口跳过 (send 会抛 Object has been destroyed)。
      { isDestroyed: () => true, webContents: { send: windowSend } }
    )
    const mgr = new BackendLifecycleManager({
      pollIntervalMs: 1,
      apiReadyTimeoutMs: 1000,
      apiProbe: vi.fn(async () => true)
    })
    mgr.start()
    await vi.waitFor(() => expect(mgr.getServiceState('serve-api')).toBe('ready'), { timeout: 500 })
    expect(windowSend.mock.calls).toEqual([['mailagent:api-ready']])
    fakeWindows.length = 0
  })

  test('serve-api 永不就绪 → 软门控超时标 serve-api failed (只 warn, 不影响 serve)', async () => {
    appMock.isPackaged = true
    enableGate()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const mgr = new BackendLifecycleManager({
      pollIntervalMs: 1,
      apiReadyTimeoutMs: 10,
      apiProbe: vi.fn(async () => false)
    })
    mgr.start()
    await vi.waitFor(() => expect(mgr.getServiceState('serve-api')).toBe('failed'), {
      timeout: 500
    })
    // serve 仍是 starting (SQLite 未就绪, 没 emit exit) → 不受 serve-api 软失败影响。
    expect(mgr.getServiceState('serve')).toBe('starting')
    expect(warnSpy).toHaveBeenCalled()
    warnSpy.mockRestore()
  })

  test('🔴 向后兼容: serve 慢迁移 (starting) + serve-api 软失败 → getState 仍 starting (不误报 failed)', async () => {
    // 这是 onboarding.ts:883/1189 区分「真崩 vs 慢迁移」的命脉: serve-api 软失败
    // 不得把聚合状态拉成 failed, 否则 serve 还在慢迁移就被误判 E_BACKEND_FAILED。
    appMock.isPackaged = true
    enableGate()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const mgr = new BackendLifecycleManager({
      pollIntervalMs: 1,
      apiReadyTimeoutMs: 10,
      apiProbe: vi.fn(async () => false)
    })
    mgr.start()
    // 等 serve-api 软失败定型。
    await vi.waitFor(() => expect(mgr.getServiceState('serve-api')).toBe('failed'), {
      timeout: 500
    })
    // serve 没 emit exit → 仍 starting → 聚合恒 starting (serve 门控未定型, serve-api 软态不抢占)。
    expect(mgr.getServiceState('serve')).toBe('starting')
    expect(mgr.getState()).toBe('starting')
  })

  test('serve 崩溃 (emit exit) → getState failed (serve 门控定型为崩, 正常聚合)', async () => {
    appMock.isPackaged = true
    enableGate()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    // 模拟 serve 进程崩溃 (bad config → exit)。崩溃瞬间~退避 re-spawn 前的窗口 = failed。
    childFor('serve').emit('exit', 1, null)
    expect(mgr.getServiceState('serve')).toBe('failed')
    expect(mgr.getState()).toBe('failed')
    // 清理: serve 崩溃现在也排自拉起退避 timer (memleak-orphan 修复), stop() 清掉它
    // 防 timer 在后续测试中途 fire 污染共享 spawnCalls。serve child 已 null → 立即收敛;
    // serve-api child 仍在 → emit exit 让 stop 不等 grace。
    const stopP = mgr.stop()
    childFor('serve-api').emit('exit', 0, null)
    await stopP
  })
})

describe('serve-api 多 service stop — 全部 SIGTERM', () => {
  function enableGate() {
    delete process.env.MAILAGENT_REMOTE_ACCESS_ENABLED
    process.env.CF_AUDIENCE = 'aud-test-tag'
  }

  test('stop 对 serve + serve-api 两个进程都发 SIGTERM, 各退出后整体 stopped', async () => {
    appMock.isPackaged = true
    enableGate()
    const mgr = new BackendLifecycleManager({
      stopGraceMs: 1000,
      pollIntervalMs: 1,
      apiReadyTimeoutMs: 5, // 软门控快速收敛, 不留长 background poll
      apiProbe: vi.fn(async () => false)
    })
    mgr.start()
    const serveChild = childFor('serve')
    const apiChild = childFor('serve-api')

    const stopP = mgr.stop()
    expect(serveChild.kill).toHaveBeenCalledWith('SIGTERM')
    expect(apiChild.kill).toHaveBeenCalledWith('SIGTERM')
    // 两个进程都优雅退出。
    serveChild.emit('exit', 0, null)
    apiChild.emit('exit', 0, null)
    await stopP
    expect(serveChild.kill).not.toHaveBeenCalledWith('SIGKILL')
    expect(apiChild.kill).not.toHaveBeenCalledWith('SIGKILL')
    expect(mgr.getState()).toBe('stopped')
  })

  test('restart 重新 spawn serve + serve-api (env 变更两进程都 reload)', async () => {
    appMock.isPackaged = true
    enableGate()
    const mgr = new BackendLifecycleManager({
      stopGraceMs: 1000,
      pollIntervalMs: 1,
      apiReadyTimeoutMs: 5, // 软门控快速收敛, 不留长 background poll
      apiProbe: vi.fn(async () => false)
    })
    mgr.start()
    // restart = stop + start。stop 阶段对 **当前** (首批) child 发 SIGTERM; 抓住它们,
    // emit exit 让 stop 优雅收敛 (childByArgs 在 restart re-spawn 后会指向新 child, 故先抓)。
    const serveChild0 = childFor('serve')
    const apiChild0 = childFor('serve-api')
    const restartP = mgr.restart()
    serveChild0.emit('exit', 0, null)
    apiChild0.emit('exit', 0, null)
    await restartP
    // 两进程各被 spawn 两次 (首启 + restart 重启)。
    expect(spawnCalls.filter((c) => c.args[0] === 'serve')).toHaveLength(2)
    expect(spawnCalls.filter((c) => c.args[0] === 'serve-api')).toHaveLength(2)
  })
})

// ===========================================================================
// V2 整合 — pipe drain (防死锁) + DATA_ROOT/CF/SPA env 注入 + 软 gate (CF_AUDIENCE)
// ===========================================================================

describe('pipe drain — spawn 后消费 stdout/stderr (防 event loop 背压死锁)', () => {
  function enableGate() {
    delete process.env.MAILAGENT_REMOTE_ACCESS_ENABLED
    process.env.CF_AUDIENCE = 'aud-test-tag'
  }

  test('serve: spawn 后 stdout/stderr 各挂上 data 消费者 (drain 抽干)', () => {
    appMock.isPackaged = true
    // gate off → 只 serve, 聚焦 serve 单进程的 drain。
    process.env.MAILAGENT_REMOTE_ACCESS_ENABLED = 'false'
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    const serveChild = childFor('serve')
    // 🔴 核心不变量: 不消费 pipe 会背压死锁。spawn 后 stdout/stderr 必须各有 ≥1 个
    // 'data' listener (attachLogDrain 挂的)。这是 V2 上生产的头号 blocker 的回归守卫。
    expect(serveChild.stdout.listenerCount('data')).toBeGreaterThanOrEqual(1)
    expect(serveChild.stderr.listenerCount('data')).toBeGreaterThanOrEqual(1)
  })

  test('serve-api: spawn 后 stdout/stderr 各挂上 data 消费者 (drain 抽干)', () => {
    appMock.isPackaged = true
    enableGate()
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    const apiChild = childFor('serve-api')
    // serve-api 比 serve 更易触发 pipe 死锁 (每请求都 log), 必须同样被消费。
    expect(apiChild.stdout.listenerCount('data')).toBeGreaterThanOrEqual(1)
    expect(apiChild.stderr.listenerCount('data')).toBeGreaterThanOrEqual(1)
  })

  test('多 service 各落独立日志文件 (serve→backend-process.log / serve-api→api-process.log)', () => {
    appMock.isPackaged = true
    enableGate()
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    // 每 service 各建一次 logs 目录 + 各开一条独立流 (不共用 createWriteStream)。
    expect(vi.mocked(mkdirSync)).toHaveBeenCalledWith('/fake/DATA_ROOT/logs', { recursive: true })
    const streamPaths = vi.mocked(createWriteStream).mock.calls.map((c) => c[0])
    expect(streamPaths).toContainEqual('/fake/DATA_ROOT/logs/backend-process.log')
    expect(streamPaths).toContainEqual('/fake/DATA_ROOT/logs/api-process.log')
    // 两条流互不干扰 → createWriteStream 至少被调两次 (serve + serve-api)。
    expect(vi.mocked(createWriteStream).mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  test('stop 关闭落盘流 (end() 防 fd 泄漏)', async () => {
    appMock.isPackaged = true
    process.env.MAILAGENT_REMOTE_ACCESS_ENABLED = 'false'
    const mgr = new BackendLifecycleManager({ stopGraceMs: 1000, ...fastApiOpts() })
    mgr.start()
    // 抓 serve 那条 stream (createWriteStream 最近一次返回的 fake)。
    const streamResults = vi.mocked(createWriteStream).mock.results
    const lastStream = streamResults[streamResults.length - 1].value as {
      end: ReturnType<typeof vi.fn>
    }
    const serveChild = childFor('serve')
    const stopP = mgr.stop()
    serveChild.emit('exit', 0, null)
    await stopP
    expect(lastStream.end).toHaveBeenCalled()
  })
})

describe('serve-api env 注入 — MAILAGENT_DATA_ROOT / CF_* / MAILAGENT_SPA_DIR', () => {
  function enableGate() {
    delete process.env.MAILAGENT_REMOTE_ACCESS_ENABLED
    process.env.CF_AUDIENCE = 'aud-test-tag'
  }

  test('serve + serve-api 两进程都注入 MAILAGENT_DATA_ROOT (=DATA_ROOT, 锚定可写根)', () => {
    appMock.isPackaged = true
    enableGate()
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    for (const name of ['serve', 'serve-api']) {
      const call = spawnCalls.find((c) => c.args[0] === name)!
      const env = call.opts.env as NodeJS.ProcessEnv
      // 🔴 缺 MAILAGENT_DATA_ROOT 后端 DATA_ROOT fallback 到只读 .app bundle → 读不到
      // 库/附件 + 日志错锚。serve 与 serve-api 必须都注入。
      expect(env.MAILAGENT_DATA_ROOT).toBe('/fake/DATA_ROOT')
    }
  })

  test('C2: serve + serve-api 两进程都注入 MAILAGENT_LOCAL_API_TOKEN (同一非空 token)', () => {
    appMock.isPackaged = true
    enableGate()
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    const serveEnv = spawnCalls.find((c) => c.args[0] === 'serve')!.opts.env as NodeJS.ProcessEnv
    const apiEnv = spawnCalls.find((c) => c.args[0] === 'serve-api')!.opts.env as NodeJS.ProcessEnv
    // 9200 SSE 门 (serve) + 8200 dual-auth 本地腿 (serve-api) 都靠它 → 两进程必须同值非空。
    expect(serveEnv.MAILAGENT_LOCAL_API_TOKEN).toBeTruthy()
    expect(serveEnv.MAILAGENT_LOCAL_API_TOKEN).toBe(apiEnv.MAILAGENT_LOCAL_API_TOKEN)
    // 256-bit hex (randomBytes(32).toString('hex') = 64 hex chars)。
    expect(serveEnv.MAILAGENT_LOCAL_API_TOKEN).toMatch(/^[0-9a-f]{64}$/)
  })

  test('serve-api 注入 CF_AUDIENCE / CF_TEAM_DOMAIN / MAILAGENT_API_ALLOWED_EMAIL (从 process.env 透传)', () => {
    appMock.isPackaged = true
    enableGate()
    process.env.CF_TEAM_DOMAIN = 'acme.cloudflareaccess.com'
    process.env.MAILAGENT_API_ALLOWED_EMAIL = 'boss@acme.com'
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    const apiCall = spawnCalls.find((c) => c.args[0] === 'serve-api')!
    const env = apiCall.opts.env as NodeJS.ProcessEnv
    expect(env.CF_AUDIENCE).toBe('aud-test-tag')
    expect(env.CF_TEAM_DOMAIN).toBe('acme.cloudflareaccess.com')
    expect(env.MAILAGENT_API_ALLOWED_EMAIL).toBe('boss@acme.com')
  })

  test('serve-api 注入 MAILAGENT_SPA_DIR (packaged: process.resourcesPath/web)', () => {
    appMock.isPackaged = true
    enableGate()
    // resolveSpaDir 读 process.resourcesPath; 单测里给它一个值模拟打包态。
    const orig = process.resourcesPath
    Object.defineProperty(process, 'resourcesPath', {
      value: '/fake/App.app/Contents/Resources',
      configurable: true
    })
    try {
      const mgr = new BackendLifecycleManager(fastApiOpts())
      mgr.start()
      const apiCall = spawnCalls.find((c) => c.args[0] === 'serve-api')!
      const env = apiCall.opts.env as NodeJS.ProcessEnv
      expect(env.MAILAGENT_SPA_DIR).toBe('/fake/App.app/Contents/Resources/web')
    } finally {
      Object.defineProperty(process, 'resourcesPath', { value: orig, configurable: true })
    }
  })

  test('process.resourcesPath 缺失 (非 Electron 环境) → 不注入 MAILAGENT_SPA_DIR (不崩)', () => {
    appMock.isPackaged = true
    enableGate()
    // 显式模拟缺失（镜像上一个测试的 defineProperty 手法）：node runner 下
    // process.resourcesPath 本就 undefined，但 electron-as-node runner 会注入真值 →
    // 不显式清掉则本用例 runner 相关（曾是全量 electron-as-node 跑的预存假失败）。
    const orig = process.resourcesPath
    Object.defineProperty(process, 'resourcesPath', { value: undefined, configurable: true })
    try {
      const mgr = new BackendLifecycleManager(fastApiOpts())
      expect(() => mgr.start()).not.toThrow()
      const apiCall = spawnCalls.find((c) => c.args[0] === 'serve-api')!
      const env = apiCall.opts.env as NodeJS.ProcessEnv
      expect(env.MAILAGENT_SPA_DIR).toBeUndefined()
    } finally {
      Object.defineProperty(process, 'resourcesPath', { value: orig, configurable: true })
    }
  })

  test('memleak-orphan: serve + serve-api 都注入 MAILAGENT_PARENT_WATCHDOG=1 + MAILAGENT_MEM_LIMIT_MB 默认 4096', () => {
    appMock.isPackaged = true
    enableGate()
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    for (const name of ['serve', 'serve-api']) {
      const call = spawnCalls.find((c) => c.args[0] === name)!
      const env = call.opts.env as NodeJS.ProcessEnv
      // Python 侧 src/utils/parent_watchdog.py (孤儿自杀兜底) + src/utils/mem_guard.py
      // (内存水位自愈) 全靠这两个 env gate; pm2/dev 不注入 → 那边零行为变更。
      expect(env.MAILAGENT_PARENT_WATCHDOG).toBe('1')
      expect(env.MAILAGENT_MEM_LIMIT_MB).toBe('4096')
    }
  })

  test('MAILAGENT_MEM_LIMIT_MB 可被用户 .env 覆盖 (bootstrapDotenv 注入 process.env 后优先于默认 4096)', () => {
    appMock.isPackaged = true
    enableGate()
    process.env.MAILAGENT_MEM_LIMIT_MB = '8192'
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    for (const name of ['serve', 'serve-api']) {
      const call = spawnCalls.find((c) => c.args[0] === name)!
      const env = call.opts.env as NodeJS.ProcessEnv
      expect(env.MAILAGENT_MEM_LIMIT_MB).toBe('8192')
    }
  })
})

describe('serve-api gate — D1 flip (本地写面: flag 开即起, CF_AUDIENCE 不再前置)', () => {
  test('flag 开 + CF_AUDIENCE 空 (纯本地装机) → 仍 spawn serve-api (本地写面)', () => {
    appMock.isPackaged = true
    // 99% 新装用户初始态: 远程访问开关默认开, 没配 CF。D1 起 serve-api 是 Electron 写面,
    // 必须起 (C2 已放宽 auth.py import 守卫为「≥1 鉴权方式」, 本地 token 即可起, 不 crash)。
    delete process.env.MAILAGENT_REMOTE_ACCESS_ENABLED
    delete process.env.CF_AUDIENCE
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    expect(spawnCalls.filter((c) => c.args[0] === 'serve-api')).toHaveLength(1)
    expect(spawnCalls.filter((c) => c.args[0] === 'serve')).toHaveLength(1)
  })

  test('flag 开 + CF_AUDIENCE 全空白 → 仍 spawn (CF_AUDIENCE 值不再 gate spawn)', () => {
    appMock.isPackaged = true
    delete process.env.MAILAGENT_REMOTE_ACCESS_ENABLED
    process.env.CF_AUDIENCE = '   '
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    expect(spawnCalls.filter((c) => c.args[0] === 'serve-api')).toHaveLength(1)
  })

  test('flag 开 + CF_AUDIENCE 已配 → spawn serve-api (远程经 cloudflared 亦可达)', () => {
    appMock.isPackaged = true
    delete process.env.MAILAGENT_REMOTE_ACCESS_ENABLED
    process.env.CF_AUDIENCE = 'aud-real-tag'
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    expect(spawnCalls.filter((c) => c.args[0] === 'serve-api')).toHaveLength(1)
  })

  test('flag=false → 不 spawn serve-api (显式关优先, 即便 CF_AUDIENCE 已配)', () => {
    appMock.isPackaged = true
    process.env.MAILAGENT_REMOTE_ACCESS_ENABLED = 'false'
    process.env.CF_AUDIENCE = 'aud-real-tag'
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start()
    expect(spawnCalls.filter((c) => c.args[0] === 'serve-api')).toHaveLength(0)
  })
})

describe('restartService — 单独重启 serve-api 不动 serve (Settings 改远程配置用)', () => {
  function enableGate() {
    delete process.env.MAILAGENT_REMOTE_ACCESS_ENABLED
    process.env.CF_AUDIENCE = 'aud-test-tag'
  }

  test('restartService(serve-api): 只对 serve-api 发 SIGTERM + re-spawn, serve 进程不动', async () => {
    appMock.isPackaged = true
    enableGate()
    const mgr = new BackendLifecycleManager({ stopGraceMs: 1000, ...fastApiOpts() })
    mgr.start()
    const serveChild = childFor('serve')
    const apiChild0 = childFor('serve-api')

    const p = mgr.restartService('serve-api')
    apiChild0.emit('exit', 0, null) // 旧 serve-api 优雅退出
    await p

    // serve 没被 kill (不打断同步批次), serve-api re-spawn 一次。
    expect(serveChild.kill).not.toHaveBeenCalled()
    expect(apiChild0.kill).toHaveBeenCalledWith('SIGTERM')
    expect(spawnCalls.filter((c) => c.args[0] === 'serve')).toHaveLength(1) // 仅首启
    expect(spawnCalls.filter((c) => c.args[0] === 'serve-api')).toHaveLength(2) // 首启 + restart
  })

  test('restartService(serve-api) 在远程访问开关被关 (flag=false) 后 → 停了不再 spawn (gate 重读)', async () => {
    appMock.isPackaged = true
    enableGate()
    const mgr = new BackendLifecycleManager({ stopGraceMs: 1000, ...fastApiOpts() })
    mgr.start()
    const apiChild0 = childFor('serve-api')
    // 模拟 Settings 关掉远程访问开关后重启 serve-api (D1: gate 只看此开关, 不看 CF_AUDIENCE)。
    process.env.MAILAGENT_REMOTE_ACCESS_ENABLED = 'false'
    const p = mgr.restartService('serve-api')
    apiChild0.emit('exit', 0, null)
    await p
    // gate 重读 → 不再 spawn; serve-api 停留 stopped。
    expect(spawnCalls.filter((c) => c.args[0] === 'serve-api')).toHaveLength(1) // 仅首启, 无 restart spawn
    expect(mgr.getServiceState('serve-api')).toBe('stopped')
  })

  test('dev 模式 restartService no-op (不 spawn)', async () => {
    appMock.isPackaged = false
    delete process.env.MAILAGENT_REMOTE_ACCESS_ENABLED
    process.env.CF_AUDIENCE = 'aud-test-tag'
    const mgr = new BackendLifecycleManager(fastApiOpts())
    mgr.start() // dev: 不 spawn
    await mgr.restartService('serve-api')
    expect(spawnCalls).toHaveLength(0)
  })
})

describe('probeApiHealth — HTTP GET /api/health 三态 (Node http.get mock)', () => {
  test('200 + {"status":"ok"} → true', async () => {
    httpHandler = { kind: 'json', statusCode: 200, body: '{"status":"ok","schema_version":1}' }
    await expect(probeApiHealth(8200)).resolves.toBe(true)
  })

  test('200 但 status != ok → false', async () => {
    httpHandler = { kind: 'json', statusCode: 200, body: '{"status":"degraded"}' }
    await expect(probeApiHealth(8200)).resolves.toBe(false)
  })

  test('非 200 (503) → false', async () => {
    httpHandler = { kind: 'json', statusCode: 503, body: '{"status":"ok"}' }
    await expect(probeApiHealth(8200)).resolves.toBe(false)
  })

  test('200 但 body 非法 JSON → false (不 throw)', async () => {
    httpHandler = { kind: 'json', statusCode: 200, body: 'not-json<<<' }
    await expect(probeApiHealth(8200)).resolves.toBe(false)
  })

  test('ECONNREFUSED (uvicorn 没起) → false', async () => {
    httpHandler = { kind: 'refused' }
    await expect(probeApiHealth(8200)).resolves.toBe(false)
  })

  test('socket timeout → false (req.destroy 收敛)', async () => {
    httpHandler = { kind: 'timeout' }
    await expect(probeApiHealth(8200)).resolves.toBe(false)
  })
})

// ===========================================================================
// C2 — serve-api 崩溃自拉起 (指数退避 re-spawn + crash-loop 断路器)
// ===========================================================================

describe('serve-api 崩溃自拉起 — 退避 re-spawn + 断路器', () => {
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  function enableGate() {
    delete process.env.MAILAGENT_REMOTE_ACCESS_ENABLED
    process.env.CF_AUDIENCE = 'aud-test-tag'
  }
  const apiCount = () => spawnCalls.filter((c) => c.args[0] === 'serve-api').length

  test('serve-api 崩溃 (emit exit, 非 stop) → 退避后自动 re-spawn', async () => {
    appMock.isPackaged = true
    enableGate()
    const mgr = new BackendLifecycleManager({
      pollIntervalMs: 1,
      apiReadyTimeoutMs: 5,
      apiProbe: neverReadyApiProbe(),
      crashBackoffMs: [5],
      maxCrashRestarts: 5
    })
    mgr.start()
    expect(apiCount()).toBe(1)
    childFor('serve-api').emit('exit', 1, null) // 崩溃 (非 stop)
    await vi.waitFor(() => expect(apiCount()).toBe(2), { timeout: 500 })
  })

  test('断路器: 连续崩溃达上限 (maxCrashRestarts) 后不再按退避快速拉起, 改为慢速间隔后重试', async () => {
    appMock.isPackaged = true
    enableGate()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const mgr = new BackendLifecycleManager({
      pollIntervalMs: 1,
      apiReadyTimeoutMs: 5,
      apiProbe: neverReadyApiProbe(),
      crashBackoffMs: [5],
      maxCrashRestarts: 2,
      crashSlowRetryMs: 150
    })
    mgr.start() // spawn #1
    // crash #1 → re-spawn #2
    childFor('serve-api').emit('exit', 1, null)
    await vi.waitFor(() => expect(apiCount()).toBe(2), { timeout: 500 })
    // crash #2 → re-spawn #3
    childFor('serve-api').emit('exit', 1, null)
    await vi.waitFor(() => expect(apiCount()).toBe(3), { timeout: 500 })
    // crash #3 → 断路器打开: 正常退避窗口 (5ms) 内不拉起
    childFor('serve-api').emit('exit', 1, null)
    await sleep(40)
    expect(apiCount()).toBe(3)
    expect(mgr.getServiceState('serve-api')).toBe('failed')
    // 慢速间隔 (150ms) 到 → 拉起 #4
    await vi.waitFor(() => expect(apiCount()).toBe(4), { timeout: 1000 })
  })

  test('崩溃后 ready → 计数清零 (再崩仍有完整退避额度, 不被旧计数提前断路)', async () => {
    appMock.isPackaged = true
    enableGate()
    // re-spawn #2 起 apiProbe 转 true → waitApiReady 标 ready + 清零 restartAttempts。
    const apiProbe = vi.fn(async () => apiCount() >= 2)
    const mgr = new BackendLifecycleManager({
      pollIntervalMs: 1,
      apiReadyTimeoutMs: 300,
      apiProbe,
      crashBackoffMs: [5],
      maxCrashRestarts: 1 // 若计数不清零, crash#2 必被断路 (attempts 1>=1)
    })
    mgr.start() // #1
    childFor('serve-api').emit('exit', 1, null) // crash#1 → re-spawn #2 (attempts 0→1)
    await vi.waitFor(() => expect(apiCount()).toBe(2), { timeout: 500 })
    await vi.waitFor(() => expect(mgr.getServiceState('serve-api')).toBe('ready'), { timeout: 500 }) // 清零
    childFor('serve-api').emit('exit', 1, null) // crash#2 (清零后 attempts 0→1) → re-spawn #3
    await vi.waitFor(() => expect(apiCount()).toBe(3), { timeout: 500 })
  })

  test('stop() 取消退避中的 pending re-spawn (停掉后不再拉起)', async () => {
    appMock.isPackaged = true
    enableGate()
    const mgr = new BackendLifecycleManager({
      stopGraceMs: 1000,
      pollIntervalMs: 1,
      apiReadyTimeoutMs: 5,
      apiProbe: neverReadyApiProbe(),
      crashBackoffMs: [50], // 较长退避, 留出 stop() 抢先清 timer 的窗口
      maxCrashRestarts: 5
    })
    mgr.start()
    const serveChild = childFor('serve')
    childFor('serve-api').emit('exit', 1, null) // 崩溃 → 排了一个 50ms 后的 re-spawn
    const stopP = mgr.stop() // 退避未到即 stop → 应清掉 restartTimer
    serveChild.emit('exit', 0, null) // serve 优雅退出让 stop 收敛
    await stopP
    await sleep(80) // 越过退避窗口
    expect(apiCount()).toBe(1) // 无第二次 serve-api spawn
  })
})

// ===========================================================================
// memleak-orphan 修复 — serve 纳入崩溃自拉起 + before-quit 等 stop 完成
// ===========================================================================

describe('serve 崩溃自拉起 — 与 serve-api 同一退避 + 断路器 (memleak-orphan 修复)', () => {
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const serveCount = () => spawnCalls.filter((c) => c.args[0] === 'serve').length
  // gate off → serve-only lane, 聚焦 serve 的自拉起 (serve-api 不掺和)。

  test('serve 崩溃 (emit exit, 非 stop) → 退避后自动 re-spawn (邮件同步/mem_guard 退出后不再静默死)', async () => {
    appMock.isPackaged = true
    process.env.MAILAGENT_REMOTE_ACCESS_ENABLED = 'false'
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const mgr = new BackendLifecycleManager({
      pollIntervalMs: 1,
      apiReadyTimeoutMs: 5,
      apiProbe: neverReadyApiProbe(),
      crashBackoffMs: [5],
      maxCrashRestarts: 5
    })
    mgr.start()
    expect(serveCount()).toBe(1)
    childFor('serve').emit('exit', 1, null) // 崩溃 (非 stop)
    // 崩溃瞬间~re-spawn 前的窗口: failed (waitReady 若命中此窗口快速 false 是接受的取舍)。
    expect(mgr.getServiceState('serve')).toBe('failed')
    await vi.waitFor(() => expect(serveCount()).toBe(2), { timeout: 500 })
    // 🔴 getState 聚合硬约束: 自拉起 re-spawn 把 serve 置回 starting → 聚合恒 starting
    // (onboarding 靠 getState()==='failed' 区分真崩 vs 慢迁移, 自拉起期间不得误报 failed)。
    expect(mgr.getServiceState('serve')).toBe('starting')
    expect(mgr.getState()).toBe('starting')
  })

  test('断路器: serve 连续崩溃达上限后慢速等待期停在 failed, 慢速间隔后拉起, 再快崩仍走慢速', async () => {
    appMock.isPackaged = true
    process.env.MAILAGENT_REMOTE_ACCESS_ENABLED = 'false'
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const mgr = new BackendLifecycleManager({
      pollIntervalMs: 1,
      apiReadyTimeoutMs: 5,
      apiProbe: neverReadyApiProbe(),
      crashBackoffMs: [5],
      maxCrashRestarts: 2,
      crashSlowRetryMs: 150
    })
    mgr.start() // spawn #1
    childFor('serve').emit('exit', 1, null) // crash#1 → re-spawn #2
    await vi.waitFor(() => expect(serveCount()).toBe(2), { timeout: 500 })
    childFor('serve').emit('exit', 1, null) // crash#2 → re-spawn #3
    await vi.waitFor(() => expect(serveCount()).toBe(3), { timeout: 500 })
    childFor('serve').emit('exit', 1, null) // crash#3 → 断路器打开, 正常退避窗口内不拉起
    await sleep(40)
    expect(serveCount()).toBe(3)
    expect(mgr.getServiceState('serve')).toBe('failed')
    expect(mgr.getState()).toBe('failed') // 慢速等待期聚合显示 failed (onboarding 可见真崩)
    await vi.waitFor(() => expect(serveCount()).toBe(4), { timeout: 1000 }) // 慢速重试拉起 #4
    expect(mgr.getState()).toBe('starting') // re-spawn 回到 starting
    // 慢速重试不递增也不清零计数: 再快速崩 → 仍走慢速, 正常退避窗口内无 #5
    childFor('serve').emit('exit', 1, null)
    await sleep(40)
    expect(serveCount()).toBe(4)
    await mgr.stop() // 取消待定的慢速重试, 防定时器漏到后续用例
  })

  test('稳定运行达 crashStableRunMs 后退出: 即使已累计到上限, 仍清零计数并按正常退避拉起', async () => {
    appMock.isPackaged = true
    process.env.MAILAGENT_REMOTE_ACCESS_ENABLED = 'false'
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const mgr = new BackendLifecycleManager({
      pollIntervalMs: 1,
      apiReadyTimeoutMs: 5,
      apiProbe: neverReadyApiProbe(),
      crashBackoffMs: [5],
      maxCrashRestarts: 1,
      crashStableRunMs: 200, // 须远大于 vi.waitFor 默认 50ms 轮询, 否则「快崩」也会被算成稳定运行
      crashSlowRetryMs: 10_000 // 若走慢速, 下面 500ms 内必等不到 re-spawn
    })
    mgr.start() // #1
    childFor('serve').emit('exit', 1, null) // 快崩 crash#1 (attempts 0→1, 已达上限) → re-spawn #2
    await vi.waitFor(() => expect(serveCount()).toBe(2), { timeout: 500 })
    await sleep(250) // #2 存活超过 crashStableRunMs
    childFor('serve').emit('exit', 1, null) // 稳定后退出 → 清零 → 正常退避 re-spawn #3
    await vi.waitFor(() => expect(serveCount()).toBe(3), { timeout: 500 })
    // 清零后 #3 立刻快崩 → 计数重新累计到上限 → 走慢速, 正常退避窗口内无 #4
    childFor('serve').emit('exit', 1, null)
    await sleep(40)
    expect(serveCount()).toBe(3)
    await mgr.stop() // 取消待定的慢速重试
  })

  test('stop() 取消断路器打开后待定的慢速重试 (停掉后不再拉起)', async () => {
    appMock.isPackaged = true
    process.env.MAILAGENT_REMOTE_ACCESS_ENABLED = 'false'
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const mgr = new BackendLifecycleManager({
      pollIntervalMs: 1,
      apiReadyTimeoutMs: 5,
      apiProbe: neverReadyApiProbe(),
      crashBackoffMs: [5],
      maxCrashRestarts: 1,
      crashSlowRetryMs: 60
    })
    mgr.start() // #1
    childFor('serve').emit('exit', 1, null) // crash#1 → re-spawn #2
    await vi.waitFor(() => expect(serveCount()).toBe(2), { timeout: 500 })
    childFor('serve').emit('exit', 1, null) // crash#2 → 断路器打开, 排 60ms 后慢速重试
    await mgr.stop() // serve child 已 null → stop 立即收敛, 同时清 restartTimer
    await sleep(100) // 越过慢速间隔
    expect(serveCount()).toBe(2) // 无 #3
  })

  test('waitReady 标 ready → serve 崩溃计数清零 (再崩仍有完整退避额度, 不被旧计数提前断路)', async () => {
    appMock.isPackaged = true
    process.env.MAILAGENT_REMOTE_ACCESS_ENABLED = 'false'
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const mgr = new BackendLifecycleManager({
      pollIntervalMs: 1,
      readyTimeoutMs: 1000,
      apiProbe: neverReadyApiProbe(),
      crashBackoffMs: [5],
      maxCrashRestarts: 1 // 若计数不清零, crash#2 必被断路 (attempts 1>=1)
    })
    mgr.start() // #1
    childFor('serve').emit('exit', 1, null) // crash#1 (attempts 0→1) → re-spawn #2
    await vi.waitFor(() => expect(serveCount()).toBe(2), { timeout: 500 })
    await expect(mgr.waitReady(() => readyResult())).resolves.toBe(true) // ready → 清零
    expect(mgr.getServiceState('serve')).toBe('ready')
    childFor('serve').emit('exit', 1, null) // crash#2 (清零后 0→1, 不被断路) → re-spawn #3
    await vi.waitFor(() => expect(serveCount()).toBe(3), { timeout: 500 })
  })

  test('stop() 取消退避中的 serve pending re-spawn (退出后不再拉起)', async () => {
    appMock.isPackaged = true
    process.env.MAILAGENT_REMOTE_ACCESS_ENABLED = 'false'
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const mgr = new BackendLifecycleManager({
      stopGraceMs: 1000,
      pollIntervalMs: 1,
      apiReadyTimeoutMs: 5,
      apiProbe: neverReadyApiProbe(),
      crashBackoffMs: [50], // 较长退避, 留出 stop() 抢先清 timer 的窗口
      maxCrashRestarts: 5
    })
    mgr.start()
    childFor('serve').emit('exit', 1, null) // 崩溃 → 排了一个 50ms 后的 re-spawn
    await mgr.stop() // serve child 已 null (崩溃清掉) → stop 立即收敛, 同时清 restartTimer
    await sleep(80) // 越过退避窗口
    expect(serveCount()).toBe(1) // 无第二次 serve spawn
  })
})

describe('registerBackendQuitHook — before-quit 等 stop 完成 (SIGKILL 升级链 / 孤儿进程修复)', () => {
  type QuitEvent = { preventDefault: ReturnType<typeof vi.fn> }
  /** 取最近一次注册的 before-quit handler (每个测试 reset 后重新注册, 绑定当前单例 mgr)。 */
  function lastBeforeQuitHandler(): (event: QuitEvent) => void {
    const calls = appMock.on.mock.calls.filter((c) => c[0] === 'before-quit')
    expect(calls.length).toBeGreaterThan(0)
    return calls[calls.length - 1][1] as (event: QuitEvent) => void
  }

  test('打包态首次 before-quit: preventDefault + stop 被调; settle 后 app.quit 放行 (不再拦截)', async () => {
    appMock.isPackaged = true
    process.env.MAILAGENT_REMOTE_ACCESS_ENABLED = 'false' // serve-only
    const mgr = registerBackendQuitHook()
    mgr.start()
    const serveChild = childFor('serve')
    const handler = lastBeforeQuitHandler()

    const event = { preventDefault: vi.fn() }
    handler(event)
    // 🔴 必须 preventDefault + 等 stop: 旧 fire-and-forget 下 SIGTERM 发出后 main 立即
    // 退出 → 5s grace 后的 SIGKILL 升级永不执行 → 17GB 孤儿进程 (生产事故)。
    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    expect(serveChild.kill).toHaveBeenCalledWith('SIGTERM')
    expect(appMock.quit).not.toHaveBeenCalled() // stop 未 settle → 还不放行

    serveChild.emit('exit', 0, null) // 后端优雅退出 → stop settle
    await vi.waitFor(() => expect(appMock.quit).toHaveBeenCalledTimes(1))

    // stop 完成后的 before-quit (app.quit() 重新触发的那次) → 放行, 不再 preventDefault。
    const event2 = { preventDefault: vi.fn() }
    handler(event2)
    expect(event2.preventDefault).not.toHaveBeenCalled()
  })

  test('重复 before-quit (连按 Cmd+Q): 共享同一 stop promise, 不重复调度 stop()', async () => {
    appMock.isPackaged = true
    process.env.MAILAGENT_REMOTE_ACCESS_ENABLED = 'false'
    const mgr = registerBackendQuitHook()
    mgr.start()
    const serveChild = childFor('serve')
    const handler = lastBeforeQuitHandler()
    const stopSpy = vi.spyOn(mgr, 'stop')

    handler({ preventDefault: vi.fn() })
    const event2 = { preventDefault: vi.fn() }
    handler(event2) // stop settle 前再按一次 Cmd+Q
    expect(event2.preventDefault).toHaveBeenCalledTimes(1) // 仍拦截
    expect(stopSpy).toHaveBeenCalledTimes(1) // 但不重复调度

    serveChild.emit('exit', 0, null)
    await vi.waitFor(() => expect(appMock.quit).toHaveBeenCalledTimes(1)) // quit 也只补发一次
  })

  test('stop() 拒绝 (异常) → 记日志 + 仍放行 quit (退出绝不被错误卡死)', async () => {
    appMock.isPackaged = true
    process.env.MAILAGENT_REMOTE_ACCESS_ENABLED = 'false'
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const mgr = registerBackendQuitHook()
    // Once: 首次 before-quit 的 stop() 炸; 放行后补发 quit 触发的二次 handler 里
    // `void mgr.stop()` 落回真实实现 (无 child → 立即收敛), 不留 unhandled rejection。
    vi.spyOn(mgr, 'stop').mockRejectedValueOnce(new Error('boom'))
    const handler = lastBeforeQuitHandler()

    const event = { preventDefault: vi.fn() }
    handler(event)
    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(appMock.quit).toHaveBeenCalledTimes(1)) // 拒绝也放行
    expect(errSpy).toHaveBeenCalled() // 不吞错: 失败留日志

    // 放行后的 before-quit → 不再拦截 (失败也算"停妥", 不能反复拦截卡死退出)。
    const event2 = { preventDefault: vi.fn() }
    handler(event2)
    expect(event2.preventDefault).not.toHaveBeenCalled()
  })

  test('stop() hang (永不 settle) → 10s 硬上限后仍放行 quit (最后防线)', async () => {
    appMock.isPackaged = true
    process.env.MAILAGENT_REMOTE_ACCESS_ENABLED = 'false'
    vi.useFakeTimers()
    try {
      const mgr = registerBackendQuitHook()
      vi.spyOn(mgr, 'stop').mockReturnValue(new Promise<void>(() => {})) // 永不 settle
      const handler = lastBeforeQuitHandler()
      const event = { preventDefault: vi.fn() }
      handler(event)
      expect(event.preventDefault).toHaveBeenCalledTimes(1)
      expect(appMock.quit).not.toHaveBeenCalled()
      // 9.9s: 硬上限未到 → 仍在等 stop (不提前放行)。
      await vi.advanceTimersByTimeAsync(9_900)
      expect(appMock.quit).not.toHaveBeenCalled()
      // 满 10s (QUIT_STOP_HARD_CAP_MS) → hardCap 赢下 race → 放行 quit。
      await vi.advanceTimersByTimeAsync(100)
      expect(appMock.quit).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  test('登记了收尾工作: 收尾结束才停后台; 收尾失败也照常停', async () => {
    appMock.isPackaged = true
    process.env.MAILAGENT_REMOTE_ACCESS_ENABLED = 'false'
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let failDrain: (err: Error) => void = () => {}
    registerBackendQuitDrain(() => new Promise<void>((_, reject) => (failDrain = reject)))
    const mgr = registerBackendQuitHook()
    const stopSpy = vi.spyOn(mgr, 'stop').mockResolvedValue(undefined)

    lastBeforeQuitHandler()({ preventDefault: vi.fn() })
    await new Promise((r) => setTimeout(r, 10))
    expect(stopSpy).not.toHaveBeenCalled()
    expect(appMock.quit).not.toHaveBeenCalled()

    failDrain(new Error('boom'))
    await vi.waitFor(() => expect(appMock.quit).toHaveBeenCalledTimes(1))
    expect(stopSpy).toHaveBeenCalledTimes(1)
  })

  test('dev 模式 (isManaged=false): 不 preventDefault, 行为与旧版零变更', () => {
    appMock.isPackaged = false
    const mgr = registerBackendQuitHook()
    mgr.start() // dev: 不 spawn
    expect(mgr.isManaged()).toBe(false)
    const handler = lastBeforeQuitHandler()
    const event = { preventDefault: vi.fn() }
    handler(event)
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(appMock.quit).not.toHaveBeenCalled()
    expect(spawnCalls).toHaveLength(0)
  })
})

// ---- E0-WP2: DB 完整性失败 marker 读取 --------------------------------------
//
// Python 侧 (src/mail/db_safety.py) quick_check 失败时在 sync_store.db 同目录写
// db_integrity_failure.json 后 fail-fast; index.ts 在 waitReady 失败分支用
// readDbIntegrityFailure 区分「数据库损坏」vs「慢迁移/坏配置」。这里用真实临时
// 文件测 (fs mock 只覆盖 mkdirSync/createWriteStream, 读写透传真实 fs)。

describe('readDbIntegrityFailure (E0-WP2 marker)', () => {
  let tmp: string

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'ma-db-integrity-'))
  })

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  const dbPath = (): string => join(tmp, 'sync_store.db')
  const markerPath = (): string => join(tmp, DB_INTEGRITY_MARKER_FILENAME)

  test('无 marker → null (健康路径零成本)', () => {
    expect(readDbIntegrityFailure(dbPath())).toBeNull()
  })

  test('Python 写的 marker → 解析出失败详情 + backups 目录', () => {
    writeFileSync(
      markerPath(),
      JSON.stringify({
        failed: [{ db: '/data/sync_store.db', detail: 'DatabaseError: file is not a database' }],
        backups_dir: '/data/backups',
        checked_at: '2026-07-02T10:00:00+08:00'
      }),
      'utf8'
    )
    const r = readDbIntegrityFailure(dbPath())
    expect(r).not.toBeNull()
    expect(r!.failed).toEqual([
      { db: '/data/sync_store.db', detail: 'DatabaseError: file is not a database' }
    ])
    expect(r!.backupsDir).toBe('/data/backups')
    expect(r!.checkedAt).toBe('2026-07-02T10:00:00+08:00')
  })

  test('坏 JSON / 空 failed → null (不让残缺 marker 误弹框)', () => {
    writeFileSync(markerPath(), 'not-json{{', 'utf8')
    expect(readDbIntegrityFailure(dbPath())).toBeNull()

    writeFileSync(markerPath(), JSON.stringify({ failed: [] }), 'utf8')
    expect(readDbIntegrityFailure(dbPath())).toBeNull()

    writeFileSync(markerPath(), JSON.stringify({ failed: [{ detail: 42 }] }), 'utf8')
    expect(readDbIntegrityFailure(dbPath())).toBeNull()
  })

  test('marker 文件名与 Python 侧手抄一致', () => {
    // src/mail/db_safety.py INTEGRITY_MARKER_FILENAME 的镜像值 —— 改动必须两侧同步。
    expect(DB_INTEGRITY_MARKER_FILENAME).toBe('db_integrity_failure.json')
  })
})

// ===========================================================================
// E4 §4.1 — 崩溃日志滚动 shift 链 (单代 .prev → 保留最近 LOG_ROTATION_KEEP 代)
// ===========================================================================
//
// 用真实临时文件测 (fs mock 只覆盖 mkdirSync/createWriteStream, existsSync/renameSync/
// unlinkSync/readFileSync 透传真实 fs), 直接断言磁盘上各代文件的落位与内容流转。

describe('rotateLogChain (E4 §4.1 崩溃日志滚动)', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ma-log-rotate-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const write = (name: string, content: string): void => writeFileSync(join(dir, name), content)
  const read = (name: string): string | null => {
    const p = join(dir, name)
    return existsSync(p) ? readFileSync(p, 'utf8') : null
  }

  test('保留代数 = 4 (加当前活跃 log = 5 份)', () => {
    expect(LOG_ROTATION_KEEP).toBe(4)
  })

  test('shift 顺序正确: log→.1, 旧 .1→.2, 旧 .2→.3 (内容随代下推一位)', () => {
    write('backend-process.log', 'LIVE')
    write('backend-process.log.1', 'GEN1')
    write('backend-process.log.2', 'GEN2')
    rotateLogChain(join(dir, 'backend-process.log'))
    expect(read('backend-process.log')).toBeNull() // 当前 log 已轮转走
    expect(read('backend-process.log.1')).toBe('LIVE') // 当前 log → 最新一代
    expect(read('backend-process.log.2')).toBe('GEN1') // 旧 .1 下推
    expect(read('backend-process.log.3')).toBe('GEN2') // 旧 .2 下推
  })

  test('.4 (最老一代) 存在 → 被丢弃, 绝不产生 .5', () => {
    write('api-process.log', 'LIVE')
    write('api-process.log.1', 'G1')
    write('api-process.log.2', 'G2')
    write('api-process.log.3', 'G3')
    write('api-process.log.4', 'G4-OLDEST')
    rotateLogChain(join(dir, 'api-process.log'))
    expect(read('api-process.log.5')).toBeNull() // 封顶: 不越过 .4
    expect(read('api-process.log.1')).toBe('LIVE')
    expect(read('api-process.log.4')).toBe('G3') // 旧 .3 顶上 .4
    // 旧最老 G4-OLDEST 被删, 不再出现在任何一代。
    for (let i = 1; i <= LOG_ROTATION_KEEP; i++) {
      expect(read(`api-process.log.${i}`)).not.toBe('G4-OLDEST')
    }
  })

  test('全部代文件不存在 → no-op (不新建文件, 不抛)', () => {
    expect(() => rotateLogChain(join(dir, 'backend-process.log'))).not.toThrow()
    expect(read('backend-process.log')).toBeNull()
    expect(read('backend-process.log.1')).toBeNull()
  })

  test('升级兼容: 旧单代 .prev 迁进链 (.prev 比 log 老 → 落 .2), 不留永久孤儿', () => {
    write('backend-process.log', 'LIVE')
    write('backend-process.log.prev', 'OLD-PREV')
    rotateLogChain(join(dir, 'backend-process.log'))
    expect(read('backend-process.log.prev')).toBeNull() // 孤儿已迁走, 不永久残留
    expect(read('backend-process.log.1')).toBe('LIVE') // 当前 log = 最新一代
    expect(read('backend-process.log.2')).toBe('OLD-PREV') // .prev = 更老一代
  })
})

// ===========================================================================
// 启动自愈 — spawn 前清理残留 mailagent 进程 (L4 stale-listener sweep)
// (fork 02fa941c 只取这一半; quit-hook 本仓已有更完整实现, 不回港)
// ===========================================================================

describe('启动自愈 — start() spawn 前扫残留端口', () => {
  test('packaged: spawn 前以 [SSE, API] 端口调用 staleSweep (先扫后 spawn)', () => {
    appMock.isPackaged = true
    const sweep = vi.fn((_ports: number[]) => {
      expect(spawnCalls).toHaveLength(0) // 必须先扫后 spawn
      return []
    })
    const mgr = new BackendLifecycleManager({ staleSweep: sweep })
    mgr.start()
    // F2: 第二参 = 自家活子进程排除名单; 首启尚无子进程 → 空 Set。
    expect(sweep).toHaveBeenCalledWith([DEFAULT_SSE_PORT, DEFAULT_API_PORT], new Set())
    expect(spawnCalls.length).toBeGreaterThan(0)
  })

  test('dev: 不扫描 (pnpm dev 蹭 8200 不受影响)', () => {
    appMock.isPackaged = false
    const sweep = vi.fn(() => [])
    new BackendLifecycleManager({ staleSweep: sweep }).start()
    expect(sweep).not.toHaveBeenCalled()
    expect(spawnCalls).toHaveLength(0)
  })

  test('扫描抛错不阻断 spawn (fail-open, 自愈是 best-effort)', () => {
    appMock.isPackaged = true
    const sweep = vi.fn(() => {
      throw new Error('lsof unavailable')
    })
    const mgr = new BackendLifecycleManager({ staleSweep: sweep })
    mgr.start()
    expect(spawnCalls.filter((c) => c.args[0] === 'serve')).toHaveLength(1)
  })

  test('resolveSsePort: 默认 9200, SSE_LOCAL_PORT 可覆盖, 非法值回退默认', () => {
    expect(resolveSsePort()).toBe(9200)
    process.env.SSE_LOCAL_PORT = '9300'
    expect(resolveSsePort()).toBe(9300)
    process.env.SSE_LOCAL_PORT = 'not-a-number'
    expect(resolveSsePort()).toBe(9200)
  })

  test('F2: 二次 start() 把自家活子进程 pid 传进排除名单 (不会被当残留杀掉)', () => {
    appMock.isPackaged = true
    const excludeSeen: Array<number[]> = []
    const sweep = vi.fn((_ports: number[], exclude?: ReadonlySet<number>) => {
      excludeSeen.push([...(exclude ?? new Set<number>())])
      return []
    })
    const mgr = new BackendLifecycleManager({ staleSweep: sweep })
    mgr.start()
    expect(excludeSeen[0]).toEqual([]) // 首启: 尚无自家子进程, 排除名单空
    const serveChild = childFor('serve')
    const firstSpawnCount = spawnCalls.length
    mgr.start() // 二次调用 (onboarding 重试 / 重复 IPC)
    expect(spawnCalls.length).toBe(firstSpawnCount) // 幂等: 不重复 spawn
    expect(excludeSeen[1]).toContain(serveChild.pid) // 自家活子进程进排除名单
  })
})

describe('killStaleBackendListeners — lsof/ps/kill 注入单测', () => {
  // 打包态孤儿的真实命令行形状 (ps -o command= 输出): wrapper exec 后 argv 拼接。
  const MAILAGENT_CMD =
    '/Applications/MailAgent.app/Contents/Resources/python/bin/python3.11 -B -P -c ' +
    "from src.cli.main import app; app(prog_name='mailagent') serve\n"

  test('孤儿响应 SIGTERM → 短等内回收, 不升级 SIGKILL', () => {
    let terminated = false
    const io = {
      run: vi.fn((cmd: string) => (cmd === 'lsof' ? '1234\n' : MAILAGENT_CMD)),
      kill: vi.fn((_pid: number, sig: NodeJS.Signals | number) => {
        if (sig === 'SIGTERM') terminated = true
        else if (sig === 0 && terminated) throw new Error('ESRCH') // 探活: 已死
      }),
      sleep: vi.fn()
    }
    expect(killStaleBackendListeners([9200], io)).toEqual([1234])
    expect(io.kill).toHaveBeenCalledWith(1234, 'SIGTERM')
    expect(io.kill).not.toHaveBeenCalledWith(1234, 'SIGKILL')
  })

  test('孤儿无视 SIGTERM (graceful >11s) → 短等超时升级 SIGKILL + 等回收', () => {
    let sigkilled = false
    const io = {
      run: vi.fn((cmd: string) => (cmd === 'lsof' ? '1234\n' : MAILAGENT_CMD)),
      kill: vi.fn((_pid: number, sig: NodeJS.Signals | number) => {
        if (sig === 'SIGKILL') sigkilled = true
        else if (sig === 0 && sigkilled) throw new Error('ESRCH') // SIGKILL 后才死
      }),
      sleep: vi.fn()
    }
    expect(killStaleBackendListeners([9200], io)).toEqual([1234])
    expect(io.kill).toHaveBeenCalledWith(1234, 'SIGTERM')
    expect(io.kill).toHaveBeenCalledWith(1234, 'SIGKILL')
    // SIGTERM 短等: 5 次 100ms 探活轮询都走满 (sleep 被调 ≥5 次)
    expect(io.sleep.mock.calls.length).toBeGreaterThanOrEqual(5)
  })

  test('端口被非 mailagent 进程占用 → 不动它 (连 SIGTERM 都不发)', () => {
    const io = {
      run: vi.fn((cmd: string) => (cmd === 'lsof' ? '4321\n' : '/usr/bin/some-other-server\n')),
      kill: vi.fn(),
      sleep: vi.fn()
    }
    expect(killStaleBackendListeners([9200], io)).toEqual([])
    expect(io.kill).not.toHaveBeenCalled()
  })

  test('ps 失败 (进程已消失) → 判定不明, 跳过绝不 kill', () => {
    const io = {
      run: vi.fn((cmd: string) => {
        if (cmd === 'lsof') return '999\n'
        throw new Error('ps: no such process')
      }),
      kill: vi.fn(),
      sleep: vi.fn()
    }
    expect(killStaleBackendListeners([9200], io)).toEqual([])
    expect(io.kill).not.toHaveBeenCalled()
  })

  test('无监听者 (lsof 非零退出抛错, 常态) → 空结果不抛、零 kill', () => {
    const io = {
      run: vi.fn(() => {
        throw new Error('lsof exit 1')
      }),
      kill: vi.fn(),
      sleep: vi.fn()
    }
    expect(killStaleBackendListeners([9200, 8200], io)).toEqual([])
    expect(io.kill).not.toHaveBeenCalled()
    expect(io.sleep).not.toHaveBeenCalled() // 无残留时零耗时
  })

  test('F2: excludePids 命中 (自家活子进程) → 跳过, 连 ps/kill 都不发', () => {
    const io = {
      run: vi.fn((cmd: string) => (cmd === 'lsof' ? '5555\n' : MAILAGENT_CMD)),
      kill: vi.fn(),
      sleep: vi.fn()
    }
    // pid=5555 含 marker 且占端口, 但在排除名单 (本 manager 自家子进程) → 绝不动它。
    expect(killStaleBackendListeners([9200], io, new Set([5555]))).toEqual([])
    expect(io.kill).not.toHaveBeenCalled()
    expect(io.run.mock.calls.filter((c) => c[0] === 'ps')).toHaveLength(0) // 连 ps 都不查
  })

  test('两端口各有一个孤儿 → 都清掉; 端口去重 (lsof 各跑一次)', () => {
    const pidByPort: Record<string, string> = { 'tcp:9200': '111\n', 'tcp:8200': '222\n' }
    const io = {
      run: vi.fn((cmd: string, args: string[]) => {
        if (cmd === 'lsof') return pidByPort[args[1]] ?? ''
        return MAILAGENT_CMD
      }),
      kill: vi.fn((_pid: number, sig: NodeJS.Signals | number) => {
        if (sig === 0) throw new Error('ESRCH') // SIGTERM 后立即视为已回收
      }),
      sleep: vi.fn()
    }
    expect(killStaleBackendListeners([9200, 8200, 9200], io)).toEqual([111, 222])
    expect(io.run.mock.calls.filter((c) => c[0] === 'lsof')).toHaveLength(2)
  })
})

describe('STALE_CMD_MARKER ↔ 打包 wrapper 一致性', () => {
  test('build-python-venv.sh 生成的 wrapper 命令行含 marker (改 wrapper 必同步 sweep)', () => {
    // marker 是 sweep 归属判定的唯一安全判据, 与 build-python-venv.sh 的 wrapper 强耦合:
    // wrapper 改掉 prog_name='mailagent' 会让 sweep 静默失效 (不误杀但也不清理)。
    // 此测试把「改了忘同步」变成红灯。readFileSync 未被 fs mock 覆盖 (spread actual)。
    const script = readFileSync(
      fileURLToPath(new URL('../../scripts/build-python-venv.sh', import.meta.url)),
      'utf8'
    )
    expect(script).toContain(STALE_CMD_MARKER)
  })

  test('build-python-venv.ps1 生成的 win wrapper 含 marker (08-12 win-port 同款闸)', () => {
    // ps1 的 mailagent.cmd wrapper 用单引号 here-string 保存字面量 → 脚本文本里就有
    // 逐字 prog_name='mailagent'。改 wrapper 忘同步 marker 同样红灯。
    const script = readFileSync(
      fileURLToPath(new URL('../../scripts/build-python-venv.ps1', import.meta.url)),
      'utf8'
    )
    expect(script).toContain(STALE_CMD_MARKER)
  })

  test('PY_CLI_BOOTSTRAP (win 打包态 spawn 的 -c 代码) 含 marker', async () => {
    // 结构上由模板字面量保证 (bootstrap 嵌 marker), 此断言防未来重构改回手抄字符串
    // 后漂移 —— win 打包态进程命令行必须能被 sweep/诊断按 marker 识别。
    const { PY_CLI_BOOTSTRAP } = await import('../../src/electron/main/py_cli_bootstrap')
    expect(PY_CLI_BOOTSTRAP).toContain(STALE_CMD_MARKER)
  })
})

describe('killStaleBackendListeners — win32 平台门 (08-12 win-port)', () => {
  test('win32 上整段跳过: 不跑 lsof/ps 不 kill, 返回 []', () => {
    // lsof/ps 是 POSIX 工具, Windows 不存在; 门在函数入口, io 一次都不该被碰。
    const orig = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const io = { run: vi.fn(), kill: vi.fn(), sleep: vi.fn() }
      expect(killStaleBackendListeners([9200, 8200], io)).toEqual([])
      expect(io.run).not.toHaveBeenCalled()
      expect(io.kill).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(process, 'platform', orig)
      warnSpy.mockRestore()
    }
  })
})

describe('spawn env — Python stdio 编码 (08-12 win-port)', () => {
  // 长驻后端 (serve / serve-api) 的中文日志在 Windows cp1252 stdio 下会 UnicodeEncodeError
  // 把进程打崩; buildBaseEnv 经 pythonStdioEnv() 注入 UTF-8 两键。注入点在 baseEnv,
  // serve-api 的 serveApiEnv 展开 baseEnv → 两个 service 都覆盖。
  const withPlatform = (value: string, fn: () => void): void => {
    const orig = Object.getOwnPropertyDescriptor(process, 'platform')!
    // 宿主 shell 若带着这两个键会污染 `...process.env` → darwin 断言假红, 先摘掉。
    const savedUtf8 = process.env.PYTHONUTF8
    const savedIoEnc = process.env.PYTHONIOENCODING
    delete process.env.PYTHONUTF8
    delete process.env.PYTHONIOENCODING
    Object.defineProperty(process, 'platform', { value })
    try {
      fn()
    } finally {
      Object.defineProperty(process, 'platform', orig)
      if (savedUtf8 === undefined) delete process.env.PYTHONUTF8
      else process.env.PYTHONUTF8 = savedUtf8
      if (savedIoEnc === undefined) delete process.env.PYTHONIOENCODING
      else process.env.PYTHONIOENCODING = savedIoEnc
    }
  }

  test('win32: spawn 的 env 含 PYTHONUTF8=1 + PYTHONIOENCODING=utf-8', () => {
    appMock.isPackaged = true
    withPlatform('win32', () => {
      // staleSweep 注入 no-op: win32 真实实现只 console.warn 后返回 [], 与本用例无关。
      new BackendLifecycleManager({ staleSweep: () => [] }).start()
      const env = spawnCalls[0].opts.env as NodeJS.ProcessEnv
      expect(env.PYTHONUTF8).toBe('1')
      expect(env.PYTHONIOENCODING).toBe('utf-8')
    })
  })

  test('🔴 darwin: 两个键都不注入 (mac 零回归红线)', () => {
    appMock.isPackaged = true
    withPlatform('darwin', () => {
      new BackendLifecycleManager({ staleSweep: () => [] }).start()
      const env = spawnCalls[0].opts.env as NodeJS.ProcessEnv
      expect(env.PYTHONUTF8).toBeUndefined()
      expect(env.PYTHONIOENCODING).toBeUndefined()
    })
  })
})
