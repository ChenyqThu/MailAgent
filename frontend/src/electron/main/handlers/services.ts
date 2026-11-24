// Sprint 18 §PR B — services:restart / services:status IPC.
//
// `.env` writes via env:set don't take effect until Python services restart
// (config.py uses pydantic BaseSettings, single import-time read, no
// SIGHUP path). After every env:set returning restartRequired=true the
// renderer surfaces a banner with "立即重启" → confirm → services:restart
// IPC, which spawns `pm2 restart mail-sync` against the resolved pm2 binary.
//
// pm2 resolution order:
//   1. whichSync('pm2') via @shared/electron/main/bin_resolver — handles
//      Electron's launchd PATH gap (the GUI process doesn't inherit shell
//      PATH so global npm bins aren't visible unless we resolve manually).
//   2. /opt/homebrew/bin/pm2 (Apple Silicon Homebrew default)
//   3. /usr/local/bin/pm2 (Intel Homebrew + system-wide installs)
// Missing in all 3 → E_PM2_NOT_FOUND, renderer toasts a fallback
// "在终端运行: pm2 restart mail-sync" hint with the resolved repo root.
//
// `services:status` exists so RestartBanner can poll right after restart to
// confirm `mail-sync` is online before showing the success toast — exit code
// 0 from `pm2 restart` doesn't guarantee the Python process actually came up
// (it may exit-1 on a broken `.env`).

import { execa } from 'execa'
import { app } from 'electron'
import { existsSync } from 'fs'

import { typedIpcHandle } from '../ipc/typedHandle'

import { getBackendLifecycle, probeDbReady, type ServiceName } from '../backend_lifecycle'
import { whichSync } from '../bin_resolver'
import { getProjectRoot } from '../cli_runner'
import { getDavMailManager } from '../davmail_manager'

type ServiceTarget = 'mail-sync' | 'calendar-sync' | 'all' | 'serve-api'

export interface ServiceRestartResult {
  ok: boolean
  target: string
  exitCode: number | null
  stdout: string
  stderr: string
  error?: {
    code:
      | 'E_PM2_NOT_FOUND'
      | 'E_PM2_FAILED'
      | 'E_DAVMAIL_START_FAILED'
      | 'E_TIMEOUT'
      | 'E_INVALID_ARG'
    message: string
    /** Set when E_PM2_NOT_FOUND so the renderer can show the exact command
     *  in a toast detail field. */
    fallbackCommand?: string
  }
}

export interface ServiceStatus {
  name: 'mail-sync' | 'calendar-sync'
  state: 'online' | 'stopped' | 'errored' | 'unknown'
  pid: number | null
  uptimeMs: number | null
  cpu: number | null
  memMB: number | null
}

const VALID_TARGETS: ReadonlySet<ServiceTarget> = new Set([
  'mail-sync',
  'calendar-sync',
  'all',
  'serve-api'
])

/** pm2 path resolver. Caches on first successful resolution. */
let _pm2Cache: string | null = null
function resolvePm2(): string | null {
  if (_pm2Cache !== null) return _pm2Cache
  const override = process.env['MAILAGENT_PM2_BIN']
  if (override && existsSync(override)) {
    _pm2Cache = override
    return _pm2Cache
  }
  const found = whichSync('pm2', { nothrow: true })
  if (found) {
    _pm2Cache = found
    return _pm2Cache
  }
  for (const candidate of ['/opt/homebrew/bin/pm2', '/usr/local/bin/pm2']) {
    if (existsSync(candidate)) {
      _pm2Cache = candidate
      return _pm2Cache
    }
  }
  return null
}

/** 「重启后端」连带重建内嵌 AI gateway。
 *
 *  gateway 的 env flag 是 startEmbeddedAiGateway() 里 envBool 求值一次的**启动快照**。
 *  Labs 翻动仍属 gateway 的开关时，env:set 写 .env 并同步 process.env，但
 *  services:restart 只重启 Python 两进程，因此这里也重建 gateway。
 *
 *  范围只取 mail-sync / all（RestartBanner 的开关生效路径）。serve-api 是「远程访问」页
 *  的专用重启，与 gateway flag 无关，不为它牺牲在途 chat run。
 *
 *  🔴 只在 Python 侧重启**成功**后调用 —— Python 没起来时把 gateway 也打掉只会更糟。
 *  动态 import：ai_gateway_lifecycle 顶层拉 ai / @ai-sdk 重依赖，index.ts 也是靠动态
 *  import 把它留在懒 chunk 里，这里静态 import 会把整块拽进 main bundle。
 *  失败只记日志：Python 已经重启成功，不该因为 gateway 没起来把整个结果判成失败。 */
async function restartGatewayAfterServices(target: ServiceTarget): Promise<void> {
  if (target !== 'mail-sync' && target !== 'all') return
  try {
    const { restartEmbeddedAiGateway } = await import('../ai_gateway_lifecycle')
    const port = await restartEmbeddedAiGateway()
    console.log(`[services] embedded gateway restarted after ${target} (port=${port ?? 'failed'})`)
  } catch (err) {
    console.error('[services] embedded gateway restart failed (Python 侧已重启成功)', err)
  }
}

async function restartTarget(target: ServiceTarget): Promise<ServiceRestartResult> {
  if (!VALID_TARGETS.has(target)) {
    return {
      ok: false,
      target,
      exitCode: null,
      stdout: '',
      stderr: '',
      error: {
        code: 'E_INVALID_ARG',
        message: `services:restart: invalid target "${target}"`
      }
    }
  }

  if (
    (target === 'all' || target === 'mail-sync') &&
    process.env.MAILAGENT_BACKEND === 'davmail' &&
    (process.env.DAVMAIL_MANAGED === 'true' || process.env.DAVMAIL_MANAGED === '1')
  ) {
    let davmailOk = false
    let davmailErrMsg = '内置 DavMail 启动失败，请检查配置或日志'
    try {
      davmailOk = await getDavMailManager().ensureRunning()
    } catch (err) {
      davmailErrMsg = `内置 DavMail 启动失败: ${err instanceof Error ? err.message : String(err)}`
    }
    if (!davmailOk) {
      return {
        ok: false,
        target,
        exitCode: null,
        stdout: '',
        stderr: '',
        error: {
          code: 'E_DAVMAIL_START_FAILED',
          message: davmailErrMsg
        }
      }
    }
  }

  // blocker B 修复: 打包态无 pm2 — 把 restart 分流到 BackendLifecycleManager。
  // mail-sync→'serve'(主同步), serve-api→'serve-api'(远程后端)。restartService() 会
  // stop + 重读 enabled gate(从被 env:set 同步过的 process.env, 见 blocker A) + respawn,
  // 让 Settings 改的开关/端口/CF 热生效, 不必重启整个 app。calendar-sync/all 是
  // dev-pm2 概念, 打包态无对应 → 继续走下面 pm2 路径(E_PM2_NOT_FOUND, renderer 兜底)。
  if (app?.isPackaged && (target === 'mail-sync' || target === 'serve-api' || target === 'all')) {
    try {
      if (target === 'all') {
        await getBackendLifecycle().restartService('serve')
        await getBackendLifecycle().restartService('serve-api')
      } else {
        const svcName: ServiceName = target === 'serve-api' ? 'serve-api' : 'serve'
        await getBackendLifecycle().restartService(svcName)
      }
      await restartGatewayAfterServices(target)
      return { ok: true, target, exitCode: 0, stdout: '', stderr: '' }
    } catch (err) {
      return {
        ok: false,
        target,
        exitCode: null,
        stdout: '',
        stderr: '',
        error: {
          code: 'E_PM2_FAILED',
          message: `BackendLifecycle restartService('${target}') failed: ${(err as Error).message}`
        }
      }
    }
  }

  const pm2Path = resolvePm2()
  if (pm2Path === null) {
    return {
      ok: false,
      target,
      exitCode: null,
      stdout: '',
      stderr: '',
      error: {
        code: 'E_PM2_NOT_FOUND',
        message:
          'pm2 binary not found. Install pm2 globally (npm i -g pm2) or set $MAILAGENT_PM2_BIN.',
        fallbackCommand: `cd ${getProjectRoot()} && pm2 restart ${target}`
      }
    }
  }

  try {
    const result = await execa(pm2Path, ['restart', target], {
      cwd: getProjectRoot(),
      timeout: 20_000,
      reject: false,
      env: { ...process.env }
    })

    if (result.timedOut) {
      return {
        ok: false,
        target,
        exitCode: result.exitCode ?? null,
        stdout: String(result.stdout ?? ''),
        stderr: String(result.stderr ?? ''),
        error: {
          code: 'E_TIMEOUT',
          message: `pm2 restart ${target} exceeded 20s timeout`
        }
      }
    }

    const ok = result.exitCode === 0
    if (ok) await restartGatewayAfterServices(target)
    return {
      ok,
      target,
      exitCode: result.exitCode ?? null,
      stdout: String(result.stdout ?? ''),
      stderr: String(result.stderr ?? ''),
      error: ok
        ? undefined
        : {
            code: 'E_PM2_FAILED',
            message: `pm2 restart ${target} exit=${result.exitCode}`
          }
    }
  } catch (err) {
    const message = (err as Error).message
    return {
      ok: false,
      target,
      exitCode: null,
      stdout: '',
      stderr: '',
      error: { code: 'E_PM2_FAILED', message }
    }
  }
}

interface Pm2JlistRow {
  name?: string
  pid?: number
  pm2_env?: {
    status?: string
    pm_uptime?: number
  }
  monit?: {
    cpu?: number
    memory?: number
  }
}

function statusFromRow(row: Pm2JlistRow): ServiceStatus {
  const stateRaw = row.pm2_env?.status ?? 'unknown'
  let state: ServiceStatus['state'] = 'unknown'
  if (stateRaw === 'online') state = 'online'
  else if (stateRaw === 'stopped' || stateRaw === 'stopping') state = 'stopped'
  else if (stateRaw === 'errored' || stateRaw === 'one-launch-status') state = 'errored'

  const startedAt = row.pm2_env?.pm_uptime ?? null
  const uptimeMs = startedAt !== null && state === 'online' ? Date.now() - startedAt : null

  const name =
    row.name === 'calendar-sync' ? 'calendar-sync' : ('mail-sync' as ServiceStatus['name'])

  return {
    name,
    state,
    pid: typeof row.pid === 'number' && row.pid > 0 ? row.pid : null,
    uptimeMs,
    cpu: row.monit?.cpu ?? null,
    memMB: row.monit?.memory ? Math.round((row.monit.memory / (1024 * 1024)) * 10) / 10 : null
  }
}

async function listStatuses(): Promise<ServiceStatus[]> {
  // 打包态无 pm2 — serve/serve-api 由 BackendLifecycleManager 托管。读 lifecycle 真实状态,
  // 而非查 pm2 的 mail-sync (那是 dev 态进程; 打包态恒 stopped/unknown → RestartBanner
  // 重启后会误报"验证失败")。serve online 判据 = probeDbReady().ready (serve 真正在服务的
  // 标志; restartService 不把 service.state 推进到 'ready', 故不能只靠 getServiceState,
  // 只用它抓 'failed' 崩溃态)。
  if (app?.isPackaged) {
    const mgr = getBackendLifecycle()
    const state: ServiceStatus['state'] =
      mgr.getServiceState('serve') === 'failed'
        ? 'errored'
        : probeDbReady().ready
          ? 'online'
          : 'stopped'
    return [
      { name: 'mail-sync', state, pid: null, uptimeMs: null, cpu: null, memMB: null },
      { name: 'calendar-sync', state: 'unknown', pid: null, uptimeMs: null, cpu: null, memMB: null }
    ]
  }
  const pm2Path = resolvePm2()
  if (pm2Path === null) {
    return [
      { name: 'mail-sync', state: 'unknown', pid: null, uptimeMs: null, cpu: null, memMB: null },
      {
        name: 'calendar-sync',
        state: 'unknown',
        pid: null,
        uptimeMs: null,
        cpu: null,
        memMB: null
      }
    ]
  }

  try {
    const result = await execa(pm2Path, ['jlist'], {
      timeout: 5_000,
      reject: false,
      env: { ...process.env }
    })
    if (result.exitCode !== 0) {
      return [
        {
          name: 'mail-sync',
          state: 'unknown',
          pid: null,
          uptimeMs: null,
          cpu: null,
          memMB: null
        },
        {
          name: 'calendar-sync',
          state: 'unknown',
          pid: null,
          uptimeMs: null,
          cpu: null,
          memMB: null
        }
      ]
    }
    const rows = JSON.parse(String(result.stdout)) as Pm2JlistRow[]
    const known = new Set<string>(['mail-sync', 'calendar-sync'])
    const out: ServiceStatus[] = []
    for (const row of rows) {
      if (row.name && known.has(row.name)) out.push(statusFromRow(row))
    }
    // Ensure both entries exist even if pm2 doesn't have them yet.
    for (const name of ['mail-sync', 'calendar-sync'] as const) {
      if (!out.find((s) => s.name === name)) {
        out.push({ name, state: 'unknown', pid: null, uptimeMs: null, cpu: null, memMB: null })
      }
    }
    return out
  } catch {
    return [
      { name: 'mail-sync', state: 'unknown', pid: null, uptimeMs: null, cpu: null, memMB: null },
      {
        name: 'calendar-sync',
        state: 'unknown',
        pid: null,
        uptimeMs: null,
        cpu: null,
        memMB: null
      }
    ]
  }
}

export function registerServicesHandlers(): void {
  typedIpcHandle(
    'services:restart',
    async (_event, target?: ServiceTarget): Promise<ServiceRestartResult> =>
      restartTarget(target ?? 'mail-sync')
  )
  typedIpcHandle('services:status', async (): Promise<ServiceStatus[]> => listStatuses())
}

// Vitest entry points (no IPC).
export const __test__ = { restartTarget, listStatuses, resolvePm2 }
