// @vitest-environment happy-dom
//
// 历史版本侧栏的三条判据（task 09-03 P2-L4；design §4，mockup C9）：
//   ① 快照正文**不在列表里** —— 只有点开某一行才去打单条快照端点，且打的是那一行的 id；
//   ② 回滚直接执行、可撤销（文件之后又被改过就不撤销）；与磁盘同 hash 的那条
//      根本不给回滚入口（回滚到当前版本是空操作）；
//   ③ 回滚**会撞 409**（它就是一次普通写）—— 撞了要出冲突条 + 「重试」，而不是一句失败 toast；
//      重试再发一次（服务端下一次用新 hash 重算）。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { api } = vi.hoisted(() => ({
  api: {
    file: vi.fn(),
    history: vi.fn(),
    historySnapshot: vi.fn(),
    rollback: vi.fn()
  }
}))

vi.mock('@shared/api/library', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLibraryApi: () => api
}))
vi.mock('@shared/components/settings/custom-ai/shared', () => ({
  resolveApiBaseUrl: () => 'http://127.0.0.1:8200/api'
}))
// 自定义 Agent 的名字来自 Agent 列表。
vi.mock('@shared/components/agents/hooks', () => ({
  useReportConfig: () => ({ agents: [{ id: 'agent-7', title: '周报助手' }] })
}))

import i18n from '@shared/i18n'
import { HistoryPanel } from '@shared/components/library/HistoryPanel'
import { __resetToastStore, useToastStore } from '@shared/state/toast'
import type { LibraryFile, LibraryHistoryEntry } from '@shared/api/types/library'

await i18n.changeLanguage('en-US')

/** 当前磁盘正文的 hash —— 列表里 `new_hash` 等于它的那条就是「当前版本」。 */
const CURRENT = 'hash-c'

const FILE: LibraryFile = {
  id: 7,
  mount_id: 0,
  rel_path: 'plans/sow.md',
  path: 'my-docs/plans/sow.md',
  parent_path: 'my-docs/plans',
  filename: 'sow.md',
  kind: 'markdown',
  mime: 'text/markdown',
  size_bytes: 320,
  mtime: 1_756_000_000,
  content_hash: CURRENT,
  source: 'user',
  source_ref: null,
  created_by: 'user',
  status: 'present',
  text_status: 'extracted',
  created_at: 1_755_000_000,
  updated_at: 1_756_000_000
}

function entry(over: Partial<LibraryHistoryEntry>): LibraryHistoryEntry {
  return {
    id: 1,
    file_id: 7,
    old_hash: null,
    new_hash: 'hash-x',
    changed_by: 'user',
    change_note: '手动编辑',
    session_id: null,
    message_id: null,
    created_at: 1_756_000_000,
    snapshot_bytes: 320,
    ...over
  }
}

/** 新 → 旧（服务端就是这个序）：当前版本 / agent 写的 / 应用之外改的。 */
const ENTRIES: LibraryHistoryEntry[] = [
  entry({ id: 30, new_hash: CURRENT, snapshot_bytes: 320, created_at: 1_756_000_300 }),
  entry({
    id: 20,
    new_hash: 'hash-b',
    changed_by: 'agent-7',
    change_note: 'agent 补充',
    snapshot_bytes: 300
  }),
  entry({
    id: 10,
    new_hash: 'hash-a',
    changed_by: 'external',
    change_note: null,
    snapshot_bytes: 280
  })
]

function renderDrawer(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(
    <QueryClientProvider client={qc}>
      <HistoryPanel open onOpenChange={vi.fn()} file={FILE} />
    </QueryClientProvider>
  )
}

function rows(): HTMLElement[] {
  return Array.from(document.querySelectorAll('[data-testid="library-history-row"]'))
}

function lastToast() {
  return useToastStore.getState().items.at(-1)
}

/** 某一行上的按钮（行内只有「查看快照」与「回滚到这一版」两个）。 */
function rowButton(historyId: number, testid: string): HTMLElement | null {
  const row = rows().find((r) => r.dataset.historyId === String(historyId))
  return row?.querySelector(`[data-testid="${testid}"]`) ?? null
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetToastStore()
  api.history.mockResolvedValue(ENTRIES)
  api.historySnapshot.mockResolvedValue({
    id: 20,
    file_id: 7,
    old_hash: 'hash-a',
    new_hash: 'hash-b',
    changed_by: 'agent-7',
    change_note: 'agent 补充',
    session_id: null,
    message_id: null,
    created_at: 1_756_000_000,
    content_snapshot: '# 旧版正文\n交付日期 3 月 1 日'
  })
  api.rollback.mockResolvedValue({ ...FILE, content_hash: 'hash-b' })
  api.file.mockResolvedValue({ ...FILE, content: '', content_hash: 'hash-b' })
})

afterEach(() => {
  cleanup()
})

test('改动者显示名字，不露内部 id', async () => {
  renderDrawer()
  await waitFor(() => expect(rows()).toHaveLength(3))
  expect(rows()[1].textContent).toContain('周报助手')
  expect(rows()[1].textContent).not.toContain('agent-7')
  expect(rows()[2].textContent).toContain(i18n.t('library.history.changedByExternal'))
})

describe('P2-L4 历史抽屉', () => {
  test('列表不带快照正文；点「查看快照」才按那一行的 id 单独取', async () => {
    renderDrawer()
    await waitFor(() => expect(rows()).toHaveLength(3))
    expect(api.historySnapshot).not.toHaveBeenCalled()
    expect(screen.queryByTestId('library-history-snapshot')).toBeNull()

    fireEvent.click(rowButton(20, 'library-history-view')!)
    await waitFor(() => expect(api.historySnapshot).toHaveBeenCalledWith(7, 20))
    await waitFor(() =>
      expect(screen.getByTestId('library-history-snapshot').textContent).toContain('交付日期')
    )
  })

  test('回滚直接执行，给撤销；撤销 = 滚回到回滚前的那一版', async () => {
    renderDrawer()
    await waitFor(() => expect(rows()).toHaveLength(3))

    fireEvent.click(rowButton(10, 'library-history-rollback')!)
    await waitFor(() => expect(api.rollback).toHaveBeenCalledWith(7, 10))
    await waitFor(() => expect(lastToast()?.action?.kind).toBe('undo'))

    lastToast()!.action!.onClick()
    await waitFor(() => expect(api.rollback).toHaveBeenLastCalledWith(7, 30))
  })

  test('🔴 回滚之后文件又被改过：撤销不写盘，说明原因', async () => {
    api.file.mockResolvedValue({ ...FILE, content: '', content_hash: 'hash-someone-else' })
    renderDrawer()
    await waitFor(() => expect(rows()).toHaveLength(3))
    fireEvent.click(rowButton(10, 'library-history-rollback')!)
    await waitFor(() => expect(lastToast()?.action?.kind).toBe('undo'))

    lastToast()!.action!.onClick()
    await waitFor(() => expect(lastToast()?.title).toBe(i18n.t('library.history.undoConflict')))
    expect(api.rollback).toHaveBeenCalledTimes(1)
  })

  test('当前正文不在历史里：照样回滚，但不给撤销（没有可回去的那一版）', async () => {
    api.history.mockResolvedValue(ENTRIES.slice(1))
    renderDrawer()
    await waitFor(() => expect(rows()).toHaveLength(2))
    fireEvent.click(rowButton(10, 'library-history-rollback')!)
    await waitFor(() => expect(lastToast()?.variant).toBe('success'))
    expect(lastToast()?.action).toBeUndefined()
  })

  test('与当前正文同 hash 的那条不给回滚入口（回滚到当前版本是空操作）', async () => {
    renderDrawer()
    await waitFor(() => expect(rows()).toHaveLength(3))
    expect(rowButton(30, 'library-history-rollback')).toBeNull()
    expect(rowButton(20, 'library-history-rollback')).not.toBeNull()
    expect(rowButton(10, 'library-history-rollback')).not.toBeNull()
  })

  test('🔴 回滚撞 409 → 出冲突条 + 「重试」，重试再发一次（不是一句失败 toast）', async () => {
    api.rollback.mockRejectedValueOnce(
      Object.assign(new Error('conflict'), { code: 'E_VERSION_CONFLICT' })
    )
    renderDrawer()
    await waitFor(() => expect(rows()).toHaveLength(3))

    fireEvent.click(rowButton(20, 'library-history-rollback')!)
    await waitFor(() => expect(screen.getByTestId('library-history-conflict')).toBeTruthy())

    fireEvent.click(screen.getByTestId('library-history-retry'))
    await waitFor(() => expect(api.rollback).toHaveBeenCalledTimes(2))
    expect(api.rollback).toHaveBeenLastCalledWith(7, 20)
    await waitFor(() => expect(screen.queryByTestId('library-history-conflict')).toBeNull())
  })

  test('external 那条没有 change_note → 出「对账补记」占位，不是空白', async () => {
    renderDrawer()
    await waitFor(() => expect(rows()).toHaveLength(3))
    const external = rows().find((r) => r.dataset.historyId === '10')!
    expect(external.textContent).toContain(i18n.t('library.history.externalNoNote'))
  })
})
