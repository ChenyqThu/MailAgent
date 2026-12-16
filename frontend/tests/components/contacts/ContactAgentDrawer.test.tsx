// @vitest-environment happy-dom
//
// 工作台抽屉 v2 的接线：
//   · 队列 tab 同时渲染 pending 与 blocked 两批（后端 `list_suggestions` 只收单个 status，
//     所以是两条查询 —— 少发一条 = 被拦下的建议在界面上凭空消失，与验收「留在队列」相反）；
//   · merge 采纳 → 关抽屉 + 把服务端交回的 id 对交给合并预览（合并本身不在这里落库）；
//   · 采纳被守卫拦下 → 走的是**错误信封**，失效两条队列后那条从 blocked 里读回来；
//   · 运行 tab：主按钮 / 上次扫描行 / 历史列表 / 画像批处理只读镜子，两个新端点各自
//     optional 兜底（后端批未合并 → 显示加载失败，不炸页面）；
//   · 脚部跳转行：在 store 里点名治理行 id 后 navigate 到 /agents。
//
// v2 起抽屉里**没有**工具 tab（工具清单迁去团队页的「通讯录治理」配置页），
// 相应断言随之搬去那一页的测试。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const {
  listSuggestions,
  adoptSuggestion,
  ignoreSuggestion,
  reopenSuggestion,
  bulkResolveSuggestions,
  bulkReopenSuggestions,
  runAgentScan,
  list,
  agentStatus,
  agentHistory,
  profileDailySummary
} = vi.hoisted(() => ({
  listSuggestions: vi.fn(),
  adoptSuggestion: vi.fn(),
  ignoreSuggestion: vi.fn(),
  reopenSuggestion: vi.fn(),
  bulkResolveSuggestions: vi.fn(),
  bulkReopenSuggestions: vi.fn(),
  runAgentScan: vi.fn(),
  list: vi.fn(),
  agentStatus: vi.fn(),
  agentHistory: vi.fn(),
  profileDailySummary: vi.fn()
}))

vi.mock('@shared/api/contacts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/api/contacts')>()
  return {
    ...actual,
    createContactsApi: () => ({
      listSuggestions,
      adoptSuggestion,
      ignoreSuggestion,
      reopenSuggestion,
      bulkResolveSuggestions,
      bulkReopenSuggestions,
      runAgentScan,
      list,
      agentStatus,
      agentHistory,
      profileDailySummary
    })
  }
})

const { toastSuccess, toastInfo } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastInfo: vi.fn()
}))
vi.mock('@shared/state/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/state/toast')>()),
  toastSuccess,
  toastInfo
}))

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }))

import i18n from '@shared/i18n'
import { ContactAgentDrawer } from '@shared/components/contacts/ContactAgentDrawer'
import { useAgentsNavigation } from '@shared/components/agents/navigation'
import { useContactNavigation } from '@shared/components/contacts/navigation'
import { useToastStore } from '@shared/state/toast'
import type { ContactGovernanceSuggestion } from '@shared/api/types/contact'

await i18n.changeLanguage('zh-CN')

const PENDING: ContactGovernanceSuggestion = {
  id: 11,
  type: 'merge',
  contact_ids: [1, 2],
  payload: { winner_contact_id: 2, loser_contact_id: 1 },
  evidence: [{ message_id: '<a@corp.test>', quote: '往后请发到新地址' }],
  confidence: 0.9,
  status: 'pending',
  block_reason: null,
  created_at: 1_755_000_000_000,
  decided_at: null
}

const BLOCKED: ContactGovernanceSuggestion = {
  id: 12,
  type: 'identity',
  contact_ids: [3],
  payload: { field: 'department', value: 'Legal' },
  evidence: [{ message_id: '<b@corp.test>', quote: 'Legal, Meridian' }],
  confidence: 0.5,
  status: 'blocked',
  block_reason: 'E_FIELD_LOCKED: identity field is locked: department',
  created_at: 1_754_000_000_000,
  decided_at: 1_754_100_000_000
}

function renderDrawer(
  over: {
    onMergePair?: (pair: [number, number], suggestionId: number) => void
    open?: boolean
  } = {}
): {
  onOpenChange: ReturnType<typeof vi.fn>
  /** 切 `open` prop 而不重新挂载——测试「抽屉恒挂载」下的 tab 记忆/重置行为。 */
  rerender: (open: boolean) => void
} {
  const onOpenChange = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const renderOpen = (open: boolean): React.ReactElement => (
    <QueryClientProvider client={client}>
      <ContactAgentDrawer
        open={open}
        onOpenChange={onOpenChange}
        onOpenPerson={vi.fn()}
        onMergePair={over.onMergePair ?? vi.fn()}
      />
    </QueryClientProvider>
  )
  const view = render(renderOpen(over.open ?? true))
  return { onOpenChange, rerender: (open) => view.rerender(renderOpen(open)) }
}

/** 切到「运行」tab 并等它的两条查询落定。 */
async function openRunsTab(): Promise<void> {
  fireEvent.click(screen.getByText('运行'))
  await waitFor(() => expect(agentHistory).toHaveBeenCalled())
}

/** 等 agent-status 那条查询真的落定再断言。
 *  🔴 「什么都不该多渲染」这类否定断言如果在数据回来之前就跑，是**恒绿**的（把组件改坏也
 *  不会红）—— 这个 helper 就是防那种装饰性断言：先确认 queryFn 被调用，再在 act 里 await
 *  同一个 promise，让 react-query 的状态更新与重渲染都提交完。 */
async function settleAgentStatus(): Promise<void> {
  await waitFor(() => expect(agentStatus).toHaveBeenCalled())
  await act(async () => {
    await agentStatus.mock.results[0]?.value
  })
}

beforeEach(() => {
  useAgentsNavigation.getState().clear()
  // queueNonce 只增不减（navigation.ts 的设计），跨用例必须清零，否则「nonce 变化」这个
  // 判据在下一个用例开局就已经是「变了」——尤其命中「nonce 不变」那条否定断言时会假绿。
  useContactNavigation.setState({ queueNonce: 0, queueRequested: false })
  // 提示词编辑区已搬去 Agents 页配置抽屉，这个抽屉不再发那条裸 fetch；stub 一个兜底的
  // fetch 只是免得 happy-dom 在 teardown 时把任何在途请求 abort 成噪声。
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => ({ data: {} }) }))
  )
  list.mockResolvedValue({ items: [], total: 0 })
  // 默认给「后端还没上这两个键」的形态 —— 老后端下抽屉必须什么都不多渲染。
  agentStatus.mockResolvedValue({
    enabled: true,
    pending_count: 1,
    last_fire_day: '2026-08-19',
    last_scan_at: 1_755_600_000_000
  })
  agentHistory.mockResolvedValue({ items: [] })
  profileDailySummary.mockResolvedValue({
    date: '2026-08-19',
    attempted: 0,
    ok: 0,
    skipped: 0,
    failed: 0,
    last_attempted_at: null,
    fire_hour: 4
  })
  listSuggestions.mockImplementation(async ({ status }: { status: string }) =>
    status === 'pending'
      ? { items: [PENDING], next_cursor: null }
      : { items: [BLOCKED], next_cursor: null }
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('ContactAgentDrawer · 队列 tab', () => {
  test('pending 与 blocked 各发一条查询，两批都渲染', async () => {
    renderDrawer()
    await waitFor(() => expect(screen.getByText('被拦下的建议')).toBeTruthy())

    expect(listSuggestions).toHaveBeenCalledWith({ status: 'pending' })
    expect(listSuggestions).toHaveBeenCalledWith({ status: 'blocked' })
    expect(screen.getByText('合并同人')).toBeTruthy()
    expect(screen.getByText('原因 · 这个字段已锁定，自动整理不会覆盖你填的值')).toBeTruthy()
    // tab 上的计数 = **待审**条数（与胶囊徽标同口径），blocked 不混进这个数。
    expect(screen.getByText('待审建议 1')).toBeTruthy()
  })

  test('两批都空才显示空态', async () => {
    listSuggestions.mockResolvedValue({ items: [], next_cursor: null })
    renderDrawer()
    await waitFor(() => expect(screen.getByText('没有待审建议')).toBeTruthy())
  })

  test('merge 建议：打开预览不调采纳，也不关闭抽屉，只把 id 对和建议 id 交给合并预览', async () => {
    const onMergePair = vi.fn()
    const { onOpenChange } = renderDrawer({ onMergePair })
    await waitFor(() => expect(screen.getByText('打开合并预览')).toBeTruthy())

    fireEvent.click(screen.getByText('打开合并预览'))
    expect(onMergePair).toHaveBeenCalledWith([1, 2], 11)
    // 在预览里取消也不能消耗这条建议：合并完成之前不标采纳。
    expect(adoptSuggestion).not.toHaveBeenCalled()
    // 抽屉保持打开，避免每次合并后都需要重新点开 Agent 抽屉。
    expect(onOpenChange).not.toHaveBeenCalled()
    // 合并没有在这里落库，所以不该报「已采纳」那句成功文案。
    expect(toastSuccess).not.toHaveBeenCalled()
  })

  test('被拦下的建议：支持单条移除、可恢复项放回待审、以及全部移除', async () => {
    ignoreSuggestion.mockResolvedValue({ id: 12, status: 'ignored', decided_at: 1 })
    reopenSuggestion.mockResolvedValue({ id: 12, status: 'pending' })
    bulkResolveSuggestions.mockResolvedValue({
      action: 'clear_blocked',
      adopted: 0,
      ignored: 2,
      ignored_ids: [12, 19],
      blocked: [],
      skipped: [],
      remaining: 0,
      contact_ids: []
    })
    const mergedBlocked: ContactGovernanceSuggestion = {
      ...BLOCKED,
      id: 19,
      block_reason: 'E_CONTACT_MERGED: contact 3 was merged into 1'
    }
    listSuggestions.mockImplementation(async ({ status }: { status: string }) =>
      status === 'pending'
        ? { items: [], next_cursor: null }
        : { items: [BLOCKED, mergedBlocked], next_cursor: null }
    )
    renderDrawer()
    await waitFor(() => expect(screen.getByText('全部移除')).toBeTruthy())

    // 可恢复项（E_FIELD_LOCKED）同时有「放回待审」和「移除」；已合并项（E_CONTACT_MERGED）只有「移除」。
    expect(screen.getAllByText('放回待审')).toHaveLength(1)
    expect(screen.getAllByText('移除')).toHaveLength(2)

    fireEvent.click(screen.getByText('放回待审'))
    await waitFor(() => expect(reopenSuggestion).toHaveBeenCalledWith(12))

    fireEvent.click(screen.getAllByText('移除')[0]!)
    await waitFor(() => expect(ignoreSuggestion).toHaveBeenCalledWith(12))

    fireEvent.click(screen.getByText('全部移除'))
    await waitFor(() => expect(bulkResolveSuggestions).toHaveBeenCalledWith('clear_blocked'))
  })

  test('采纳被守卫拦下（错误信封）→ 重新拉两条队列 + 说清没写入任何字段', async () => {
    const error = Object.assign(new Error('identity field is locked: department'), {
      code: 'E_FIELD_LOCKED'
    })
    adoptSuggestion.mockRejectedValue(error)
    listSuggestions.mockImplementation(async ({ status }: { status: string }) =>
      status === 'pending'
        ? {
            items: [
              {
                ...PENDING,
                id: 13,
                type: 'identity',
                contact_ids: [3],
                payload: { field: 'department', value: 'Legal' }
              }
            ],
            next_cursor: null
          }
        : { items: [], next_cursor: null }
    )
    renderDrawer()
    await waitFor(() => expect(screen.getByText('采纳')).toBeTruthy())
    const before = listSuggestions.mock.calls.length

    fireEvent.click(screen.getByText('采纳'))
    await waitFor(() =>
      expect(useToastStore.getState().items.at(-1)).toMatchObject({
        title: '建议未采纳 · 已留在队列里，没有写入任何字段',
        detail: '这个字段已锁定，自动整理不会覆盖你填的值',
        action: { label: '复制详情' }
      })
    )
    // 失效两条队列 → blocked 那条会把它读回来（此处以「又拉了一轮」为判据）。
    await waitFor(() => expect(listSuggestions.mock.calls.length).toBeGreaterThan(before))
  })

  test('采纳没送到（断网）→ 说原因，给重试，重试用同一条再发', async () => {
    adoptSuggestion.mockRejectedValueOnce(
      Object.assign(new Error('Failed to fetch'), { code: 'E_NETWORK' })
    )
    adoptSuggestion.mockResolvedValueOnce({ id: 13, status: 'adopted', decided_at: 1 })
    listSuggestions.mockImplementation(async ({ status }: { status: string }) =>
      status === 'pending'
        ? {
            items: [{ ...PENDING, id: 13, type: 'identity', contact_ids: [3], payload: {} }],
            next_cursor: null
          }
        : { items: [], next_cursor: null }
    )
    renderDrawer()
    await waitFor(() => expect(screen.getByText('采纳')).toBeTruthy())
    fireEvent.click(screen.getByText('采纳'))
    await waitFor(() =>
      expect(useToastStore.getState().items.at(-1)).toMatchObject({
        detail: i18n.t('errors.network'),
        action: { label: '重试' }
      })
    )
    act(() => useToastStore.getState().items.at(-1)?.action?.onClick())
    await waitFor(() => expect(adoptSuggestion).toHaveBeenCalledTimes(2))
    expect(adoptSuggestion).toHaveBeenLastCalledWith(13)
  })

  test('队列读取失败：不说成「没有待审建议」，可以重试', async () => {
    listSuggestions.mockRejectedValue(new Error('HTTP 500'))
    renderDrawer()
    expect(await screen.findByText('待审建议没有全部加载出来')).toBeTruthy()
    expect(screen.queryByText(i18n.t('contacts.agent.empty.title'))).toBeNull()
    expect(document.body.textContent).not.toContain('HTTP 500')
    listSuggestions.mockResolvedValue({ items: [], next_cursor: null })
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(await screen.findByText(i18n.t('contacts.agent.empty.title'))).toBeTruthy()
  })

  test('忽略：卡片立刻离开队列，成功后可撤销，撤销调 reopen 放回队列', async () => {
    ignoreSuggestion.mockResolvedValue({ id: 11, status: 'ignored', decided_at: 1 })
    reopenSuggestion.mockResolvedValue({ id: 11, status: 'pending' })
    renderDrawer()
    await waitFor(() => expect(screen.getByText('合并同人')).toBeTruthy())
    // 服务端已经忽略：之后的重拉里不再有它。
    listSuggestions.mockResolvedValue({ items: [], next_cursor: null })

    fireEvent.click(screen.getByText('忽略'))
    await waitFor(() => expect(screen.queryByText('打开合并预览')).toBeNull())
    expect(ignoreSuggestion).toHaveBeenCalledWith(11)
    const toast = await waitFor(() => {
      const found = useToastStore
        .getState()
        .items.find((item) => item.title === '已忽略这条建议 · 下轮有新证据时可能再提')
      expect(found?.action?.kind).toBe('undo')
      return found!
    })
    act(() => useToastStore.getState().runAction(toast.id))
    await waitFor(() => expect(reopenSuggestion).toHaveBeenCalledWith(11))
  })

  test('处理一条建议时其余卡片照常可点，列表不整体变灰', async () => {
    let resolveIgnore: (value: unknown) => void = () => {}
    ignoreSuggestion.mockReturnValue(new Promise((resolve) => (resolveIgnore = resolve)))
    listSuggestions.mockImplementation(async ({ status }: { status: string }) =>
      status === 'pending'
        ? {
            items: [
              PENDING,
              {
                ...BLOCKED,
                id: 14,
                status: 'pending',
                block_reason: null,
                decided_at: null
              }
            ],
            next_cursor: null
          }
        : { items: [], next_cursor: null }
    )
    renderDrawer()
    await waitFor(() => expect(screen.getAllByText('忽略')).toHaveLength(2))

    fireEvent.click(screen.getAllByText('忽略')[0]!)
    await waitFor(() => expect(screen.getAllByText('忽略')).toHaveLength(1))
    const rest = screen.getByText('忽略').closest('button')!
    expect(rest.disabled).toBe(false)
    expect(screen.getByText('采纳').closest('button')!.disabled).toBe(false)
    await act(async () => resolveIgnore({ id: 11, status: 'ignored', decided_at: 1 }))
  })

  // WP7 dogfood：治理 job failed（实测 E_DISABLED）之后抽屉里零呈现 —— 用户只看得见
  // 「什么都没发生」，空队列被当成「没发现问题」。v2 起这句短警示与「运行」tab 的整行详版
  // 并存，两处读同一条 agent-status 查询。
  test('上一轮扫描 failed → 队列顶部亮出失败原因', async () => {
    agentStatus.mockResolvedValue({
      enabled: true,
      pending_count: 0,
      last_fire_day: '2026-08-19',
      last_scan_at: 1_755_600_000_000,
      last_scan_status: 'failed',
      last_scan_error: 'E_DISABLED'
    })
    renderDrawer()

    // 错误码先翻成人话（runErrorText → describeError），码本身不进正文。
    await waitFor(() =>
      expect(
        screen.getByText(i18n.t('contacts.agent.scanFailed', { error: i18n.t('errors.forbidden') }))
      ).toBeTruthy()
    )
    expect(screen.queryByText(/E_DISABLED/)).toBeNull()
    // 与「队列读取失败」是两回事，别混成一句。
    expect(screen.queryByText('待审建议没有全部加载出来')).toBeNull()
  })

  // 🔴 两个键是 optional：后端没上线时 undefined → 一行都不许多渲染（可选链兜底）。
  test('后端还没给这两个键 → 不亮失败行', async () => {
    renderDrawer()
    await settleAgentStatus()

    expect(screen.queryByText(/上次通讯录检查失败/)).toBeNull()
  })

  test('succeeded → 不亮失败行（成功不需要额外噪声）', async () => {
    agentStatus.mockResolvedValue({
      enabled: true,
      pending_count: 1,
      last_fire_day: '2026-08-19',
      last_scan_at: 1_755_600_000_000,
      last_scan_status: 'succeeded',
      last_scan_error: null
    })
    renderDrawer()
    await settleAgentStatus()

    expect(screen.queryByText(/上次通讯录检查失败/)).toBeNull()
  })
})

describe('ContactAgentDrawer · 队列 tab 整批处置', () => {
  const BULK_RESULT = {
    action: 'adopt' as const,
    adopted: 2,
    ignored: 0,
    ignored_ids: [],
    blocked: [],
    skipped: [{ id: 11, reason: 'merge_requires_manual_confirmation' }],
    remaining: 1,
    contact_ids: [1]
  }

  test('提示条 / tab 计数走服务端全量口径，加载不全时说清已显示几条', async () => {
    // 队列端点服务端分页（默认 50 条一页）：已加载 1 条、全量 7 条 —— 两个数字长期
    // 不一致正是「tab 数字与胶囊徽标各说各话」的病根，整批口按全量走。
    agentStatus.mockResolvedValue({
      enabled: true,
      pending_count: 7,
      last_fire_day: '2026-08-19',
      last_scan_at: 1_755_600_000_000
    })
    renderDrawer()

    await waitFor(() => expect(screen.getByText('7 条待审建议')).toBeTruthy())
    expect(screen.getByText('待审建议 7')).toBeTruthy()
    expect(screen.getByText('已显示 1 / 共 7 条 · 整批处置对全部待审生效')).toBeTruthy()
  })

  test('全量与已加载一致时不显示「已显示 X / 共 N 条」', async () => {
    renderDrawer() // 默认 mock: pending_count 1，已加载 1 条
    await waitFor(() => expect(screen.getByText('1 条待审建议')).toBeTruthy())

    expect(screen.queryByText(/已显示 /)).toBeNull()
  })

  test('二次确认：先点「全部采纳」不发请求，取消后回到两颗按钮', async () => {
    renderDrawer()
    await waitFor(() => expect(screen.getByText('全部采纳')).toBeTruthy())

    fireEvent.click(screen.getByText('全部采纳'))
    // 确认句说清会写到哪、合并建议不在其中。
    await waitFor(() =>
      expect(
        screen.getByText(
          '采纳会把这 1 条建议写进对应联系人的资料；其中的合并建议不处理，要逐条确认'
        )
      ).toBeTruthy()
    )
    expect(bulkResolveSuggestions).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('取消'))
    await waitFor(() => expect(screen.getByText('全部采纳')).toBeTruthy())
    expect(bulkResolveSuggestions).not.toHaveBeenCalled()
  })

  test('确认后才发整批采纳，成功即重新拉队列', async () => {
    bulkResolveSuggestions.mockResolvedValue({ ...BULK_RESULT, skipped: [], remaining: 0 })
    renderDrawer()
    await waitFor(() => expect(screen.getByText('全部采纳')).toBeTruthy())
    const before = listSuggestions.mock.calls.length

    fireEvent.click(screen.getByText('全部采纳'))
    fireEvent.click(await screen.findByText('采纳 1 条'))

    await waitFor(() => expect(bulkResolveSuggestions).toHaveBeenCalledWith('adopt'))
    // 零乐观更新：以服务端落定后重新拉队列为判据（invalidate 生效）。
    await waitFor(() => expect(listSuggestions.mock.calls.length).toBeGreaterThan(before))
    expect(toastSuccess).toHaveBeenCalledWith('已采纳 2 条建议', undefined)
  })

  test('merge 被跳过如实说，且不把同一批条目当成「还剩」再报一遍', async () => {
    bulkResolveSuggestions.mockResolvedValue(BULK_RESULT)
    renderDrawer()
    await waitFor(() => expect(screen.getByText('全部采纳')).toBeTruthy())

    fireEvent.click(screen.getByText('全部采纳'))
    fireEvent.click(await screen.findByText('采纳 1 条'))

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith('已采纳 2 条建议', '1 条合并建议需逐条人工确认')
    )
  })

  test('确认态含合并建议时可点击「含合并一并采纳」触发后端自动合并', async () => {
    bulkResolveSuggestions.mockResolvedValue({ ...BULK_RESULT, skipped: [], remaining: 0 })
    renderDrawer()
    await waitFor(() => expect(screen.getByText('全部采纳')).toBeTruthy())

    fireEvent.click(screen.getByText('全部采纳'))
    fireEvent.click(await screen.findByText('含合并一并采纳'))

    await waitFor(() =>
      expect(bulkResolveSuggestions).toHaveBeenCalledWith('adopt', { includeMerge: true })
    )
  })

  test('整批忽略：不再二次确认，卡片先拿掉，提示里能撤销，撤销按 ignored_ids 放回', async () => {
    bulkResolveSuggestions.mockResolvedValue({
      action: 'ignore' as const,
      adopted: 0,
      ignored: 3,
      ignored_ids: [11, 21, 22],
      blocked: [],
      skipped: [],
      remaining: 0,
      contact_ids: []
    })
    bulkReopenSuggestions.mockResolvedValue({ reopened: [11, 21, 22], failed: [] })
    renderDrawer()
    await waitFor(() => expect(screen.getByText('全部忽略')).toBeTruthy())
    await waitFor(() => expect(screen.getByText('往后请发到新地址', { exact: false })).toBeTruthy())

    fireEvent.click(screen.getByText('全部忽略'))
    expect(screen.queryByText(/确认忽略/)).toBeNull()
    expect(screen.queryByText('往后请发到新地址', { exact: false })).toBeNull()
    await waitFor(() => expect(bulkResolveSuggestions).toHaveBeenCalledWith('ignore'))

    const toast = useToastStore.getState().items.find((item) => item.title === '已忽略 1 条建议')
    expect(toast?.action).toBeTruthy()
    act(() => toast?.action?.onClick())
    await waitFor(() => expect(bulkReopenSuggestions).toHaveBeenCalledWith([11, 21, 22]))
  })

  test('整批忽略失败：卡片放回并说明', async () => {
    bulkResolveSuggestions.mockRejectedValue(new TypeError('Failed to fetch'))
    renderDrawer()
    await waitFor(() => expect(screen.getByText('往后请发到新地址', { exact: false })).toBeTruthy())

    fireEvent.click(screen.getByText('全部忽略'))
    await waitFor(() =>
      expect(useToastStore.getState().items.some((item) => item.title === '保存失败')).toBe(true)
    )
    expect(screen.getByText('往后请发到新地址', { exact: false })).toBeTruthy()
    expect(bulkReopenSuggestions).not.toHaveBeenCalled()
  })

  test('队列空 → 不渲染整批提示条（没有可处置的东西）', async () => {
    listSuggestions.mockResolvedValue({ items: [], next_cursor: null })
    renderDrawer()
    await waitFor(() => expect(screen.getByText('没有待审建议')).toBeTruthy())

    expect(screen.queryByText('全部采纳')).toBeNull()
  })
})

describe('ContactAgentDrawer · 运行 tab', () => {
  test('主按钮从脚部上移进运行 tab —— 队列 tab 上看不到它', async () => {
    renderDrawer()
    await waitFor(() => expect(screen.getByText('待审建议 1')).toBeTruthy())
    expect(screen.queryByText('现在检查一次通讯录')).toBeNull()

    await openRunsTab()
    expect(screen.getByText('现在检查一次通讯录')).toBeTruthy()
  })

  test('「现在跑一次」：coalesced 时说复用那一轮，不谎报排了新队', async () => {
    runAgentScan.mockResolvedValue({
      job_id: 5,
      status: 'running',
      created: false,
      coalesced: true
    })
    renderDrawer()
    await openRunsTab()

    fireEvent.click(screen.getByText('现在检查一次通讯录'))
    await waitFor(() =>
      expect(toastInfo).toHaveBeenCalledWith('已有一轮通讯录检查在进行 · 等它查完，不会重复安排')
    )
    expect(toastSuccess).not.toHaveBeenCalled()
  })

  test('上一轮还在跑 → 主按钮禁用（再点只会被后端合流成「什么都没发生」）', async () => {
    agentStatus.mockResolvedValue({
      enabled: true,
      pending_count: 0,
      last_fire_day: '2026-08-19',
      last_scan_at: 1_755_600_000_000,
      last_scan_status: 'running',
      last_scan_error: null
    })
    renderDrawer()
    await openRunsTab()
    await waitFor(() => expect(screen.getByText('检查中…')).toBeTruthy())

    const button = screen.getByText('检查中…').closest('button')
    expect(button?.disabled).toBe(true)
    // 「上次扫描」行同时把进行中态说出来（与按钮同源，不各说各话）。
    expect(screen.getByText('正在读增量邮件与通讯录…')).toBeTruthy()
  })

  test('E_DISABLED 不只印一个码，还说下一步去哪儿开', async () => {
    agentStatus.mockResolvedValue({
      enabled: true,
      pending_count: 0,
      last_fire_day: '2026-08-19',
      last_scan_at: 1_755_600_000_000,
      last_scan_status: 'failed',
      last_scan_error: 'E_DISABLED'
    })
    renderDrawer()
    await openRunsTab()

    await waitFor(() =>
      expect(screen.getByText('通讯录治理 Agent 已停用 · 到「团队」页启用后再运行')).toBeTruthy()
    )
  })

  // 错误码不再进正文，说明行就不能再让人「见上」去找它。
  test('上一轮失败、码没收录 → 说「运行出错」，原始码只进「复制详情」；说明行不再提错误码', async () => {
    agentStatus.mockResolvedValue({
      enabled: true,
      pending_count: 0,
      last_fire_day: '2026-08-19',
      last_scan_at: 1_755_600_000_000,
      last_scan_status: 'failed',
      last_scan_error: 'E_LLM_TIMEOUT'
    })
    renderDrawer()
    await openRunsTab()

    const reason = await waitFor(() => screen.getByText(i18n.t('runErrors.E_RUN_ERROR')))
    expect(reason.getAttribute('title')).toBeNull()
    expect(screen.queryByText('E_LLM_TIMEOUT')).toBeNull()
    const writeText = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    fireEvent.click(screen.getByRole('button', { name: '复制详情' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('E_LLM_TIMEOUT'))
    vi.unstubAllGlobals()
    expect(screen.getByText(i18n.t('contacts.agent.runs.detailFailed')).textContent).not.toContain(
      '错误码'
    )
  })

  test('有 last_scan_error_detail 时复制详情包含完整诊断原因而非仅错误码', async () => {
    agentStatus.mockResolvedValue({
      enabled: true,
      pending_count: 0,
      last_fire_day: '2026-08-19',
      last_scan_at: 1_755_600_000_000,
      last_scan_status: 'failed',
      last_scan_error: 'E_INTERNAL',
      last_scan_error_detail: 'response validation failed: agentTitle required'
    })
    renderDrawer()
    await openRunsTab()

    await waitFor(() => expect(screen.getByRole('button', { name: '复制详情' })).toBeTruthy())
    const writeText = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    fireEvent.click(screen.getByRole('button', { name: '复制详情' }))
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        'E_INTERNAL: response validation failed: agentTitle required'
      )
    )
    vi.unstubAllGlobals()
  })

  test('历史列表：最近 10 轮，成功报产出条数，失败报原因', async () => {
    // 时刻是 epoch **毫秒**（后端出口已把 async_jobs 的秒统一转换）。「一小时前」动态值
    // → 时间列必是「今天 HH:mm」；单位再错一档会落到 1970 或公元五万年，`^今天 ` 断言会红。
    // 🔴 夹到今天 00:00：本地 00:00-01:00 之间跑测试时天真的 -1h 会落到昨天，断言必红。
    const startOfTodayMs = new Date().setHours(0, 0, 0, 0)
    const oneHourAgoMs = Math.max(startOfTodayMs, Date.now() - 3600_000)
    agentHistory.mockResolvedValue({
      items: [
        {
          job_id: 9,
          status: 'succeeded',
          created_at: oneHourAgoMs,
          started_at: oneHourAgoMs + 1_000,
          finished_at: oneHourAgoMs + 30_000,
          last_error: null,
          suggestions_created: 3,
          trigger_kind: 'manual'
        },
        {
          job_id: 8,
          status: 'failed',
          created_at: oneHourAgoMs - 86_400_000,
          started_at: null,
          finished_at: null,
          last_error: 'E_LLM_TIMEOUT',
          suggestions_created: null,
          trigger_kind: 'schedule'
        }
      ]
    })
    renderDrawer()
    await openRunsTab()

    await waitFor(() => expect(screen.getByText('通讯录检查记录')).toBeTruthy())
    expect(agentHistory).toHaveBeenCalledWith({ limit: 10 })
    expect(screen.getByText('产出 3 条建议')).toBeTruthy()
    // trigger_kind：manual 标一枚、schedule 是常态不标 —— 恰好一枚。
    expect(screen.getAllByText('手动')).toHaveLength(1)
    // 原始码不挂 title、不进正文，只在这一行的「复制详情」里。
    expect(screen.getByText(i18n.t('runErrors.E_RUN_ERROR')).getAttribute('title')).toBeNull()
    expect(screen.queryByText('E_LLM_TIMEOUT')).toBeNull()
    expect(screen.getAllByRole('button', { name: '复制详情' })).toHaveLength(1)
    expect(screen.getByText(/^今天 /)).toBeTruthy()
    expect(screen.getByText(/^昨天 /)).toBeTruthy()
  })

  test('历史端点还没上线（404）→ 一行加载失败，不炸页面', async () => {
    agentHistory.mockRejectedValue(new Error('HTTP 404'))
    renderDrawer()
    await openRunsTab()

    await waitFor(() =>
      expect(screen.getByText('检查记录读取失败 · 上面的「上次检查」仍然是准的')).toBeTruthy()
    )
    // 页面其余部分照常在。
    expect(screen.getByText('现在检查一次通讯录')).toBeTruthy()
  })

  test('画像批处理是只读镜子：三档计数出，但**不给开关**', async () => {
    profileDailySummary.mockResolvedValue({
      date: '2026-08-19',
      attempted: 18,
      ok: 12,
      skipped: 5,
      failed: 1,
      last_attempted_at: 1_755_600_000_000,
      fire_hour: 4
    })
    renderDrawer()
    await openRunsTab()

    await waitFor(() => expect(screen.getByText('画像生成')).toBeTruthy())
    expect(screen.getByText('18')).toBeTruthy()
    expect(screen.getByText('成功 12')).toBeTruthy()
    expect(screen.getByText('证据不足 5')).toBeTruthy()
    expect(screen.getByText('失败 1')).toBeTruthy()
    // 🔴 开关只在 Agents 页「联系人画像」卡上 —— 这里多一个就分裂出「哪个是权威」。
    expect(screen.queryByRole('switch')).toBeNull()
  })

  test('画像汇总端点还没上线 → 一行加载失败，不炸页面', async () => {
    profileDailySummary.mockRejectedValue(new Error('HTTP 404'))
    renderDrawer()
    await openRunsTab()

    await waitFor(() => expect(screen.getByText('画像生成汇总读取失败')).toBeTruthy())
    expect(screen.getByText('通讯录检查记录')).toBeTruthy()
  })
})

describe('ContactAgentDrawer · 脚部跳转', () => {
  test('「去配置」：点名治理行 id 进 store + 关抽屉 + 跳 /agents', async () => {
    const { onOpenChange } = renderDrawer()
    await waitFor(() => expect(screen.getByText('去配置')).toBeTruthy())

    fireEvent.click(screen.getByText('去配置'))

    expect(useAgentsNavigation.getState().targetAgentId).toBe('contact_governance_agent')
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(navigate).toHaveBeenCalledWith({ to: '/agents' })
  })
})

// M3 批 C4：通知中心 `contact_queue` 深链要把 tab 切回「待审建议」——抽屉恒挂载，
// 靠不了 `open` prop 的边沿，改订阅 store 里的自增 nonce（navigation.ts）。
describe('ContactAgentDrawer · 通知深链切 tab', () => {
  test('抽屉已经开着时深链再来一条（nonce 变化）→ tab 切回待审建议', async () => {
    renderDrawer()
    await waitFor(() => expect(screen.getByText('待审建议 1')).toBeTruthy())

    await openRunsTab()
    expect(screen.getByText('现在检查一次通讯录')).toBeTruthy()

    act(() => {
      useContactNavigation.getState().openQueue()
    })

    // 🔴 「待审建议 1」是 tab 按钮本身的标签，两个 tab 都常驻可见，不能拿它判活跃 tab；
    // 用 tab **body** 里只在队列 tab 才画的内容（PENDING 那条建议的类型名）。
    await waitFor(() => expect(screen.getByText('合并同人')).toBeTruthy())
    expect(screen.queryByText('现在检查一次通讯录')).toBeNull()
  })

  test('手动切 tab 后 close/reopen（nonce 不变）→ tab 保留上次值', async () => {
    const { rerender } = renderDrawer()
    await waitFor(() => expect(screen.getByText('待审建议 1')).toBeTruthy())

    await openRunsTab()
    expect(screen.getByText('现在检查一次通讯录')).toBeTruthy()

    rerender(false)
    rerender(true)

    expect(screen.getByText('现在检查一次通讯录')).toBeTruthy()
    expect(screen.queryByText('合并同人')).toBeNull()
  })
})

describe('ContactAgentDrawer · 常驻时相对时间跟着走', () => {
  test('抽屉开着过了几分钟，「上次扫描」的相对时间随之更新', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      agentStatus.mockResolvedValue({
        enabled: true,
        pending_count: 1,
        last_fire_day: '2026-08-19',
        last_scan_at: Date.now(),
        last_scan_status: 'succeeded',
        last_scan_error: null
      })
      renderDrawer()
      await settleAgentStatus()
      await openRunsTab()
      await waitFor(() => expect(screen.getByText('此刻')).toBeTruthy())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5 * 60_000)
      })
      expect(screen.getByText('5分钟前')).toBeTruthy()
      expect(screen.queryByText('此刻')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})
