// @vitest-environment happy-dom
//
// 事项详情的加载失败、点一下就生效的写入（先改界面、失败回滚、连续操作不自撞版本），
// 以及删除和清除之后的撤销。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import type { Matter, MatterItem, MatterUpdateSummary } from '@shared/api/types/matter'
import { clearMatterEditDraft } from '@shared/components/matters/detail/matterEditDrafts'
import { refreshMatter } from '@shared/components/matters/matterMutation'
import {
  resetMatterWorkspace,
  useMatterWorkspace
} from '@shared/components/matters/matterWorkspaceStore'
import { SharedMotionContext, defaultMotionEnv } from '@shared/agent-activity'
import type { DecisionItemDto } from '@shared/decisions/types'
import i18n from '@shared/i18n'
import { __resetToastStore, undoLatestToast, useToastStore } from '@shared/state/toast'

import { reviewDto } from '../../shared/decisions/fixtures'

const { mattersApi, applyUndo, pending } = vi.hoisted(() => ({
  mattersApi: {
    get: vi.fn(),
    patch: vi.fn(),
    archive: vi.fn(),
    patchItem: vi.fn(),
    deleteItem: vi.fn(),
    listUpdates: vi.fn(async () => ({ items: [] })),
    getUpdate: vi.fn(),
    listResources: vi.fn(async (): Promise<unknown[]> => []),
    listStakeholders: vi.fn(async () => []),
    patchResource: vi.fn(),
    listResourceVersions: vi.fn(),
    permanentDelete: vi.fn()
  },
  applyUndo: vi.fn(),
  pending: {
    updates: [] as unknown[],
    /** 读模型 GET /api/decisions 返回的卡，顺序就是牌堆顺序 */
    decisions: [] as unknown[],
    /** 待审提案、派发记录读失败时的 error；refetch 记在 reload 上。 */
    readError: null as Error | null,
    reload: vi.fn()
  }
}))
const failedRead = (): object =>
  pending.readError
    ? {
        data: undefined,
        isError: true,
        isLoading: false,
        isFetching: false,
        error: pending.readError,
        refetch: pending.reload
      }
    : {}

vi.mock('@shared/components/matters/hooks', () => ({
  useMatterChatApi: () => ({ contextSnapshot: vi.fn(), applyUndo }),
  useMattersApi: () => mattersApi,
  useMatterFlags: () => ({
    mattersEnabled: true,
    matterAgentEnabled: pending.updates.length > 0 || pending.readError !== null
  }),
  useMatterRuns: () => ({ data: undefined, isLoading: false }),
  useMatterPendingUpdates: () => ({ data: pending.updates, isLoading: false, ...failedRead() }),
  useStartMatterRun: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useMatterAgentProfiles: () => ({ data: [], isLoading: false }),
  useMatterItemDispatches: () => ({ data: [], isLoading: false, ...failedRead() }),
  useItemDispatchAction: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useMatterAttention: () => ({ data: undefined, isLoading: false })
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ chat: { listAllSessions: vi.fn(async () => []) } })
}))

const { MatterDetail } = await import('@shared/components/matters/MatterDetail')

await i18n.changeLanguage('zh-CN')

interface Server {
  matter: Matter
  items: MatterItem[]
}
let server: Server
const toasts = (): ReturnType<typeof useToastStore.getState>['items'] =>
  useToastStore.getState().items
const codeError = (code: string): Error => Object.assign(new Error('backend text'), { code })

/** 一次先不返回的写入：`land` 让它成功并推进服务端，`fail` 让它失败。 */
interface Held {
  version: number
  land(): void
  fail(error: Error): void
}
let held: Held[] = []
const hold = (expectedVersion: number, apply: () => void): Promise<unknown> =>
  new Promise((resolve, reject) => {
    held.push({
      version: expectedVersion,
      land: () => {
        apply()
        server.matter = { ...server.matter, version: server.matter.version + 1 }
        resolve({ matter: server.matter, undo: null })
      },
      fail: reject
    })
  })

const descriptor = (input: object): object => ({
  tool: 'matter_update',
  label: '撤销',
  input: { public_id: 'MAT-0042', operation: 'patch', expected_version: 4, ...input }
})

beforeEach(() => {
  vi.clearAllMocks()
  __resetToastStore()
  held = []
  pending.updates = []
  pending.decisions = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname
      const data = path.endsWith('/decisions')
        ? { items: pending.decisions, generated_at_ms: 0, truncated: false }
        : { items: [] }
      return new Response(JSON.stringify({ status: 'success', data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    })
  )
  pending.readError = null
  server = { matter: matter(), items: [] }
  mattersApi.get.mockImplementation(async () => ({ ...server, timeline: [] }))
  mattersApi.listResources.mockResolvedValue([])
  mattersApi.listStakeholders.mockResolvedValue([])
  applyUndo.mockResolvedValue({})
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('详情读取失败', () => {
  test('说清没能打开，可以重新加载，也可以回到清单', async () => {
    mattersApi.get.mockRejectedValue(codeError('E_INTERNAL'))
    const { onBack } = renderDetail()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('这个事项没能打开')
    expect(alert.textContent).not.toContain('backend text')
    expect(screen.queryByTestId('matter-detail-skeleton')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '返回事项清单' }))
    expect(onBack).toHaveBeenCalledTimes(1)

    mattersApi.get.mockImplementation(async () => ({ ...server, timeline: [] }))
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.reload') }))
    expect(await screen.findByText('Vendor launch')).toBeTruthy()
  })

  test('切到一条读不出来的事项：不停在压暗的上一条', async () => {
    const view = renderDetail()
    await screen.findByText('Vendor launch')
    mattersApi.get.mockRejectedValue(codeError('E_INTERNAL'))
    view.show('MAT-0043')
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.queryByText('Vendor launch')).toBeNull()
    expect(document.querySelector('[aria-busy="true"]')).toBeNull()
  })
})

describe('详情里的附属读取失败', () => {
  test('待审提案、派发记录没读出来：说清楚并给「重新加载」，不当成「没有」', async () => {
    pending.readError = codeError('E_INTERNAL')
    renderDetail()
    await screen.findByText('Vendor launch')
    expect(screen.getByText('待审阅的提案没有加载出来')).toBeTruthy()
    expect(screen.getByText('行动项的派发记录没有加载出来')).toBeTruthy()
    const reloads = screen.getAllByRole('button', { name: i18n.t('common.reload') })
    expect(reloads).toHaveLength(2)
    reloads.forEach((button) => fireEvent.click(button))
    expect(pending.reload).toHaveBeenCalledTimes(2)
  })
})

describe('点一下就生效的写入', () => {
  const statusButton = (): HTMLElement => screen.getByRole('button', { name: '事项状态' })
  const toggle = (title: string): HTMLElement =>
    screen
      .getAllByRole('button', { name: title })
      .find((button) => button.hasAttribute('aria-pressed'))!
  const pickStatus = async (label: string): Promise<void> => {
    fireEvent.click(statusButton())
    fireEvent.click(await screen.findByRole('menuitemradio', { name: label }))
  }

  beforeEach(() => {
    mattersApi.patch.mockImplementation((_id: string, input: object, options) =>
      hold(options.expectedVersion, () => {
        server.matter = { ...server.matter, ...input }
      })
    )
    mattersApi.patchItem.mockImplementation((_id: string, itemId: number, input: object, options) =>
      hold(options.expectedVersion, () => {
        server.items = server.items.map((row) => (row.id === itemId ? { ...row, ...input } : row))
      })
    )
  })

  test('改状态：返回之前界面就变了；失败回滚并说清后果', async () => {
    renderDetail()
    await screen.findByText('Vendor launch')
    await pickStatus('受阻')
    await waitFor(() => expect(statusButton().textContent).toContain('受阻'))
    expect(held).toHaveLength(1)

    act(() => held[0]!.fail(codeError('E_VERSION_CONFLICT')))
    await waitFor(() => expect(statusButton().textContent).toContain('进行中'))
    expect(toasts().map((item) => [item.title, item.detail])).toEqual([
      ['事项更新失败', i18n.t('matters.toast.conflict')]
    ])
  })

  test('改状态成功后给 8 秒撤销，撤销写回原来的状态', async () => {
    const undo = descriptor({ patch: { status: 'active' } })
    mattersApi.patch.mockImplementation(async (_id: string, input: object) => {
      server.matter = { ...server.matter, ...input, version: 4 }
      return { matter: server.matter, undo }
    })
    renderDetail()
    await screen.findByText('Vendor launch')
    await pickStatus('受阻')
    await waitFor(() =>
      expect(toasts().map((toast) => toast.title)).toEqual(['已把「Vendor launch」改为「受阻」'])
    )
    expect(toasts()[0]!.action?.kind).toBe('undo')
    undoLatestToast()
    await waitFor(() => expect(applyUndo).toHaveBeenCalledWith(undo, { reason: '撤销' }))
  })

  test('连着勾两条再改状态：逐个写入、版本接着走，中途的重拉不让后面的闪回', async () => {
    server.items = [item({ id: 7 }), item({ id: 8, title: '整理报价' })]
    const { client } = renderDetail()
    await screen.findByText('推进联调')
    fireEvent.click(toggle('推进联调'))
    fireEvent.click(toggle('整理报价'))
    await pickStatus('受阻')
    const shown = (): unknown[] => [
      toggle('推进联调').getAttribute('aria-pressed'),
      toggle('整理报价').getAttribute('aria-pressed'),
      statusButton().textContent?.includes('受阻')
    ]
    await waitFor(() => expect(shown()).toEqual(['true', 'true', true]))
    expect(held.map((write) => write.version)).toEqual([3])

    act(() => held[0]!.land())
    await waitFor(() => expect(held).toHaveLength(2))
    // 服务端推送的变更通知也会触发重拉，这时后两次写入还没落库。
    await act(async () => {
      await refreshMatter(client, 'MAT-0042')
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(shown()).toEqual(['true', 'true', true])

    act(() => held[1]!.land())
    await waitFor(() => expect(held).toHaveLength(3))
    act(() => held[2]!.land())
    await waitFor(() => expect(client.isMutating()).toBe(0))
    expect(held.map((write) => write.version)).toEqual([3, 4, 5])
    expect(shown()).toEqual(['true', 'true', true])
    expect(toasts().map((toast) => toast.title)).toEqual(['已把「Vendor launch」改为「受阻」'])
    // 队列清空后补上推迟的那次重拉。
    await waitFor(() =>
      expect(client.getQueryState(['matters', 'detail', 'MAT-0042'])?.fetchStatus).toBe('idle')
    )
    expect(mattersApi.get.mock.calls.length).toBeGreaterThan(1)
  })

  test('中间夹了别人的修改：后一次写入按用户看到的版本发，由服务端判冲突', async () => {
    server.items = [item({ id: 7 })]
    renderDetail()
    await screen.findByText('推进联调')
    fireEvent.click(toggle('推进联调'))
    await waitFor(() => expect(held).toHaveLength(1))
    await pickStatus('受阻')
    server.matter = { ...server.matter, version: 4 }
    act(() => held[0]!.land())
    await waitFor(() => expect(held).toHaveLength(2))
    expect(held[1]!.version).toBe(3)
  })

  test('标签没有保存：回滚，并说清是标签', async () => {
    server.matter = matter({ tags: ['法务'] })
    renderDetail()
    await screen.findByText('Vendor launch')
    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('matters.actions.removeTag', { tag: '法务' }) })
    )
    await waitFor(() => expect(screen.queryByText('法务')).toBeNull())
    act(() => held[0]!.fail(codeError('E_INTERNAL')))
    await waitFor(() => expect(screen.getByText('法务')).toBeTruthy())
    expect(toasts().map((toast) => toast.title)).toEqual(['标签没有保存'])
  })

  test('正在勾选的只锁自己那一行', async () => {
    server.items = [item({ id: 7 }), item({ id: 8, title: '整理报价' })]
    renderDetail()
    await screen.findByText('推进联调')
    fireEvent.click(toggle('推进联调'))
    await waitFor(() => expect(held).toHaveLength(1))
    const disabled = screen
      .getAllByRole<HTMLButtonElement>('button', { name: '删除条目' })
      .map((button) => button.disabled)
    expect(disabled).toEqual([true, false])
  })
})

describe('删除和清除之后可以撤销', () => {
  test('删除条目', async () => {
    server.items = [item({ id: 7 })]
    const undo = {
      tool: 'matter_item_mutate',
      label: '恢复',
      input: { public_id: 'MAT-0042', operation: 'restore', item_id: 7, expected_version: 4 }
    }
    mattersApi.deleteItem.mockResolvedValue({ matter: matter({ version: 4 }), undo })
    renderDetail()
    await screen.findByText('推进联调')
    fireEvent.click(screen.getByRole('button', { name: '删除条目' }))
    await waitFor(() =>
      expect(toasts().map((toast) => toast.title)).toEqual(['已删除条目「推进联调」'])
    )
    undoLatestToast()
    await waitFor(() => expect(applyUndo).toHaveBeenCalledWith(undo, { reason: '撤销' }))
  })

  test('删除完成标志；勾选完成标志不出撤销提示', async () => {
    server.matter = matter({ goal_checks: [{ t: '合同已签', done: false }] })
    const undo = descriptor({ changes: { goal_checks: [{ t: '合同已签', done: false }] } })
    mattersApi.patch.mockResolvedValue({ matter: matter({ version: 4 }), undo })
    renderDetail()
    fireEvent.click(await screen.findByText('合同已签'))
    await waitFor(() => expect(mattersApi.patch).toHaveBeenCalledTimes(1))
    expect(toasts()).toEqual([])

    const row = screen.getByText('合同已签').closest('li')!
    await waitFor(() =>
      expect(
        row.querySelector<HTMLButtonElement>(
          `[aria-label="${i18n.t('matters.state.goalCheckRemove')}"]`
        )!.disabled
      ).toBe(false)
    )
    fireEvent.click(row.querySelector(`[aria-label="${i18n.t('matters.state.goalCheckRemove')}"]`)!)
    await waitFor(() => expect(toasts().map((toast) => toast.title)).toEqual(['已删除完成标志']))
  })

  test('完成标志全部满足：提示条旁边能直接标为已完成，带撤销；已完成时不出按钮', async () => {
    server.matter = matter({ goal_checks: [{ t: '合同已签', done: true }] })
    const undo = descriptor({ changes: { status: 'active' } })
    mattersApi.patch.mockResolvedValue({ matter: matter({ version: 4, status: 'done' }), undo })
    renderDetail()
    await screen.findByText(i18n.t('matters.state.goalChecksAllDone'))
    fireEvent.click(screen.getByRole('button', { name: i18n.t('matters.state.markDone') }))
    await waitFor(() =>
      expect(mattersApi.patch).toHaveBeenCalledWith(
        'MAT-0042',
        expect.objectContaining({ status: 'done' }),
        expect.anything()
      )
    )
    await waitFor(() =>
      expect(toasts().map((toast) => toast.title)).toEqual([
        i18n.t('matters.toast.statusChanged', {
          title: 'Vendor launch',
          status: i18n.t('matters.status.done')
        })
      ])
    )
    expect(toasts()[0]!.action?.kind).toBe('undo')
    cleanup()

    server.matter = matter({ status: 'done', goal_checks: [{ t: '合同已签', done: true }] })
    renderDetail()
    await screen.findByText(i18n.t('matters.state.goalChecksAllDone'))
    expect(screen.queryByRole('button', { name: i18n.t('matters.state.markDone') })).toBeNull()
  })

  test('改状态、加行动项、记进展三个按钮带着各自的单键提示', async () => {
    server.matter = matter()
    renderDetail()
    await screen.findByText('Vendor launch')
    const status = screen.getByRole('button', { name: i18n.t('matters.detail.status') })
    expect(status.getAttribute('aria-keyshortcuts')).toBe('S')
    expect(status.getAttribute('title')).toBeNull()
    // 还没有行动项时，空状态里的「行动项」按钮就是 A 键打开的那个入口。
    const addAction = screen.getByRole('button', { name: i18n.t('matters.item.kinds.action') })
    expect(addAction.getAttribute('aria-keyshortcuts')).toBe('A')
    fireEvent.click(screen.getByRole('tab', { name: i18n.t('matters.tabs.timeline') }))
    const progress = await screen.findAllByRole('button', { name: i18n.t('matters.progress.add') })
    expect(progress.some((button) => button.getAttribute('aria-keyshortcuts') === 'P')).toBe(true)
  })

  test('进展写到一半切 tab、切事项再回来：记录框还开着，写的内容还在', async () => {
    server.matter = matter()
    const { show } = renderDetail()
    await screen.findByText('Vendor launch')
    const timelineTab = (): HTMLElement =>
      screen.getByRole('tab', { name: i18n.t('matters.tabs.timeline') })
    fireEvent.click(timelineTab())
    fireEvent.click(
      (await screen.findAllByRole('button', { name: i18n.t('matters.progress.add') }))[0]!
    )
    const titleInput = await screen.findByRole('textbox', {
      name: i18n.t('matters.progress.titleLabel')
    })
    fireEvent.change(titleInput, { target: { value: '法务回了意见' } })

    fireEvent.click(screen.getByRole('tab', { name: i18n.t('matters.tabs.state') }))
    fireEvent.click(timelineTab())
    expect(
      (
        await screen.findByRole<HTMLInputElement>('textbox', {
          name: i18n.t('matters.progress.titleLabel')
        })
      ).value
    ).toBe('法务回了意见')

    server.matter = matter({ id: 43, public_id: 'MAT-0043', title: 'Next one' })
    show('MAT-0043')
    await screen.findByText('Next one')
    server.matter = matter()
    show('MAT-0042')
    await screen.findByText('Vendor launch')
    fireEvent.click(timelineTab())
    expect(
      (
        await screen.findByRole<HTMLInputElement>('textbox', {
          name: i18n.t('matters.progress.titleLabel')
        })
      ).value
    ).toBe('法务回了意见')
    expect(screen.getByText(i18n.t('matters.progress.draftRestored'))).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: i18n.t('matters.actions.cancel') }))
    fireEvent.click(screen.getByRole('tab', { name: i18n.t('matters.tabs.state') }))
    fireEvent.click(timelineTab())
    expect(
      screen.queryByRole('textbox', { name: i18n.t('matters.progress.titleLabel') })
    ).toBeNull()
  })

  test('清除等待原因和截止时间', async () => {
    server.matter = matter({ waiting_context: { note: '等法务' }, due_at: 1_900_000_000_000 })
    mattersApi.patch.mockImplementation(async (_id: string, input: object) => ({
      matter: matter({ version: 4 }),
      undo: descriptor({ changes: input })
    }))
    renderDetail()
    await screen.findByText('Vendor launch')
    fireEvent.click(screen.getByRole('button', { name: '清除等待原因' }))
    await waitFor(() => expect(toasts().map((toast) => toast.title)).toEqual(['已清除等待原因']))
    expect(toasts()[0]!.action?.kind).toBe('undo')
    fireEvent.click(screen.getByRole('button', { name: '清除截止时间' }))
    await waitFor(() =>
      expect(toasts().some((toast) => toast.title === '已清除截止时间')).toBe(true)
    )
  })
})

describe('归档', () => {
  test('写入成功就通知事项页，不等刷新；撤销之后再通知一次', async () => {
    const undo = {
      tool: 'matter_update',
      label: '恢复',
      input: { public_id: 'MAT-0042', operation: 'reopen', expected_version: 4 }
    }
    mattersApi.archive.mockResolvedValue({ matter: matter({ version: 4 }), undo })
    const { onLeave, onUndone } = renderDetail()
    await screen.findByText('Vendor launch')
    let finishRefresh = (): void => {}
    mattersApi.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRefresh = () => resolve({ ...server, timeline: [] })
        })
    )
    fireEvent.click(screen.getByRole('button', { name: i18n.t('matters.detail.more') }))
    fireEvent.click(await screen.findByText(i18n.t('matters.actions.archive')))
    await waitFor(() => expect(onLeave).toHaveBeenCalledWith('MAT-0042'))
    act(() => finishRefresh())
    await waitFor(() => expect(toasts()).toHaveLength(1))
    expect(onUndone).not.toHaveBeenCalled()
    undoLatestToast()
    await waitFor(() => expect(onUndone).toHaveBeenCalledWith('MAT-0042', 'undone'))
  })
})

/** 读模型里一份待审提案的卡；牌面「打开」会打开这份提案的审阅弹窗 */
function proposalCard(updateId: number): DecisionItemDto {
  return {
    ...reviewDto,
    id: `proposal:${updateId}`,
    matter: { public_id: 'MAT-0042', title: 'Vendor launch', priority: 'p1' },
    answer_via: { ...reviewDto.answer_via, matter_public_id: 'MAT-0042', update_id: updateId },
    review: { ...reviewDto.review!, update_id: updateId }
  }
}

const frontCardId = (): string | null =>
  document.querySelector('[data-slot="0"] [data-card]')?.getAttribute('data-card') ?? null

describe('查看提案', () => {
  /** 牌面的「打开」在前面那张卡的「更多」菜单里 */
  const clickOpen = async (): Promise<void> => {
    const front = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(
        '[data-testid="matter-needs-me"] [data-slot="0"]'
      )
      expect(el).not.toBeNull()
      return el!
    })
    fireEvent.click(
      within(front).getByRole('button', { name: i18n.t('decisions.deck.option.more') })
    )
    fireEvent.click(
      await within(front).findByRole('menuitem', {
        name: new RegExp(i18n.t('decisions.option.reviewItems'))
      })
    )
  }

  test('牌面「打开」打开审阅；没打开就说明，再点会重新请求', async () => {
    pending.updates = [
      { id: 11, change_count: 2, created_at: 1, agent_run_id: 5, summary: null }
    ] satisfies Partial<MatterUpdateSummary>[]
    pending.decisions = [proposalCard(11)]
    let failOpen: (error: Error) => void = () => {}
    mattersApi.getUpdate.mockImplementation(
      () => new Promise((_resolve, reject) => (failOpen = reject))
    )
    renderDetail()
    await screen.findByText('Vendor launch')
    await clickOpen()
    await waitFor(() => expect(mattersApi.getUpdate).toHaveBeenCalledTimes(1))
    expect(mattersApi.getUpdate.mock.calls[0]).toContain(11)

    act(() => failOpen(codeError('E_CHILD_NOT_FOUND')))
    await waitFor(() =>
      expect(toasts().map((toast) => [toast.title, toast.detail])).toEqual([
        ['提案没能打开', i18n.t('matters.errors.childNotFound')]
      ])
    )
    await clickOpen()
    await waitFor(() => expect(mattersApi.getUpdate).toHaveBeenCalledTimes(2))
  })

  test('提案还没打开就切到别的事项：不拿上一条的提案去请求，也不弹失败提示', async () => {
    pending.updates = [
      { id: 11, change_count: 2, created_at: 1, agent_run_id: 5, summary: null }
    ] satisfies Partial<MatterUpdateSummary>[]
    pending.decisions = [proposalCard(11)]
    mattersApi.getUpdate.mockImplementation((matterId: string) =>
      matterId === 'MAT-0042'
        ? new Promise(() => {})
        : Promise.reject(codeError('E_CHILD_NOT_FOUND'))
    )
    const { client, show } = renderDetail()
    await screen.findByText('Vendor launch')
    await clickOpen()
    await waitFor(() => expect(mattersApi.getUpdate).toHaveBeenCalledTimes(1))

    server.matter = matter({ id: 43, public_id: 'MAT-0043', title: 'Next one' })
    show('MAT-0043')
    await screen.findByText('Next one')
    await waitFor(() =>
      expect(client.isFetching({ queryKey: ['matters', 'detail', 'MAT-0043'] })).toBe(0)
    )
    expect(mattersApi.getUpdate).toHaveBeenCalledTimes(1)
    expect(toasts()).toEqual([])
  })
})

describe('资料和干系人没读出来', () => {
  test('标签页不显示 0，正文说没加载出来而不是「还没有」，重试后恢复', async () => {
    mattersApi.listResources.mockRejectedValue(codeError('E_INTERNAL'))
    mattersApi.listStakeholders.mockRejectedValue(codeError('E_INTERNAL'))
    renderDetail()
    await screen.findByText('Vendor launch')
    const contextTab = (): HTMLElement =>
      screen.getByRole('tab', { name: new RegExp(i18n.t('matters.tabs.context')) })
    fireEvent.click(contextTab())
    expect(await screen.findByText(i18n.t('matters.context.resourcesLoadFailed'))).toBeTruthy()
    expect(screen.getByText(i18n.t('matters.context.stakeholdersLoadFailed'))).toBeTruthy()
    expect(screen.queryByText(i18n.t('matters.context.noResourcesTitle'))).toBeNull()
    expect(screen.queryByText(i18n.t('matters.context.noStakeholdersTitle'))).toBeNull()
    expect(contextTab().textContent).not.toMatch(/\d/)
    expect(
      within(contextTab()).getByLabelText(i18n.t('matters.context.loadIncomplete'))
    ).toBeTruthy()

    mattersApi.listResources.mockResolvedValue([])
    mattersApi.listStakeholders.mockResolvedValue([])
    for (const button of screen.getAllByRole('button', { name: i18n.t('common.reload') })) {
      fireEvent.click(button)
    }
    expect(await screen.findByText(i18n.t('matters.context.noResourcesTitle'))).toBeTruthy()
    expect(await screen.findByText(i18n.t('matters.context.noStakeholdersTitle'))).toBeTruthy()
    expect(contextTab().textContent).toContain('0')
  })
})

describe('跟进 Agent 胶囊', () => {
  test('找不到绑定的配置档：显示通用说法，不露配置档编号', async () => {
    server.matter = matter({ agent_enabled: true, agent_profile_id: 'gone-profile' })
    renderDetail()
    await screen.findByText('Vendor launch')
    expect(document.body.textContent).not.toContain('gone-profile')
    expect(document.body.textContent).toContain(i18n.t('matters.agentBinding.title'))
  })
})

describe('等待原因的入口', () => {
  const waitingInput = (): Promise<HTMLElement> =>
    screen.findByRole('textbox', { name: i18n.t('matters.detail.waitingEdit') })

  test('「更多」里记下在等什么：等待条直接进入编辑，回车保存', async () => {
    mattersApi.patch.mockResolvedValue({ matter: matter({ version: 4 }), undo: null })
    renderDetail()
    await screen.findByText('Vendor launch')
    fireEvent.click(screen.getByRole('button', { name: i18n.t('matters.detail.more') }))
    fireEvent.click(
      await screen.findByRole('menuitem', { name: new RegExp(i18n.t('matters.detail.waitingAdd')) })
    )
    const input = await waitingInput()
    await waitFor(() => expect(document.activeElement).toBe(input))
    fireEvent.change(input, { target: { value: '等法务回复' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() =>
      expect(mattersApi.patch).toHaveBeenCalledWith(
        'MAT-0042',
        { waiting_context: { note: '等法务回复' } },
        { expectedVersion: 3 }
      )
    )
  })

  test('状态改成「等待中」且还没写等待原因：直接展开输入框', async () => {
    mattersApi.patch.mockResolvedValue({ matter: matter({ version: 4 }), undo: null })
    renderDetail()
    await screen.findByText('Vendor launch')
    fireEvent.click(screen.getByRole('button', { name: '事项状态' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: '等待中' }))
    expect(await waitingInput()).toBeTruthy()
  })

  test('已经写了等待原因：改成「等待中」不再打开输入框', async () => {
    server.matter = matter({ waiting_context: { note: '等法务' } })
    mattersApi.patch.mockResolvedValue({ matter: matter({ version: 4 }), undo: null })
    renderDetail()
    await screen.findByText('Vendor launch')
    fireEvent.click(screen.getByRole('button', { name: '事项状态' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: '等待中' }))
    await waitFor(() => expect(mattersApi.patch).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('textbox', { name: i18n.t('matters.detail.waitingEdit') })).toBeNull()
  })
})

describe('完成标志与截止时间先改界面', () => {
  beforeEach(() => {
    mattersApi.patch.mockImplementation((_id: string, input: object, options) =>
      hold(options.expectedVersion, () => {
        server.matter = { ...server.matter, ...input }
      })
    )
  })
  const check = (text: string): HTMLButtonElement =>
    screen.getByText(text).closest('button') as HTMLButtonElement

  test('勾一条完成标志：返回之前就勾上，别的完成标志和删除钮不被锁；失败回滚', async () => {
    server.matter = matter({
      goal_checks: [
        { t: '合同已签', done: false },
        { t: '付款到账', done: false }
      ]
    })
    renderDetail()
    await screen.findByText('合同已签')
    fireEvent.click(check('合同已签'))
    await waitFor(() => expect(check('合同已签').getAttribute('aria-pressed')).toBe('true'))
    expect(held).toHaveLength(1)
    expect(check('付款到账').disabled).toBe(false)
    const removeButtons = screen.getAllByRole<HTMLButtonElement>('button', {
      name: i18n.t('matters.state.goalCheckRemove')
    })
    expect(removeButtons.map((button) => button.disabled)).toEqual([false, false])

    act(() => held[0]!.fail(codeError('E_INTERNAL')))
    await waitFor(() => expect(check('合同已签').getAttribute('aria-pressed')).toBe('false'))
    expect(toasts().map((toast) => toast.title)).toEqual(['事项更新失败'])
  })

  test('新加的完成标志还在保存时，勾选和删除先等它：不会把新加的那条覆盖掉', async () => {
    server.matter = matter({ goal_checks: [{ t: '合同已签', done: false }] })
    renderDetail()
    await screen.findByText('合同已签')
    fireEvent.click(screen.getByRole('button', { name: i18n.t('matters.state.goalCheckAdd') }))
    const input = await screen.findByPlaceholderText(i18n.t('matters.state.goalCheckPlaceholder'))
    fireEvent.change(input, { target: { value: '付款到账' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(held).toHaveLength(1))

    expect(check('合同已签').disabled).toBe(true)
    expect(
      screen.getByRole<HTMLButtonElement>('button', {
        name: i18n.t('matters.state.goalCheckRemove')
      }).disabled
    ).toBe(true)

    act(() => held[0]!.land())
    await screen.findByText('付款到账')
    await waitFor(() => expect(check('合同已签').disabled).toBe(false))
    fireEvent.click(check('合同已签'))
    await waitFor(() => expect(held).toHaveLength(2))
    expect(mattersApi.patch).toHaveBeenLastCalledWith(
      'MAT-0042',
      {
        goal_checks: [
          { t: '合同已签', done: true },
          { t: '付款到账', done: false }
        ]
      },
      { expectedVersion: 4 }
    )
  })

  test('新加的完成标志还没存好时又保存了背景：勾选和删除仍然等新加的那条', async () => {
    server.matter = matter({ goal_checks: [{ t: '合同已签', done: false }] })
    renderDetail()
    await screen.findByText('合同已签')
    fireEvent.click(screen.getByRole('button', { name: i18n.t('matters.state.goalCheckAdd') }))
    const input = await screen.findByPlaceholderText(i18n.t('matters.state.goalCheckPlaceholder'))
    fireEvent.change(input, { target: { value: '付款到账' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(held).toHaveLength(1))

    fireEvent.click(screen.getByRole('button', { name: i18n.t('matters.actions.edit') }))
    const background = screen.getByLabelText(i18n.t('matters.state.backgroundLabel'))
    fireEvent.change(background, { target: { value: '供应商换人' } })
    fireEvent.keyDown(background, { key: 'Enter', metaKey: true })
    await waitFor(() => expect(mattersApi.patch).toHaveBeenCalledTimes(1))
    await act(async () => {})

    expect(check('合同已签').disabled).toBe(true)

    act(() => held[0]!.land())
    await waitFor(() => expect(held).toHaveLength(2))
    expect(check('合同已签').disabled).toBe(false)
  })

  test('清除截止时间：返回之前就清掉，成功后给撤销提示', async () => {
    server.matter = matter({ due_at: 1_900_000_000_000 })
    renderDetail()
    await screen.findByText('Vendor launch')
    fireEvent.click(screen.getByRole('button', { name: '清除截止时间' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: '清除截止时间' })).toBeNull())
    expect(screen.getByText(i18n.t('matters.detail.noDue'))).toBeTruthy()
    expect(held).toHaveLength(1)
    act(() => held[0]!.land())
    await waitFor(() => expect(toasts().map((toast) => toast.title)).toEqual(['已清除截止时间']))
  })
})

describe('只用键盘', () => {
  const press = (key: string, target: Element = document.body): void =>
    void fireEvent.keyDown(target, { key })

  test('S 打开状态菜单；P 打开记进展；A 打开添加条目，Esc 关闭且不写入', async () => {
    renderDetail()
    await screen.findByText('Vendor launch')

    press('s')
    expect(await screen.findByRole('menuitemradio', { name: '受阻' })).toBeTruthy()
    press('Escape', document.activeElement!)
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

    press('p')
    expect(
      screen
        .getByRole('tab', { name: new RegExp(i18n.t('matters.tabs.timeline')) })
        .getAttribute('aria-selected')
    ).toBe('true')

    press('a')
    const dialog = await screen.findByRole('dialog')
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    // 点一下弹窗里的文字，焦点会落到最近的可聚焦祖先上。
    ;(document.activeElement as HTMLElement).blur()
    dialog.closest<HTMLElement>('[tabindex="-1"]')?.focus()
    press('Escape', document.activeElement!)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(mattersApi.patch).not.toHaveBeenCalled()
  })

  test('没有提案时 R 不做事；归档的事项 P、A 不做事', async () => {
    server.matter = matter({ archived_at: 5 })
    renderDetail()
    await screen.findByText('Vendor launch')
    const selected = screen
      .getAllByRole('tab')
      .findIndex((tab) => tab.getAttribute('aria-selected') === 'true')
    press('r')
    press('p')
    press('a')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(mattersApi.getUpdate).not.toHaveBeenCalled()
    expect(
      screen.getAllByRole('tab').findIndex((tab) => tab.getAttribute('aria-selected') === 'true')
    ).toBe(selected)
  })

  test('标签页用方向键、Home、End 切换，焦点跟着走', async () => {
    renderDetail()
    await screen.findByText('Vendor launch')
    const tabs = (): HTMLElement[] => screen.getAllByRole('tab')
    const current = (): number =>
      tabs().findIndex((tab) => tab.getAttribute('aria-selected') === 'true')
    press('Home', tabs()[current()]!)
    expect(current()).toBe(0)
    press('ArrowRight', tabs()[0]!)
    expect(current()).toBe(1)
    expect(document.activeElement).toBe(tabs()[1])
    expect(tabs().map((tab) => tab.tabIndex)).toEqual(tabs().map((_, i) => (i === 1 ? 0 : -1)))
    press('Home', tabs()[1]!)
    press('ArrowLeft', tabs()[0]!)
    expect(current()).toBe(tabs().length - 1)
  })
})

describe('多份提案', () => {
  test('R 把最早的一份提案提到「需要我」最前，不直接打开审阅', async () => {
    pending.updates = [
      { id: 12, change_count: 5, created_at: 2, agent_run_id: 6, summary: null },
      { id: 11, change_count: 2, created_at: 1, agent_run_id: 5, summary: null }
    ] satisfies Partial<MatterUpdateSummary>[]
    pending.decisions = [proposalCard(12), proposalCard(11)]
    mattersApi.getUpdate.mockImplementation(() => new Promise(() => {}))
    renderDetail()
    await screen.findByText('Vendor launch')
    await waitFor(() => expect(frontCardId()).toBe('proposal:12'))
    expect(screen.queryByText(/提出了 2 项变化/)).toBeNull()

    fireEvent.keyDown(document.body, { key: 'r' })
    await waitFor(() => expect(frontCardId()).toBe('proposal:11'))
    expect(mattersApi.getUpdate).not.toHaveBeenCalled()
  })
})

describe('保留没写进去的输入', () => {
  test('行动项改名失败：编辑框和输入都还在，可以再试', async () => {
    server.items = [item()]
    mattersApi.patchItem.mockRejectedValue(codeError('E_INTERNAL'))
    renderDetail()
    await screen.findByText('推进联调')
    fireEvent.click(screen.getByRole('button', { name: '编辑标题' }))
    const input = screen.getByRole('textbox', { name: '编辑标题' })
    fireEvent.change(input, { target: { value: '推进二期联调' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(toasts()).toHaveLength(1))
    expect(screen.getByDisplayValue('推进二期联调')).toBeTruthy()
  })

  test('永久删除的确认编号在 Esc 关闭后不留着', async () => {
    server.matter = matter({ deleted_at: 5 })
    renderDetail()
    await screen.findByText('Vendor launch')
    const openDelete = async (): Promise<HTMLInputElement> => {
      fireEvent.click(screen.getByRole('button', { name: i18n.t('matters.detail.more') }))
      fireEvent.click(await screen.findByText(i18n.t('matters.actions.permanentDelete')))
      return screen.findByRole<HTMLInputElement>('textbox', {
        name: i18n.t('matters.delete.title')
      })
    }
    const input = await openDelete()
    fireEvent.change(input, { target: { value: 'MAT-0042' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect((await openDelete()).value).toBe('')
  })
})

describe('永久删除进行中', () => {
  test('再按回车或按住回车连发，不会再发一次', async () => {
    server.matter = matter({ deleted_at: 5 })
    mattersApi.permanentDelete.mockImplementation(() => new Promise(() => {}))
    renderDetail()
    await screen.findByText('Vendor launch')
    fireEvent.click(screen.getByRole('button', { name: i18n.t('matters.detail.more') }))
    fireEvent.click(await screen.findByText(i18n.t('matters.actions.permanentDelete')))
    const input = await screen.findByRole<HTMLInputElement>('textbox', {
      name: i18n.t('matters.delete.title')
    })
    fireEvent.change(input, { target: { value: 'MAT-0042' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(mattersApi.permanentDelete).toHaveBeenCalledTimes(1))
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.keyDown(input, { key: 'Enter', repeat: true })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(mattersApi.permanentDelete).toHaveBeenCalledTimes(1)
    expect(input.readOnly).toBe(true)
  })
})

describe('资料抽屉里的写入', () => {
  let resources: Array<{ resource: Record<string, unknown>; link: Record<string, unknown> }>
  beforeEach(() => {
    resources = [
      {
        resource: {
          id: 9,
          kind: 'doc',
          provider: 'notion',
          external_key: 'page:abc',
          canonical_url: null,
          title: '交付方案 v3',
          metadata: {},
          sum: null,
          revision: null,
          access_policy: 'allowed',
          last_checked_at: null,
          available: true
        },
        link: {
          id: 9,
          matter_id: 42,
          resource_id: 9,
          relation_type: null,
          pinned: false,
          added_by_kind: 'user',
          added_by_id: null,
          confidence: null,
          provenance: {},
          confirmed_at: 1,
          sub_state: 'none',
          deleted_at: null,
          created_at: 0,
          updated_at: 0
        }
      }
    ]
    mattersApi.listResources.mockImplementation(async () => resources)
    mattersApi.listResourceVersions.mockResolvedValue({ tracks_versions: false, items: [] })
    mattersApi.patchResource.mockImplementation(
      (
        _matterId: string,
        _resourceId: number,
        input: { pinned?: boolean; access_policy?: string },
        { expectedVersion }: { expectedVersion: number }
      ) =>
        hold(expectedVersion, () => {
          resources = resources.map((row) => ({
            resource: {
              ...row.resource,
              ...(input.access_policy && { access_policy: input.access_policy })
            },
            link: { ...row.link, ...(input.pinned !== undefined && { pinned: input.pinned }) }
          }))
        })
    )
  })

  async function openDrawer(): Promise<HTMLElement> {
    renderDetail()
    await screen.findByText('Vendor launch')
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(i18n.t('matters.tabs.context')) }))
    fireEvent.click(await screen.findByText('交付方案 v3'))
    return screen.findByRole('dialog')
  }

  test('置顶：按钮马上变「取消置顶」，写入期间不能再点；成功后再点就是取消置顶', async () => {
    const drawer = await openDrawer()
    fireEvent.click(within(drawer).getByRole('button', { name: '置顶' }))
    const unpin = await within(drawer).findByRole('button', { name: '取消置顶' })
    expect(unpin.hasAttribute('disabled')).toBe(true)
    await act(async () => held[0].land())
    await waitFor(() =>
      expect(
        within(drawer).getByRole('button', { name: '取消置顶' }).hasAttribute('disabled')
      ).toBe(false)
    )
    fireEvent.click(within(drawer).getByRole('button', { name: '取消置顶' }))
    await waitFor(() => expect(mattersApi.patchResource).toHaveBeenCalledTimes(2))
    expect(mattersApi.patchResource.mock.calls[1][2]).toEqual({ pinned: false })
  })

  test('置顶失败：按钮回到「置顶」并提示', async () => {
    const drawer = await openDrawer()
    fireEvent.click(within(drawer).getByRole('button', { name: '置顶' }))
    await within(drawer).findByRole('button', { name: '取消置顶' })
    await act(async () => held[0].fail(codeError('E_INTERNAL')))
    expect(await within(drawer).findByRole('button', { name: '置顶' })).toBeTruthy()
    expect(toasts().length).toBeGreaterThan(0)
  })

  test('改可见性：控件停在新档位，可以撤销回原来的档位', async () => {
    const drawer = await openDrawer()
    fireEvent.click(within(drawer).getByRole('tab', { name: '仅元数据' }))
    await waitFor(() =>
      expect(
        within(drawer).getByRole('tab', { name: '仅元数据' }).getAttribute('aria-selected')
      ).toBe('true')
    )
    await act(async () => held[0].land())
    await waitFor(() => expect(toasts()[0]?.action?.kind).toBe('undo'))
    expect(
      within(drawer).getByRole('tab', { name: '仅元数据' }).getAttribute('aria-selected')
    ).toBe('true')
    await act(async () => undoLatestToast())
    await waitFor(() => expect(mattersApi.patchResource).toHaveBeenCalledTimes(2))
    expect(mattersApi.patchResource.mock.calls[1][2]).toEqual({
      access_policy: 'allowed',
      scope: 'resource'
    })
    expect(
      within(drawer).getByRole('tab', { name: '允许读取' }).getAttribute('aria-selected')
    ).toBe('true')
  })

  test('撤销可见性时撞上版本冲突：重新拉事项，下一次操作才有新版本可用', async () => {
    const drawer = await openDrawer()
    fireEvent.click(within(drawer).getByRole('tab', { name: '仅元数据' }))
    await waitFor(() => expect(held).toHaveLength(1))
    await act(async () => held[0].land())
    await waitFor(() => expect(toasts()[0]?.action?.kind).toBe('undo'))
    await waitFor(() => expect(mattersApi.get.mock.calls.length).toBeGreaterThan(1))
    const reads = mattersApi.get.mock.calls.length
    await act(async () => undoLatestToast())
    await waitFor(() => expect(held).toHaveLength(2))
    await act(async () => held[1].fail(codeError('E_VERSION_CONFLICT')))
    await waitFor(() => expect(mattersApi.get.mock.calls.length).toBeGreaterThan(reads))
  })
})

function renderDetail(): {
  client: QueryClient
  onBack: ReturnType<typeof vi.fn>
  onLeave: ReturnType<typeof vi.fn>
  onUndone: ReturnType<typeof vi.fn>
  show(matterId: string): void
  unmount(): void
} {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  const onBack = vi.fn()
  const onLeave = vi.fn()
  const onUndone = vi.fn()
  const tree = (matterId: string): React.ReactElement => (
    <SharedMotionContext.Provider value={defaultMotionEnv(true)}>
      <QueryClientProvider client={client}>
        <MatterDetail
          matterId={matterId}
          onBack={onBack}
          onRemoved={vi.fn()}
          onLifecycleLeave={onLeave}
          onLifecycleUndone={onUndone}
        />
      </QueryClientProvider>
    </SharedMotionContext.Provider>
  )
  const view = render(tree('MAT-0042'))
  return {
    client,
    onBack,
    onLeave,
    onUndone,
    show: (matterId) => view.rerender(tree(matterId)),
    unmount: view.unmount
  }
}

function item(overrides: Partial<MatterItem> = {}): MatterItem {
  return {
    id: 7,
    matter_id: 42,
    kind: 'action',
    title: '推进联调',
    description: null,
    position: 0,
    status: 'open',
    priority: null,
    owner_kind: null,
    owner_id: null,
    waiting_on_stakeholder_id: null,
    due_at: null,
    completed_at: null,
    checklist: [],
    source_resource_id: null,
    source_locator: null,
    created_at: 1,
    updated_at: 1,
    deleted_at: null,
    ...overrides
  }
}

function matter(overrides: Partial<Matter> = {}): Matter {
  return {
    id: 42,
    public_id: 'MAT-0042',
    title: 'Vendor launch',
    background: '',
    goal: '',
    matter_type: null,
    tags: [],
    status: 'active',
    health: 'on_track',
    priority: 'p1',
    owner_id: null,
    source: 'desktop_ui',
    due_at: null,
    waiting_context: null,
    next_attention_at: null,
    attention_reason: null,
    last_activity_at: null,
    latest_accepted_update_id: null,
    current_summary: null,
    summary_at: null,
    summary_by_kind: null,
    summary_by_id: null,
    version: 3,
    archived_at: null,
    archived_by_kind: null,
    archived_by_id: null,
    deleted_at: null,
    deleted_by_kind: null,
    deleted_by_id: null,
    purge_after: null,
    created_at: 1,
    updated_at: 1,
    ...overrides
  }
}

describe('关闭跟进规则之后点「重新打开」', () => {
  const draft = '只看报价'
  const instructions = (): Promise<HTMLTextAreaElement> =>
    screen.findByPlaceholderText<HTMLTextAreaElement>(/^例：只盯 Acme/)

  async function closeWithDraft(): Promise<ReturnType<typeof renderDetail>> {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => ({ data: {} }) }))
    )
    pending.updates = [
      { id: 11, change_count: 2, created_at: 1, agent_run_id: 5, summary: null }
    ] satisfies Partial<MatterUpdateSummary>[]
    const view = renderDetail()
    fireEvent.click(await screen.findByText(i18n.t('matters.detail.agentUnbound')))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(screen.getByText('高级 · 在全局配置之上追加'))
    fireEvent.change(await instructions(), { target: { value: draft } })
    // 点过弹窗里的文字或遮罩之后，焦点落在最近的可聚焦祖先上。
    fireEvent.keyDown(dialog.closest('[tabindex="-1"]')!, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    return view
  }
  afterEach(() => {
    vi.unstubAllGlobals()
    clearMatterEditDraft('MAT-0042:agentConfig')
    resetMatterWorkspace()
  })

  const reopen = (): void => {
    const toast = useToastStore.getState().items.at(-1)
    expect(toast?.action?.label).toBe('重新打开')
    act(() => toast?.action?.onClick())
  }

  test('还在这条事项上：重新打开，草稿还在', async () => {
    await closeWithDraft()
    reopen()
    expect(await screen.findByText('有未保存的修改')).toBeTruthy()
  })

  test('已经离开事项页或去了看板：回到这条事项并重新打开；之后再进来不会自己弹出', async () => {
    const view = await closeWithDraft()
    view.unmount()
    useMatterWorkspace.setState({ tab: 'board' })
    reopen()
    expect(useMatterWorkspace.getState()).toMatchObject({ tab: 'list', selectedId: 'MAT-0042' })
    const reopened = renderDetail()
    expect(await screen.findByText('有未保存的修改')).toBeTruthy()
    reopened.unmount()
    renderDetail()
    await screen.findByText('Vendor launch')
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
