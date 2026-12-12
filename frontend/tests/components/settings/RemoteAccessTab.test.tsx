// @vitest-environment happy-dom
// 远程访问页：关闭本机 API 服务前要确认，端口和「未配置外网访问」的提示，单独重启 serve-api。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const { fakeApi, envSet, restart } = vi.hoisted(() => {
  const envSet = vi.fn()
  const restart = vi.fn()
  return {
    envSet,
    restart,
    fakeApi: {
      env: { set: envSet, get: vi.fn() },
      services: { restart, status: vi.fn(async () => [{ name: 'mail-sync', state: 'online' }]) }
    }
  }
})
vi.mock('@shared/api/factory', () => ({ makeMailApi: () => fakeApi }))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => fakeApi }))

import i18n from '@shared/i18n'
import { RemoteAccessTab } from '@shared/components/settings/tabs/RemoteAccessTab'
import { useEnvStore } from '@shared/state/env'
import { useRestartStore } from '@shared/state/restart'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

function renderTab(values: Record<string, string> = {}): void {
  useEnvStore.setState({
    state: {
      status: 'ready',
      snapshot: { path: '/tmp/.env', exists: true, values, managedKeys: [], secretKeys: [] }
    }
  })
  render(<RemoteAccessTab />)
}

beforeEach(() => {
  restart.mockReset().mockResolvedValue({ ok: true })
  envSet.mockReset().mockImplementation(async (patch: Record<string, string | null>) => ({
    ok: true,
    path: '/tmp/.env',
    changedKeys: Object.keys(patch),
    restartRequired: true
  }))
  useRestartStore.setState({ restarting: false, required: false, changedKeys: [] })
})
afterEach(() => {
  cleanup()
  __resetToastStore()
})

const toggle = (): HTMLElement => screen.getByRole('switch', { name: '启用本机 API 服务' })

describe('本机 API 服务开关', () => {
  test('没设置过时显示为开（后端默认开）', () => {
    renderTab()
    expect(toggle().getAttribute('aria-checked')).toBe('true')
  })

  test('关闭前先说明后果；取消不写入，确认才写入', async () => {
    renderTab()
    fireEvent.click(toggle())
    let dialog = await screen.findByRole('alertdialog', { name: '关闭本机 API 服务？' })
    expect(dialog.textContent).toContain('AI 对话、草稿写入、通知中心和远程访问')
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(envSet).not.toHaveBeenCalled()
    expect(toggle().getAttribute('aria-checked')).toBe('true')

    fireEvent.click(toggle())
    dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭服务' }))
    await waitFor(() =>
      expect(envSet).toHaveBeenCalledWith({ MAILAGENT_REMOTE_ACCESS_ENABLED: 'false' })
    )
    expect(envSet).toHaveBeenCalledTimes(1)
  })

  test('重新开启不用确认', async () => {
    renderTab({ MAILAGENT_REMOTE_ACCESS_ENABLED: 'false' })
    fireEvent.click(toggle())
    await waitFor(() =>
      expect(envSet).toHaveBeenCalledWith({ MAILAGENT_REMOTE_ACCESS_ENABLED: 'true' })
    )
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })
})

describe('状态提示', () => {
  // services.status() 说的是邮件同步服务（上面的桩一直回 online），这里要看 API 服务自己。
  const statusRow = (): HTMLElement =>
    screen.getByText('显示本机 API 服务是否在运行。').closest('.flex.items-center') as HTMLElement
  afterEach(() => vi.unstubAllGlobals())

  test('状态看的是本机 API 服务自己：连不上是已停止，刷新后能连上就是运行中', async () => {
    const probe = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', probe)
    renderTab()
    await waitFor(() => expect(statusRow().textContent).toContain('已停止'))
    probe.mockResolvedValue(new Response('{}'))
    fireEvent.click(screen.getByRole('button', { name: '刷新状态' }))
    await waitFor(() => expect(statusRow().textContent).toContain('运行中'))
    expect(String(probe.mock.calls[0][0])).toMatch(/\/api\/health$/)
  })

  test('服务有应答但报错时显示异常', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 500 })))
    renderTab()
    await waitFor(() => expect(statusRow().textContent).toContain('异常'))
  })

  test('接在「存储与远程」下面，不再有第二个 h1', () => {
    renderTab()
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull()
    expect(screen.getByRole('heading', { level: 2, name: '远程访问' })).toBeTruthy()
  })

  test('没填 Audience 只是没配外网访问，不当成告警', () => {
    renderTab()
    const label = screen.getByText('未配置外网访问')
    expect(label.closest('.text-warn')).toBeNull()
    expect(screen.queryByText(/拒绝启动/)).toBeNull()
  })

  test('改端口：不进重启横幅，提示重新打开 App', async () => {
    renderTab()
    expect(screen.queryByText('重新打开 App 后生效')).toBeNull()
    const port = screen.getByLabelText('本机 API 端口')
    fireEvent.change(port, { target: { value: '8300' } })
    fireEvent.blur(port)
    expect(await screen.findByText('重新打开 App 后生效')).toBeTruthy()
    expect(envSet).toHaveBeenCalledWith({ MAILAGENT_API_PORT: '8300' })
    expect(useRestartStore.getState().required).toBe(false)
  })

  test('重启按钮只重启 serve-api，其余待生效的改动留着', async () => {
    renderTab()
    useRestartStore.getState().markRestartRequired(['CF_AUDIENCE', 'LOG_LEVEL'])
    fireEvent.click(screen.getByRole('button', { name: '重启本机 API 服务' }))
    await waitFor(() => expect(useRestartStore.getState().changedKeys).toEqual(['LOG_LEVEL']), {
      timeout: 4000
    })
    expect(restart.mock.calls).toEqual([['serve-api']])
  })
})

describe('复制地址', () => {
  test('写不进剪贴板时提示，不假装复制成功', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn(async () => Promise.reject(new Error('NotAllowedError'))) }
    })
    renderTab()
    fireEvent.click(screen.getAllByRole('button', { name: '复制' })[0])
    await waitFor(() => expect(useToastStore.getState().items.at(-1)?.title).toBe('没能复制地址'))
  })
})
