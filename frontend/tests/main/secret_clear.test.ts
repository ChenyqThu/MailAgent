// 清除同时存在 .env 和系统钥匙串里的密钥。只用临时目录和假钥匙串。

import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { SecretSlot } from '../../src/shared/api/types'

const keychain = vi.hoisted(() => ({
  items: new Map<string, string>(),
  remove: async (account: string): Promise<boolean> => keychain.items.delete(account)
}))
vi.mock('keytar', () => ({
  default: {
    getPassword: async (_service: string, account: string) => keychain.items.get(account) ?? null,
    setPassword: async (_service: string, account: string, value: string) =>
      void keychain.items.set(account, value),
    deletePassword: (_service: string, account: string) => keychain.remove(account)
  }
}))
const showMessageBox = vi.hoisted(() =>
  vi.fn(async (_opts: { message: string; detail: string }) => ({}))
)
type IpcHandler = (event: { sender: { isDestroyed(): boolean } }, ...args: unknown[]) => unknown
const ipc = vi.hoisted(() => new Map<string, IpcHandler>())
vi.mock('electron', () => ({
  dialog: { showMessageBox },
  ipcMain: { handle: (channel: string, handler: IpcHandler) => void ipc.set(channel, handler) }
}))

import {
  clearSecretEverywhere,
  finishSecretClears,
  handleSecretClear,
  watchEnvClear
} from '../../src/electron/main/secret_clear'
import { registerEnvHandlers } from '../../src/electron/main/handlers/env'
import { SECRET_ENV_KEYS } from '../../src/electron/main/lib/env-keys'
import { refreshEnvPath } from '../../src/electron/main/lib/env-path'

const ACCOUNTS = {
  llmApiKey: ['LLM_API_KEY', 'llm-api-key'],
  llmTranslateApiKey: ['LLM_TRANSLATE_API_KEY', 'llm-translate-api-key'],
  cliApiKey: ['MAILAGENT_CLI_API_KEY', 'cli-api-key']
} as const
const FAKE = 'fake-secret-value'

let dir: string
let envPath: string
const env = (): string => readFileSync(envPath, 'utf8')
const window = (destroyed: boolean): { isDestroyed(): boolean } => ({
  isDestroyed: () => destroyed
})

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mailagent-secret-'))
  envPath = join(dir, '.env')
  process.env.MAILAGENT_ENV_FILE = envPath
  refreshEnvPath()
  for (const [key, account] of Object.values(ACCOUNTS)) {
    vi.stubEnv(key, FAKE)
    keychain.items.set(account, FAKE)
  }
  keychain.remove = async (account) => keychain.items.delete(account)
  writeFileSync(
    envPath,
    `# 网关\n${Object.values(ACCOUNTS)
      .map(([key]) => `${key}=${FAKE}`)
      .join('\n')}\nLOG_LEVEL=INFO\n`
  )
  showMessageBox.mockClear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  keychain.items.clear()
  delete process.env.MAILAGENT_ENV_FILE
  refreshEnvPath()
  chmodSync(dir, 0o700)
  rmSync(dir, { recursive: true, force: true })
})

describe('clearSecretEverywhere', () => {
  test.each(Object.entries(ACCOUNTS) as Array<[SecretSlot, readonly [string, string]]>)(
    '%s：.env、钥匙串和本次启动的环境变量都不再有原文，别的密钥不动',
    async (slot, [key, account]) => {
      const result = await clearSecretEverywhere(slot)
      expect(result).toMatchObject({
        env: { ok: true, changedKeys: [key] },
        keychain: { ok: true }
      })
      expect(env()).not.toContain(`${key}=${FAKE}`)
      expect(env().split(FAKE)).toHaveLength(Object.keys(ACCOUNTS).length)
      expect(env()).toContain('LOG_LEVEL=INFO')
      expect(keychain.items.has(account)).toBe(false)
      expect(keychain.items.size).toBe(Object.keys(ACCOUNTS).length - 1)
      expect(process.env[key]).toBeUndefined()
    }
  )

  test('重复行、注释掉的旧值、带 # 的密钥都清干净', async () => {
    writeFileSync(
      envPath,
      `LLM_API_KEY=${FAKE}-1\n# LLM_API_KEY=${FAKE}-2\nLLM_API_KEY=${FAKE}#tail\nLLM_MODEL=m\n`
    )
    await clearSecretEverywhere('llmApiKey')
    expect(env()).not.toContain(FAKE)
    expect(env()).not.toContain('tail')
    expect(env()).toContain('LLM_MODEL=m')
  })

  test('解析器不认、后台却照样读的写法也清干净', async () => {
    writeFileSync(
      envPath,
      `export LLM_API_KEY=${FAKE}-1\n## LLM_API_KEY=${FAKE}-2\n  # export LLM_API_KEY = ${FAKE}-3\n` +
        `llm_api_key=${FAKE}-4\n'LLM_API_KEY'=${FAKE}-5\nLLM_API_KEY_NOTE=keep\n`
    )
    expect((await clearSecretEverywhere('llmApiKey')).env.ok).toBe(true)
    expect(env()).not.toContain(FAKE)
    expect(env()).toContain('LLM_API_KEY_NOTE=keep')
  })

  test('自定义 API Key 不归 .env 管：文件里没有就算清掉，有就如实说没清掉', async () => {
    const before = env()
    keychain.items.set('custom-api-key', FAKE)
    expect(await clearSecretEverywhere('customApiKey')).toMatchObject({
      env: { ok: true },
      keychain: { ok: true }
    })
    expect(keychain.items.has('custom-api-key')).toBe(false)
    expect(env()).toBe(before)

    writeFileSync(envPath, `CUSTOM_API_KEY=${FAKE}\n`)
    expect((await clearSecretEverywhere('customApiKey')).env.ok).toBe(false)
  })

  test('.env 在发起时就写好，不等钥匙串', () => {
    keychain.remove = () => new Promise(() => {})
    void clearSecretEverywhere('llmApiKey')
    expect(env()).not.toContain(`LLM_API_KEY=${FAKE}`)
  })

  test('.env 写不进去：如实返回，钥匙串仍然清掉，正在用的值也如实保留', async () => {
    chmodSync(dir, 0o500)
    const result = await clearSecretEverywhere('llmApiKey')
    expect(result.env.ok).toBe(false)
    expect(result.keychain.ok).toBe(true)
    expect(keychain.items.has('llm-api-key')).toBe(false)
    expect(process.env.LLM_API_KEY).toBe(FAKE)
  })

  test('钥匙串清不掉：如实返回，.env 仍然清掉；再清一次能清干净', async () => {
    keychain.remove = async () => {
      throw new Error('denied')
    }
    const result = await clearSecretEverywhere('llmApiKey')
    expect(result).toMatchObject({ env: { ok: true }, keychain: { ok: false, message: 'denied' } })
    expect(env()).not.toContain(`LLM_API_KEY=${FAKE}`)

    keychain.remove = async (account) => keychain.items.delete(account)
    expect(await clearSecretEverywhere('llmApiKey')).toMatchObject({
      env: { ok: true },
      keychain: { ok: true }
    })
    expect(keychain.items.has('llm-api-key')).toBe(false)
  })

  test('没有 .env 时不新建文件', async () => {
    rmSync(envPath)
    expect((await clearSecretEverywhere('llmApiKey')).env.ok).toBe(true)
    expect(existsSync(envPath)).toBe(false)
  })

  test('不认识的密钥名直接拒绝', async () => {
    await expect(clearSecretEverywhere('nope' as SecretSlot)).rejects.toThrow('unknown slot')
  })
})

describe('只存在 .env 里的密钥', () => {
  const clearToken = (destroyed: boolean, patch = { NOTION_TOKEN: null }): unknown =>
    ipc.get('env:set')!({ sender: window(destroyed) }, patch)

  beforeEach(() => {
    vi.useFakeTimers()
    registerEnvHandlers(watchEnvClear)
    writeFileSync(envPath, `NOTION_TOKEN=${FAKE}\nLOG_LEVEL=INFO\n`)
  })

  test('清掉了：不提示', async () => {
    await clearToken(true)
    await vi.advanceTimersByTimeAsync(3_000)
    await finishSecretClears()
    expect(env()).not.toContain(FAKE)
    expect(showMessageBox).not.toHaveBeenCalled()
  })

  test.each([
    ['窗口已经关了：退出前说明是哪一把、留在哪里', true, 1],
    ['窗口还在：由窗口自己提示', false, 0]
  ])('没清掉而%s', async (_name, destroyed, notices) => {
    chmodSync(dir, 0o500)
    await clearToken(destroyed)
    const quitting = finishSecretClears()
    await vi.advanceTimersByTimeAsync(3_000)
    await quitting
    expect(showMessageBox).toHaveBeenCalledTimes(notices)
    if (notices === 0) return
    const [{ message, detail }] = showMessageBox.mock.calls[0]
    expect(message).toBe('「Notion Token」没有清除干净')
    expect(detail).toContain('配置文件里')
    expect(detail).not.toContain('钥匙串')
  })

  test('每一把密钥都有能看懂的名字', async () => {
    chmodSync(dir, 0o500)
    const keys = [...SECRET_ENV_KEYS]
    await clearToken(true, Object.fromEntries(keys.map((key) => [key, null])) as never)
    await vi.advanceTimersByTimeAsync(3_000)
    const messages = showMessageBox.mock.calls.map(([{ message }]) => message)
    expect(messages).toHaveLength(keys.length)
    for (const message of messages) expect(message).not.toMatch(/undefined|[A-Z]+_[A-Z]+/)
  })
})

describe('退出前等清除做完', () => {
  beforeEach(() => void vi.useFakeTimers())

  test('没有进行中的清除：立即结束', async () => {
    await finishSecretClears()
  })

  test('等到钥匙串清完', async () => {
    let release = (): void => {}
    keychain.remove = (account) =>
      new Promise((resolve) => {
        release = () => resolve(keychain.items.delete(account))
      })
    const clearing = handleSecretClear(window(true), 'llmApiKey')
    let done = false
    const quitting = finishSecretClears().then(() => (done = true))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(done).toBe(false)
    release()
    await vi.advanceTimersByTimeAsync(0)
    await Promise.all([clearing, quitting])
    expect(keychain.items.has('llm-api-key')).toBe(false)
    expect(showMessageBox).not.toHaveBeenCalled()
  })

  test.each([
    ['钥匙串', /系统钥匙串里/],
    ['.env', /配置文件里/]
  ])('窗口已经关了而%s没清掉：弹系统提示说明是哪一处', async (which, expected) => {
    if (which === '.env') chmodSync(dir, 0o500)
    else
      keychain.remove = async () => {
        throw new Error('denied')
      }
    void handleSecretClear(window(true), 'llmApiKey')
    const quitting = finishSecretClears()
    await vi.advanceTimersByTimeAsync(3_000)
    await quitting
    expect(showMessageBox).toHaveBeenCalledTimes(1)
    const { detail } = showMessageBox.mock.calls[0][0]
    expect(detail).toMatch(expected)
    expect(JSON.stringify(showMessageBox.mock.calls)).not.toContain(FAKE)
  })

  test('窗口还在时由窗口自己提示，不再弹系统提示', async () => {
    keychain.remove = async () => {
      throw new Error('denied')
    }
    const result = handleSecretClear(window(false), 'llmApiKey')
    await vi.advanceTimersByTimeAsync(3_000)
    expect((await result).keychain.ok).toBe(false)
    await finishSecretClears()
    expect(showMessageBox).not.toHaveBeenCalled()
  })

  test('钥匙串一直没反应：不无限期卡住退出，并说明没确认清掉', async () => {
    keychain.remove = () => new Promise(() => {})
    void handleSecretClear(window(true), 'llmApiKey')
    let done = false
    void finishSecretClears().then(() => (done = true))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(done).toBe(true)
    expect(showMessageBox.mock.calls[0][0].detail).toMatch(/系统钥匙串里/)
  })
})
