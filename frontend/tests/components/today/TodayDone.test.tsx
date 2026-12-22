// @vitest-environment happy-dom
//
// 「已替你做的」里的撤销：三种撤销各走哪个接口、点了先划掉、没撤成还原并提示、版本冲突再试一次、
// 没能跟着改回去的部分要说明、焦点留在这一行。

import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import i18n from '@shared/i18n'
import type { TodayDoneRow, TodayDoneUndo } from '@shared/components/today/todayDoneRows'

const { undoSuggestion, undoAutoAcceptedUpdate, patchItem, get, toastMatterFailure } = vi.hoisted(
  () => ({
    undoSuggestion: vi.fn(),
    undoAutoAcceptedUpdate: vi.fn(),
    patchItem: vi.fn(),
    get: vi.fn(),
    toastMatterFailure: vi.fn()
  })
)
vi.mock('@shared/api/assistant', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/api/assistant')>()),
  undoSuggestion
}))
vi.mock('@shared/api/matters', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/api/matters')>()),
  undoAutoAcceptedUpdate
}))
vi.mock('@shared/components/matters/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/components/matters/hooks')>()),
  useMattersApi: () => ({ patchItem, get })
}))
vi.mock('@shared/components/matters/matterWriteErrorText', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/components/matters/matterWriteErrorText')>()),
  toastMatterFailure
}))

const { TodayDone } = await import('@shared/components/today/TodayDone')
const { useDoneUndo } = await import('@shared/components/today/useDoneUndo')

await i18n.changeLanguage('zh-CN')

const NOTHING = { fields: [], item_ids: [], progress_ids: [], resource_ids: [] }
const matter = (version: number) => ({ matter: { public_id: 'MAT-1', version } })

function row(key: string, target: TodayDoneUndo['target'] | null, atMs = 100): TodayDoneRow {
  return {
    key,
    atMs,
    text: `做了 ${key}`,
    undo: target === null ? null : { target, matterPublicId: 'MAT-1' },
    link: { kind: 'task', itemId: 7 }
  }
}
const SUGGESTION = row('建议', { type: 'suggestion', suggestion_id: 21 })
const REOPEN = row('完成', { type: 'reopen', item_id: 44 })
const UPDATE = row('更新', { type: 'update', matter_public_id: 'MAT-1', update_id: 77 })

let setRows: (rows: TodayDoneRow[]) => void
const onOpen = vi.fn()

function Harness({ initial }: { initial: TodayDoneRow[] }): React.ReactElement {
  const [rows, set] = useState(initial)
  setRows = set
  const done = useDoneUndo(rows)
  return <TodayDone rows={done.rows} onOpen={onOpen} onUndo={done.undo} />
}

function mount(...rows: TodayDoneRow[]): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <Harness initial={rows} />
    </QueryClientProvider>
  )
  fireEvent.click(screen.getByRole('button', { expanded: false }))
}
const line = (text: string): HTMLElement => screen.getByText(text).closest('li')!
const undo = (text: string): void =>
  void fireEvent.click(screen.getByRole('button', { name: `撤销：${text}` }))

beforeEach(() => {
  vi.resetAllMocks()
  undoSuggestion.mockResolvedValue({})
  undoAutoAcceptedUpdate.mockResolvedValue({ restored: NOTHING, kept: NOTHING })
  patchItem.mockResolvedValue(matter(4))
  get.mockResolvedValue(matter(3))
})
afterEach(cleanup)

test('点了先划掉、换成「已撤销」，不等接口；件数跟着变，焦点留在这一行', async () => {
  undoSuggestion.mockReturnValue(new Promise(() => undefined))
  mount(SUGGESTION, UPDATE)
  undo('做了 建议')
  expect(undoSuggestion).toHaveBeenCalledWith(21)
  const li = line('做了 建议')
  expect(screen.getByText('做了 建议').tagName).toBe('S')
  expect(within(li).getByText('已撤销')).toBeTruthy()
  // 撤掉的任务已经没了，不能再打开。
  expect(within(li).queryByRole('button')).toBeNull()
  expect(screen.getByRole('button', { expanded: true }).textContent).toBe(
    '今天 2 件，1 件能撤销，撤销了 1 件'
  )
  await waitFor(() => expect(document.activeElement?.textContent).toBe('已撤销'))
})

test('服务端不再返回这一条以后，划掉的那行仍留在原来的位置', async () => {
  mount(row('新', null, 300), { ...SUGGESTION, atMs: 200 }, row('旧', null, 100))
  undo('做了 建议')
  await act(async () => setRows([row('新', null, 300), row('旧', null, 100)]))
  expect(screen.getAllByTestId('today-done-item').map((el) => el.textContent)).toEqual([
    '做了 新',
    '做了 建议已撤销',
    '做了 旧'
  ])
})

describe('重新打开任务', () => {
  test('带事项当前的版本号改回未完成', async () => {
    mount(REOPEN)
    undo('做了 完成')
    await waitFor(() => expect(patchItem).toHaveBeenCalledTimes(1))
    expect(patchItem.mock.calls[0]).toEqual([
      'MAT-1',
      44,
      { status: 'open', completed_at: null },
      { expectedVersion: 3 }
    ])
    // 任务还在，照样能打开。
    fireEvent.click(screen.getByRole('button', { name: '做了 完成' }))
    expect(onOpen).toHaveBeenCalledWith({ kind: 'task', itemId: 7 })
  })

  test('版本冲突：重新读取后再试一次，用新版本号', async () => {
    get.mockResolvedValueOnce(matter(3)).mockResolvedValue(matter(9))
    patchItem
      .mockRejectedValueOnce(Object.assign(new Error('stale'), { code: 'E_VERSION_CONFLICT' }))
      .mockResolvedValue(matter(10))
    mount(REOPEN)
    undo('做了 完成')
    await waitFor(() => expect(patchItem).toHaveBeenCalledTimes(2))
    expect(patchItem.mock.calls[1]![3]).toEqual({ expectedVersion: 9 })
    await act(async () => undefined)
    expect(toastMatterFailure).not.toHaveBeenCalled()
    expect(within(line('做了 完成')).getByText('已撤销')).toBeTruthy()
  })

  test('再试仍然冲突：不再试，还原并提示', async () => {
    patchItem.mockRejectedValue(Object.assign(new Error('stale'), { code: 'E_VERSION_CONFLICT' }))
    mount(REOPEN)
    undo('做了 完成')
    await waitFor(() => expect(toastMatterFailure).toHaveBeenCalledTimes(1))
    expect(patchItem).toHaveBeenCalledTimes(2)
    expect(screen.queryByText('已撤销')).toBeNull()
  })
})

describe('撤销自动写入的结果', () => {
  test('后来改过的部分没有跟着改回去，要说明是哪些', async () => {
    undoAutoAcceptedUpdate.mockResolvedValue({
      restored: NOTHING,
      kept: { ...NOTHING, fields: ['description'] }
    })
    mount(UPDATE)
    undo('做了 更新')
    expect(undoAutoAcceptedUpdate.mock.calls[0]!.slice(1)).toEqual(['MAT-1', 77])
    const kept = i18n.t('matters.tasks.resultKept', { what: i18n.t('matters.item.description') })
    await waitFor(() => expect(line('做了 更新').textContent).toContain(kept))
  })

  test('都改回去了就不说', async () => {
    mount(UPDATE)
    undo('做了 更新')
    await waitFor(() => expect(undoAutoAcceptedUpdate).toHaveBeenCalled())
    await act(async () => undefined)
    expect(line('做了 更新').textContent).toBe('做了 更新已撤销')
  })
})

test('没撤成：还原成原样，提示没能撤销，还能再点', async () => {
  undoSuggestion.mockRejectedValue(new Error('down'))
  mount(SUGGESTION)
  undo('做了 建议')
  await waitFor(() => expect(toastMatterFailure).toHaveBeenCalledTimes(1))
  expect(toastMatterFailure.mock.calls[0]![0]).toBe('没能撤销')
  expect(screen.queryByText('已撤销')).toBeNull()
  expect(screen.getByRole('button', { name: '撤销：做了 建议' })).toBeTruthy()
})

test('几百条、很长的一句都列得出来；没有可打开的只是文字', () => {
  const long = '很长的一句'.repeat(60)
  const many = Array.from({ length: 300 }, (_unused, n) => row(`第 ${n} 件`, null, n))
  mount({ ...row('长', null, 999), text: long, link: null }, ...many)
  const items = screen.getAllByTestId('today-done-item')
  expect(items).toHaveLength(301)
  expect(within(items[0]!).queryByRole('button')).toBeNull()
  expect(screen.getByText(long).className).toContain('line-clamp-2')
})
