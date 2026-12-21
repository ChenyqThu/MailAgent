// 全局快捷键：登记、失败状态、回调只呼出界面（S5）、开关、退出注销。

import { beforeEach, afterEach, describe, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => ({
  registered: new Map<string, () => void>(),
  registerResult: new Map<string, boolean>(),
  register: vi.fn(),
  unregister: vi.fn(),
  unregisterAll: vi.fn(),
  appOn: vi.fn(),
  appRemove: vi.fn(),
  ipc: new Map<string, () => unknown>(),
  showTrayPopover: vi.fn(),
  dispatchTrayAction: vi.fn()
}))

vi.mock('electron', () => ({
  app: { on: h.appOn, removeListener: h.appRemove },
  globalShortcut: {
    register: h.register,
    unregister: h.unregister,
    unregisterAll: h.unregisterAll
  },
  ipcMain: { handle: vi.fn((ch: string, fn: () => unknown) => h.ipc.set(ch, fn)) }
}))
vi.mock('../../src/electron/main/tray', () => ({
  showTrayPopover: h.showTrayPopover,
  dispatchTrayAction: h.dispatchTrayAction
}))

import {
  __testing,
  NEEDS_ME_ACCELERATOR,
  QUICK_ADD_ACCELERATOR,
  registerGlobalShortcuts
} from '../../src/electron/main/global_shortcuts'

describe('global shortcuts', () => {
  let settings: Record<string, unknown> | null
  let fetchMock: ReturnType<typeof vi.fn>
  let sse: ((p: unknown) => void) | undefined

  beforeEach(() => {
    vi.useFakeTimers()
    __testing.reset()
    h.registered.clear()
    h.registerResult.clear()
    h.ipc.clear()
    h.register.mockReset().mockImplementation((acc: string, cb: () => void) => {
      const ok = h.registerResult.get(acc) ?? true
      if (ok) h.registered.set(acc, cb)
      return ok
    })
    h.unregister.mockReset().mockImplementation((acc: string) => void h.registered.delete(acc))
    h.unregisterAll.mockReset()
    h.appOn.mockReset()
    h.appRemove.mockReset()
    h.showTrayPopover.mockReset().mockReturnValue(true)
    h.dispatchTrayAction.mockReset().mockResolvedValue({ ok: true })
    settings = { global_shortcuts_enabled: true }
    fetchMock = vi.fn(async () => {
      if (settings === null) throw new Error('down')
      return { ok: true, json: async () => ({ data: settings }) }
    })
    vi.stubGlobal('fetch', fetchMock)
    sse = undefined
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const start = async () => {
    const stop = registerGlobalShortcuts({
      ensureMainWindow: async () => null,
      resolveApiPort: () => 18200,
      onSseEvent: (l) => {
        sse = l
        return () => {}
      }
    })
    await vi.advanceTimersByTimeAsync(0)
    return stop
  }
  const status = (): unknown => h.ipc.get('ambient:shortcut-status')?.()

  test('登记两个加速键，状态都是 ok', async () => {
    const stop = await start()
    expect([...h.registered.keys()].sort()).toEqual(
      [NEEDS_ME_ACCELERATOR, QUICK_ADD_ACCELERATOR].sort()
    )
    expect(status()).toEqual({ enabled: true, needsMe: 'ok', quickAdd: 'ok' })
    stop()
  })

  test('某一个登记失败：状态只标那一个为 failed，不抛错', async () => {
    h.registerResult.set(QUICK_ADD_ACCELERATOR, false)
    const stop = await start()
    expect(status()).toEqual({ enabled: true, needsMe: 'ok', quickAdd: 'failed' })
    stop()
  })

  test('register 抛异常也记为 failed', async () => {
    h.register.mockImplementation((acc: string) => {
      if (acc === NEEDS_ME_ACCELERATOR) throw new Error('boom')
      return true
    })
    const stop = await start()
    expect(status()).toEqual({ enabled: true, needsMe: 'failed', quickAdd: 'ok' })
    stop()
  })

  test('回调只呼出托盘弹窗并带上焦点目标；不发网络请求', async () => {
    const stop = await start()
    const fetchesBefore = fetchMock.mock.calls.length
    h.registered.get(NEEDS_ME_ACCELERATOR)?.()
    h.registered.get(QUICK_ADD_ACCELERATOR)?.()
    expect(h.showTrayPopover.mock.calls).toEqual([['deck'], ['quick-add']])
    expect(h.dispatchTrayAction).not.toHaveBeenCalled()
    expect(fetchMock.mock.calls.length).toBe(fetchesBefore)
    stop()
  })

  test('托盘关着（showTrayPopover 返回 false）时只打开主窗口的今天页', async () => {
    h.showTrayPopover.mockReturnValue(false)
    const stop = await start()
    h.registered.get(NEEDS_ME_ACCELERATOR)?.()
    expect(h.dispatchTrayAction).toHaveBeenCalledTimes(1)
    expect(h.dispatchTrayAction.mock.calls[0][0]).toEqual({ kind: 'openToday' })
    stop()
  })

  test('设置关闭时注销，重新打开时再登记；状态随之变为 off / ok', async () => {
    const stop = await start()
    settings = { global_shortcuts_enabled: false }
    sse?.({ event_type: 'assistant.changed', data: { scope: 'settings' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.registered.size).toBe(0)
    expect(status()).toEqual({ enabled: false, needsMe: 'off', quickAdd: 'off' })

    settings = { global_shortcuts_enabled: true }
    sse?.({ event_type: 'assistant.changed', data: { scope: 'settings' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.registered.size).toBe(2)
    expect(status()).toEqual({ enabled: true, needsMe: 'ok', quickAdd: 'ok' })
    stop()
  })

  test('后端读不到：首次按缺省值（开）登记；之后一次读失败不改变已有状态', async () => {
    settings = null
    const stop = await start()
    expect(h.registered.size).toBe(2)
    await vi.advanceTimersByTimeAsync(90_000)
    expect(h.registered.size).toBe(2)
    stop()
  })

  test('will-quit 注销全部；停止时摘掉监听', async () => {
    const stop = await start()
    const onQuit = h.appOn.mock.calls.find(([evt]) => evt === 'will-quit')?.[1] as () => void
    onQuit()
    expect(h.unregisterAll).toHaveBeenCalledOnce()
    stop()
    expect(h.appRemove).toHaveBeenCalledWith('will-quit', onQuit)
  })
})
