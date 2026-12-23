// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { EnvSetResult, PersistentSettings } from '@shared/api/types'

const api = vi.hoisted(() => ({
  env: {
    get: vi.fn(),
    set: vi.fn<(patch: Record<string, string | null>) => Promise<EnvSetResult>>()
  },
  settings: {
    get: vi.fn<() => Promise<Partial<PersistentSettings>>>(),
    set: vi.fn<(patch: Partial<PersistentSettings>) => Promise<Partial<PersistentSettings>>>()
  },
  admin: { davmailHealth: vi.fn(async () => ({})) }
}))
vi.mock('@shared/api/factory', () => ({ makeMailApi: () => api }))
vi.mock('@shared/components/settings/parts/FolderPicker', () => ({ FolderPicker: () => null }))
vi.mock('@shared/components/davmail/DavMailManagedCard', () => ({
  DavMailManagedCard: () => null
}))

import i18n from '@shared/i18n'
import {
  AccountsMailPage,
  AccountsSignaturePage
} from '@shared/components/settings/tabs/AccountsTab'
import { useEnvStore } from '@shared/state/env'
import { useRestartStore } from '@shared/state/restart'
import { __resetToastStore, undoLatestToast, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

const toasts = (): ReturnType<typeof useToastStore.getState>['items'] =>
  useToastStore.getState().items
const settle = (): Promise<void> =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))

async function renderTab(values: Record<string, string> = {}): Promise<void> {
  useEnvStore.setState({
    state: {
      status: 'ready',
      snapshot: { path: '/tmp/.env', exists: true, values, managedKeys: [], secretKeys: [] }
    }
  })
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AccountsMailPage />
      <AccountsSignaturePage />
    </QueryClientProvider>
  )
  await settle()
}
const signature = (): HTMLTextAreaElement =>
  screen.getByRole('textbox', { name: '邮件签名' }) as HTMLTextAreaElement

beforeEach(() => {
  api.env.set.mockReset().mockImplementation(async (patch) => ({
    ok: true,
    path: '/tmp/.env',
    changedKeys: Object.keys(patch),
    restartRequired: true
  }))
  api.settings.get.mockReset().mockResolvedValue({ signature: '张三' })
  api.settings.set.mockReset().mockImplementation(async (patch) => patch)
  useRestartStore.setState({ required: false, changedKeys: [], lastError: null })
})
afterEach(() => {
  cleanup()
  __resetToastStore()
  vi.unstubAllEnvs()
})

describe('邮件签名', () => {
  test('读取失败：不给空白的可编辑框，可以重新读取', async () => {
    api.settings.get.mockRejectedValueOnce(new Error('boom'))
    await renderTab()
    expect(signature().disabled).toBe(true)
    fireEvent.blur(signature())
    await settle()
    expect(api.settings.set).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('无法读取签名')

    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    await settle()
    expect(signature().value).toBe('张三')
    expect(signature().disabled).toBe(false)
  })

  test('没改过就不写，也不提示', async () => {
    await renderTab()
    fireEvent.blur(signature())
    await settle()
    expect(api.settings.set).not.toHaveBeenCalled()
    expect(toasts()).toEqual([])
  })

  test('Esc 还原；⌘↩ 保存，单独回车是换行', async () => {
    await renderTab()
    fireEvent.change(signature(), { target: { value: '李四' } })
    fireEvent.keyDown(signature(), { key: 'Escape' })
    expect(signature().value).toBe('张三')

    fireEvent.change(signature(), { target: { value: '李四' } })
    fireEvent.keyDown(signature(), { key: 'Enter' })
    await settle()
    expect(api.settings.set).not.toHaveBeenCalled()
    fireEvent.keyDown(signature(), { key: 'Enter', metaKey: true })
    await settle()
    expect(api.settings.set.mock.calls).toEqual([[{ signature: '李四' }]])
    expect(screen.getByText('已保存')).toBeTruthy()
    expect(toasts()).toEqual([])
  })

  test('清空后可以撤销，恢复原来的签名', async () => {
    await renderTab()
    fireEvent.change(signature(), { target: { value: '  ' } })
    fireEvent.blur(signature())
    await settle()
    expect(api.settings.set).toHaveBeenLastCalledWith({ signature: null })
    expect(toasts()[0].title).toBe('已清除签名')
    act(() => void undoLatestToast())
    await settle()
    expect(api.settings.set).toHaveBeenLastCalledWith({ signature: '张三' })
    expect(signature().value).toBe('张三')
  })

  test('清空后离开再回来：撤销让新的编辑框也恢复；写了新签名就收掉旧的撤销', async () => {
    let stored: string | null = '张三'
    api.settings.get.mockImplementation(async () => ({ signature: stored }))
    api.settings.set.mockImplementation(async (patch) => {
      stored = patch.signature ?? null
      return { signature: stored }
    })
    const clearAndReturn = async (): Promise<void> => {
      fireEvent.change(signature(), { target: { value: '' } })
      fireEvent.blur(signature())
      await settle()
      cleanup()
      await renderTab()
      expect(signature().value).toBe('')
    }
    await renderTab()
    await clearAndReturn()
    act(() => void undoLatestToast())
    await settle()
    expect(stored).toBe('张三')
    expect(signature().value).toBe('张三')

    __resetToastStore()
    await clearAndReturn()
    fireEvent.change(signature(), { target: { value: '王五' } })
    fireEvent.blur(signature())
    await settle()
    expect(toasts()).toEqual([])
    expect(stored).toBe('王五')
  })

  test('清空后又写了新签名：收掉旧的撤销，免得把新签名盖掉', async () => {
    await renderTab()
    fireEvent.change(signature(), { target: { value: '' } })
    fireEvent.blur(signature())
    await settle()
    fireEvent.change(signature(), { target: { value: '王五' } })
    fireEvent.blur(signature())
    await settle()
    expect(api.settings.set).toHaveBeenLastCalledWith({ signature: '王五' })
    expect(toasts()).toEqual([])
  })

  test('网页版只读，失焦不报错', async () => {
    vi.stubEnv('VITE_BUILD_TARGET', 'web')
    await renderTab()
    expect(signature().readOnly).toBe(true)
    expect(screen.getByText('这里只能查看，请在桌面 App 中修改')).toBeTruthy()
    fireEvent.blur(signature())
    await settle()
    expect(toasts()).toEqual([])
  })
})

describe('邮件源', () => {
  async function openExternal(): Promise<void> {
    await renderTab({ MAILAGENT_BACKEND: 'davmail', DAVMAIL_MANAGED: 'true' })
    fireEvent.click(screen.getByRole('button', { name: /改用外部自建 DavMail/ }))
    fireEvent.click(await screen.findByRole('button', { name: '切换为外部自建 DavMail' }))
    await settle()
  }

  test('改用外部 DavMail 后能撤销，两次都标记需要重启', async () => {
    await openExternal()
    expect(toasts()[0].title).toBe('已改用外部自建 DavMail，重启后台服务后生效')
    useRestartStore.setState({ required: false, changedKeys: [] })
    act(() => void undoLatestToast())
    await settle()
    expect(api.env.set.mock.calls).toEqual([
      [{ DAVMAIL_MANAGED: 'false' }],
      [{ DAVMAIL_MANAGED: 'true' }]
    ])
    expect(useRestartStore.getState().changedKeys).toEqual(['DAVMAIL_MANAGED'])
  })

  test('写入失败不露错误码', async () => {
    api.env.set.mockResolvedValue({
      ok: false,
      path: '/tmp/.env',
      error: { code: 'E_WRITE', message: 'env:set write failed: EACCES' }
    })
    await openExternal()
    expect(toasts()[0].title).toBe('没能改用外部自建 DavMail')
    expect(toasts()[0].detail).toContain('没能写入配置文件')
    expect(toasts()[0].detail).not.toContain('E_WRITE')
  })

  test('切换邮件源后就地显示「已保存」，不弹撤销提示', async () => {
    await renderTab({ MAILAGENT_BACKEND: 'applescript' })
    fireEvent.click(screen.getByRole('tab', { name: 'DavMail' }))
    await settle()
    expect(api.env.set.mock.calls).toEqual([[{ MAILAGENT_BACKEND: 'davmail' }]])
    expect(screen.getByText('已保存')).toBeTruthy()
    expect(toasts()).toEqual([])
  })
})
