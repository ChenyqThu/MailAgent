// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { DbLocation, PersistentSettings } from '@shared/api/types'

const api = vi.hoisted(() => ({
  admin: {} as {
    dbLocation?: ReturnType<typeof vi.fn>
    revealDb?: ReturnType<typeof vi.fn>
  },
  settings: {
    set: vi.fn<(patch: Partial<PersistentSettings>) => Promise<Partial<PersistentSettings>>>()
  }
}))
vi.mock('@shared/api/factory', () => ({ makeMailApi: () => api }))

import i18n from '@shared/i18n'
import { DbLocationRow } from '@shared/components/settings/parts/DbLocationRow'
import { __resetToastStore, undoLatestToast, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

const DEFAULT = '/data/default/sync_store.db'
const CUSTOM = '/Volumes/disk/mail.db'

function location(patch: Partial<DbLocation> = {}): DbLocation {
  return {
    path: DEFAULT,
    source: 'default',
    exists: true,
    nextPath: DEFAULT,
    defaultPath: DEFAULT,
    defaultExists: true,
    override: null,
    ...patch
  }
}
const custom = (patch: Partial<DbLocation> = {}): DbLocation =>
  location({
    path: CUSTOM,
    nextPath: CUSTOM,
    source: 'settings',
    override: { path: CUSTOM, problem: null },
    ...patch
  })

const toasts = (): ReturnType<typeof useToastStore.getState>['items'] =>
  useToastStore.getState().items

function renderRow(): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <DbLocationRow />
    </QueryClientProvider>
  )
}
const resetButton = (): HTMLElement | null => screen.queryByRole('button', { name: '恢复默认位置' })

beforeEach(() => {
  api.admin = {
    dbLocation: vi.fn(async () => location()),
    revealDb: vi.fn(async () => true)
  }
  api.settings.set.mockReset().mockImplementation(async (patch) => patch)
})
afterEach(() => {
  cleanup()
  __resetToastStore()
})

describe('DbLocationRow', () => {
  test('没有自定义：只读显示默认位置，可以在访达中显示，没有恢复按钮', async () => {
    renderRow()
    expect((await screen.findByTestId('db-location-path')).textContent).toBe(DEFAULT)
    expect(resetButton()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '在访达中显示' }))
    await waitFor(() => expect(api.admin.revealDb).toHaveBeenCalledTimes(1))
    expect(toasts()).toHaveLength(0)
  })

  test('结果回来之前写「正在检测」，失败写「检测失败」并能重新加载', async () => {
    let reject!: (error: Error) => void
    api.admin.dbLocation!.mockImplementationOnce(
      () => new Promise((_resolve, rej) => (reject = rej))
    )
    renderRow()
    expect(screen.getByRole('status').textContent).toBe('正在检测…')
    expect(screen.queryByTestId('db-location-path')).toBeNull()

    await act(async () => reject(new Error('EACCES')))
    expect((await screen.findByRole('alert')).textContent).toContain('检测失败')
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect((await screen.findByTestId('db-location-path')).textContent).toBe(DEFAULT)
  })

  test('自定义有效：恢复默认写 null，说明重新打开后生效；撤销写回原路径', async () => {
    api.admin.dbLocation!.mockResolvedValueOnce(custom())
    renderRow()
    await screen.findByTestId('db-location-path')
    api.admin.dbLocation!.mockResolvedValue(custom({ override: null, nextPath: DEFAULT }))
    fireEvent.click(resetButton()!)
    expect(await screen.findByText(`重新打开 MailAgent 后改用：${DEFAULT}`)).toBeTruthy()
    expect(api.settings.set).toHaveBeenLastCalledWith({ dbPath: null })
    // 正在用的仍是原来的文件。
    expect(screen.getByTestId('db-location-path').textContent).toBe(CUSTOM)
    expect(resetButton()).toBeNull()

    api.admin.dbLocation!.mockResolvedValue(custom())
    act(() => void undoLatestToast())
    await waitFor(() => expect(api.settings.set).toHaveBeenLastCalledWith({ dbPath: CUSTOM }))
    await waitFor(() => expect(resetButton()).not.toBeNull())
    expect(screen.queryByText(/后改用/)).toBeNull()
  })

  test('撤销没有写进去时如实报错', async () => {
    api.admin.dbLocation!.mockResolvedValue(custom())
    renderRow()
    await screen.findByTestId('db-location-path')
    fireEvent.click(resetButton()!)
    await waitFor(() => expect(toasts()).toHaveLength(1))
    api.settings.set.mockResolvedValue({ dbPath: null })
    act(() => void undoLatestToast())
    await waitFor(() => expect(toasts().some((item) => item.variant === 'error')).toBe(true))
  })

  test('恢复默认失败：按钮还在，提示失败，不给撤销', async () => {
    api.admin.dbLocation!.mockResolvedValue(custom())
    api.settings.set.mockRejectedValue(new Error('EACCES'))
    renderRow()
    await screen.findByTestId('db-location-path')
    fireEvent.click(resetButton()!)
    await waitFor(() => expect(toasts()[0]?.title).toBe('没能恢复默认位置'))
    expect(resetButton()).not.toBeNull()
  })

  test('默认位置没有数据库时，动手前就说明会从空的数据开始', async () => {
    api.admin.dbLocation!.mockResolvedValue(custom({ defaultExists: false }))
    renderRow()
    expect(await screen.findByText(/默认位置还没有数据库/)).toBeTruthy()
  })

  test('指向文件夹：说明原因，清除后不给撤销', async () => {
    api.admin.dbLocation!.mockResolvedValueOnce(
      location({ override: { path: '/Users/me/data', problem: 'folder' } })
    )
    renderRow()
    expect(await screen.findByText(/「\/Users\/me\/data」是一个文件夹/)).toBeTruthy()
    fireEvent.click(resetButton()!)
    await waitFor(() => expect(toasts()[0]?.title).toBe('已清除无效的自定义位置'))
    act(() => void undoLatestToast())
    expect(api.settings.set).toHaveBeenCalledTimes(1)
  })

  test('指向不存在的文件：说明找不到，恢复默认后可以撤销', async () => {
    api.admin.dbLocation!.mockResolvedValue(
      location({ override: { path: CUSTOM, problem: 'missing' } })
    )
    renderRow()
    expect(await screen.findByText(/找不到设置里记录的/)).toBeTruthy()
    fireEvent.click(resetButton()!)
    await waitFor(() => expect(toasts()).toHaveLength(1))
    act(() => void undoLatestToast())
    await waitFor(() => expect(api.settings.set).toHaveBeenLastCalledWith({ dbPath: CUSTOM }))
  })

  test('启动后自定义文件才不见：说找不到，不说已经改用默认位置', async () => {
    api.admin.dbLocation!.mockResolvedValue(
      custom({ exists: false, nextPath: DEFAULT, override: { path: CUSTOM, problem: 'missing' } })
    )
    renderRow()
    expect(await screen.findByText(/现在找不到这个文件/)).toBeTruthy()
    expect(screen.queryByText(/所以现在用的是默认位置/)).toBeNull()
  })

  test('由启动环境指定时不提供恢复', async () => {
    api.admin.dbLocation!.mockResolvedValue(custom({ source: 'env' }))
    renderRow()
    expect(await screen.findByText(/由启动时的环境配置指定/)).toBeTruthy()
    expect(resetButton()).toBeNull()
  })

  test('文件不存在时「在访达中显示」给出提示', async () => {
    api.admin.revealDb!.mockResolvedValue(false)
    renderRow()
    fireEvent.click(await screen.findByRole('button', { name: '在访达中显示' }))
    await waitFor(() => expect(toasts()[0]?.title).toContain('找不到数据库文件'))
  })

  test('网页版没有本机文件，不显示这一行', () => {
    api.admin = {}
    renderRow()
    expect(screen.queryByText('本地数据位置')).toBeNull()
  })
})
