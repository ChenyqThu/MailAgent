// @vitest-environment happy-dom
// 「需要重启」的待生效状态，和所有重启入口共用的 restartBackendServices。
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import i18n from '@shared/i18n'
import { restartBackendServices, useRestartStore } from '@shared/state/restart'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')
const t = i18n.t

const restart = vi.fn()
const status = vi.fn()
const api = { services: { restart, status } }
const pending = (): string[] => useRestartStore.getState().changedKeys
const titles = (): string[] => useToastStore.getState().items.map((item) => item.title as string)
const details = (): string[] => useToastStore.getState().items.map((item) => item.detail as string)

beforeEach(() => {
  vi.useFakeTimers()
  restart.mockReset().mockResolvedValue({ ok: true })
  status.mockReset().mockResolvedValue([{ name: 'mail-sync', state: 'online' }])
  localStorage.clear()
  useRestartStore.setState({ restarting: false, reopenKeys: [] })
  useRestartStore.getState().clearRestart()
})
afterEach(() => {
  vi.useRealTimers()
  __resetToastStore()
})

async function run(services?: readonly ('mail-sync' | 'serve-api')[]): Promise<boolean> {
  const done = restartBackendServices(api, t, services)
  await vi.advanceTimersByTimeAsync(2000)
  return done
}

describe('待生效的改动', () => {
  async function reload(launchId?: string): Promise<ReturnType<typeof useRestartStore.getState>> {
    window.history.replaceState(null, '', launchId === undefined ? '/' : `/?launchId=${launchId}`)
    vi.resetModules()
    return (await import('@shared/state/restart')).useRestartStore.getState()
  }
  afterEach(() => window.history.replaceState(null, '', '/'))

  test('关掉窗口再打开，待生效的改动还在；退出 App 重新启动后不再提示', async () => {
    const first = await reload('100')
    first.markRestartRequired(['A'])
    first.setReopenPending('C', true)

    sessionStorage.clear() // 关掉窗口，sessionStorage 就没了
    const reopened = await reload('100')
    expect(reopened.required).toBe(true)
    expect(reopened.changedKeys).toEqual(['A'])
    expect(reopened.reopenKeys).toEqual(['C'])

    const relaunched = await reload('200')
    expect(relaunched.required).toBe(false)
    expect(relaunched.reopenKeys).toEqual([])
  })

  test('收起横幅不清空；窗口重新加载后还在', async () => {
    useRestartStore.getState().markRestartRequired(['A', 'B'])
    useRestartStore.getState().setCollapsed(true)
    useRestartStore.getState().setReopenPending('C', true)
    expect(pending()).toEqual(['A', 'B'])

    vi.resetModules()
    const reloaded = (await import('@shared/state/restart')).useRestartStore.getState()
    expect(reloaded.required).toBe(true)
    expect(reloaded.changedKeys).toEqual(['A', 'B'])
    expect(reloaded.reopenKeys).toEqual(['C'])
  })

  test('存的内容坏了就当没有', async () => {
    localStorage.setItem('mailagent.pendingRestart', '{"changedKeys":"x"')
    vi.resetModules()
    expect((await import('@shared/state/restart')).useRestartStore.getState().required).toBe(false)
  })
})

describe('restartBackendServices', () => {
  test('两个服务都重启成功才清空', async () => {
    useRestartStore.getState().markRestartRequired(['A'])
    useRestartStore.getState().setReopenPending('C', true)
    expect(await run()).toBe(true)
    expect(restart.mock.calls).toEqual([['mail-sync'], ['serve-api']])
    expect(pending()).toEqual([])
    expect(useRestartStore.getState().reopenKeys).toEqual([])
    expect(titles()).toEqual(['后台服务已重启'])
  })

  test('mail-sync 没起来：报错，改动仍待生效', async () => {
    status.mockResolvedValue([{ name: 'mail-sync', state: 'stopped' }])
    useRestartStore.getState().markRestartRequired(['A'])
    expect(await run()).toBe(false)
    expect(pending()).toEqual(['A'])
    expect(details()[0]).toContain('状态：已停止')
  })

  test('重启发出后一直没等到状态：不说成功，改动仍待生效', async () => {
    status.mockReturnValue(new Promise(() => {}))
    useRestartStore.getState().markRestartRequired(['A'])
    const done = restartBackendServices(api, t)
    await vi.advanceTimersByTimeAsync(7000)
    await done
    expect(titles()).toEqual(['已发出重启，但还没确认后台服务恢复'])
    expect(pending()).toEqual(['A'])
  })

  test('找不到 pm2：给出可以直接粘贴的命令，不提内部名词', async () => {
    restart.mockResolvedValue({
      ok: false,
      stderr: '',
      error: {
        code: 'E_PM2_NOT_FOUND',
        message: 'pm2 binary not found.',
        fallbackCommand: 'cd /repo && pm2 restart mail-sync'
      }
    })
    expect(await run()).toBe(false)
    expect(titles()).toEqual(['无法自动重启后台服务'])
    expect(details()[0]).toMatch(/「终端」.*cd \/repo && pm2 restart mail-sync$/)
  })

  test('serve-api 重启失败：报错，改动仍待生效', async () => {
    restart.mockImplementation(async (target) =>
      target === 'serve-api'
        ? { ok: false, stderr: '', error: { code: 'E_PM2_FAILED', message: 'boom' } }
        : { ok: true }
    )
    useRestartStore.getState().markRestartRequired(['A'])
    expect(await run()).toBe(false)
    expect(pending()).toEqual(['A'])
    expect(titles()).toEqual(['本机 API 服务没有重启成功'])
    expect(details()[0]).not.toContain('boom') // 原始报错只在「复制详情」里
  })

  test('开发环境没有托管 serve-api：不算失败', async () => {
    restart.mockImplementation(async (target) =>
      target === 'serve-api'
        ? {
            ok: false,
            stderr: '[PM2][ERROR] Process or Namespace serve-api not found',
            error: { code: 'E_PM2_FAILED', message: 'pm2 restart serve-api exit=1' }
          }
        : { ok: true }
    )
    useRestartStore.getState().markRestartRequired(['A'])
    expect(await run()).toBe(true)
    expect(pending()).toEqual([])
  })

  test('只重启 serve-api：只清它自己读的键', async () => {
    useRestartStore.getState().markRestartRequired(['SYNC_DATE_MODE', 'CF_AUDIENCE'])
    expect(await run(['serve-api'])).toBe(true)
    expect(restart.mock.calls).toEqual([['serve-api']])
    expect(pending()).toEqual(['SYNC_DATE_MODE'])
    expect(useRestartStore.getState().required).toBe(true)
  })

  test('重启过程中又改的键留着；正在重启时不重复触发', async () => {
    useRestartStore.getState().markRestartRequired(['A'])
    const first = restartBackendServices(api, t)
    expect(await restartBackendServices(api, t)).toBe(false)
    useRestartStore.getState().markRestartRequired(['A', 'B'])
    await vi.advanceTimersByTimeAsync(2000)
    expect(await first).toBe(true)
    expect(pending()).toEqual(['A', 'B'])
    expect(useRestartStore.getState().required).toBe(true)
    expect(restart).toHaveBeenCalledTimes(2)
  })
})
