// 引导里启动后台服务的两条路径：commitConfig 报告写完后的 Notion 状态；
// bootBackend({stay:true}) 如实返回启动结果且不切到主界面。
// 全部用临时目录和假的生命周期管理器，不碰真实配置、不起真进程。

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mgr, electronApp, win } = vi.hoisted(() => ({
  mgr: { start: vi.fn(), waitReady: vi.fn(), getState: vi.fn() },
  electronApp: { isPackaged: true, getPath: () => '/nonexistent', on: () => undefined },
  win: vi.fn(() => null)
}))

vi.mock('electron', () => ({
  app: electronApp,
  BrowserWindow: { fromWebContents: win },
  ipcMain: { handle: vi.fn() },
  shell: { openExternal: vi.fn() }
}))
vi.mock('../../src/electron/main/backend_lifecycle', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBackendLifecycle: () => mgr,
  registerBackendQuitHook: vi.fn()
}))
vi.mock('../../src/electron/main/lib/cli-api-key', () => ({ ensureCliApiKey: vi.fn() }))

let dir = ''
vi.mock('../../src/electron/main/db', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveDataRoot: () => dir
}))

const { __test__ } = await import('../../src/electron/main/handlers/onboarding')
const { refreshEnvPath, resolveEnvPath } = await import('../../src/electron/main/lib/env-path')
const { commitConfig, bootBackend } = __test__
const evt = { sender: {} } as unknown as Electron.IpcMainInvokeEvent

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mailagent-onboard-boot-'))
  vi.stubEnv('MAILAGENT_ENV_FILE', join(dir, '.env'))
  refreshEnvPath()
  expect(resolveEnvPath()).toBe(join(dir, '.env'))
  mgr.waitReady.mockResolvedValue(true)
  mgr.getState.mockReturnValue('ready')
  win.mockClear()
})
afterEach(() => {
  vi.unstubAllEnvs()
  refreshEnvPath()
  rmSync(dir, { recursive: true, force: true })
})

describe('commitConfig', () => {
  it('没填 Notion → notionEnabled 为 false', async () => {
    const res = await commitConfig({ USER_EMAIL: 'a@b.com' })
    expect(res).toEqual({ ok: true, ready: true, notionEnabled: false })
  })

  it('表单留空，但授权已写入两键 → notionEnabled 为 true，原值不动', async () => {
    writeFileSync(join(dir, '.env'), 'NOTION_TOKEN=ntn_test\nEMAIL_DATABASE_ID=db1\n')
    const res = await commitConfig({ USER_EMAIL: 'a@b.com', NOTION_TOKEN: '' })
    expect(res.notionEnabled).toBe(true)
    expect(readFileSync(join(dir, '.env'), 'utf8')).toContain('NOTION_TOKEN=ntn_test')
  })

  it('缺邮箱时说明里是字段名，不是变量名', async () => {
    const res = await commitConfig({})
    expect(res.error?.message).toBe('还没有填写：用户邮箱')
  })
})

describe('bootBackend', () => {
  it('stay：启动失败时返回原因，不切到主界面', async () => {
    mgr.waitReady.mockResolvedValue(false)
    mgr.getState.mockReturnValue('failed')
    const res = await bootBackend(evt, { stay: true })
    expect(res.ok).toBe(false)
    expect(res.error?.code).toBe('E_BACKEND_FAILED')
    expect(win).not.toHaveBeenCalled()
  })

  it('stay：成功或仍在启动都留在引导里', async () => {
    expect(await bootBackend(evt, { stay: true })).toEqual({ ok: true, ready: true })
    mgr.waitReady.mockResolvedValue(false)
    mgr.getState.mockReturnValue('starting')
    expect(await bootBackend(evt, { stay: true })).toEqual({ ok: true, ready: false })
    expect(win).not.toHaveBeenCalled()
  })

  it('不带 stay 时照旧切到主界面', async () => {
    await bootBackend(evt)
    expect(win).toHaveBeenCalled()
  })
})
