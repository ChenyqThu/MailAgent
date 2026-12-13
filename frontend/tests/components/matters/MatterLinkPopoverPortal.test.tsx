// @vitest-environment happy-dom
//
// 0812 dogfood P0 —— 邮件工具栏「事项」按钮点了没反应。
//
// 根因不在按钮：工具栏 header 为了窄宽下不横向溢出挂了 `overflow-x-auto`，按 CSS Overflow 3
// 「一轴 auto 则另一轴的 visible 计算成 auto」，那条 44px 高的 header 同时成了纵向裁剪容器，
// `absolute top-9` 的弹层只剩几像素露在框内。修法是让弹层 portal 出去 —— 本用例就钉这一条：
// 面板必须挂在 document.body 下、而**不是**在裁剪容器的子树里。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { useRef, useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import i18n from '@shared/i18n'
import type { Matter, MattersApi } from '@shared/api/types/matter'

const { mattersApi, navigate } = vi.hoisted(() => ({
  mattersApi: {
    lookupResourceLinks: vi.fn(async () => ({ results: {} })),
    list: vi.fn<MattersApi['list']>(async () => ({ items: [], next_cursor: null })),
    get: vi.fn(),
    create: vi.fn(),
    linkResource: vi.fn(),
    unlinkResource: vi.fn(),
    patchResource: vi.fn()
  },
  navigate: vi.fn()
}))

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }))
vi.mock('@shared/components/matters/hooks', () => ({
  useMattersApi: () => mattersApi,
  // G-33 —— `useMatterUndoToast` 经这条通道执行撤销；本用例不点撤销，给个哑实现即可。
  useMatterChatApi: () => ({ contextSnapshot: vi.fn(), applyUndo: vi.fn() })
}))
vi.mock('@shared/state/toast', () => ({
  useToastStore: { getState: () => ({ push: vi.fn(), dismiss: vi.fn() }) },
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastInfo: vi.fn()
}))

const { MatterLinkPopover } = await import('@shared/components/matters/MatterLinkPopover')

await i18n.changeLanguage('zh-CN')

/** 复刻工具栏的形状：一个 `overflow-x-auto` 的裁剪 header + 里面的锚点容器。 */
function ClippedHost(): React.ReactElement {
  const anchorRef = useRef<HTMLDivElement>(null)
  return (
    <header data-testid="clipping-header" className="h-11 overflow-x-auto">
      <div ref={anchorRef} data-testid="anchor" className="relative">
        <button type="button">事项</button>
        <MatterLinkPopover
          open
          anchorRef={anchorRef}
          source={{
            internalId: 42,
            threadId: null,
            subject: 'Vendor launch',
            sender: 'a@b.test',
            receivedAt: null,
            threadCount: 1
          }}
          onClose={vi.fn()}
        />
      </div>
    </header>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mattersApi.lookupResourceLinks.mockResolvedValue({ results: {} })
  mattersApi.list.mockResolvedValue({ items: [], next_cursor: null })
})

afterEach(cleanup)

describe('MatterLinkPopover — portal escapes the clipping toolbar', () => {
  test('面板挂在 body 下，不在 overflow 裁剪容器的子树里', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
    })
    render(
      <QueryClientProvider client={client}>
        <ClippedHost />
      </QueryClientProvider>
    )

    const panel = await screen.findByRole('dialog', { name: '事项' })
    const header = screen.getByTestId('clipping-header')
    expect(header.contains(panel)).toBe(false)
    expect(document.body.contains(panel)).toBe(true)
    // fixed 定位 + 锚点算出来的 top/left（happy-dom 里 rect 全 0 → 落在视口左上的兜底位）。
    expect(panel.className).toContain('fixed')
    expect(panel.style.top).not.toBe('')
    expect(panel.style.left).not.toBe('')
  })
})

/** 可开关的宿主：用来验 Esc 关闭 + 关闭后焦点归位（codex #8）。 */
function ToggleHost(): React.ReactElement {
  const anchorRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  return (
    <div ref={anchorRef} className="relative">
      <button type="button" data-testid="trigger" onClick={() => setOpen(true)}>
        事项
      </button>
      <MatterLinkPopover
        open={open}
        anchorRef={anchorRef}
        source={{
          internalId: 42,
          threadId: null,
          subject: 'Vendor launch',
          sender: 'a@b.test',
          receivedAt: null,
          threadCount: 1
        }}
        onClose={() => setOpen(false)}
      />
    </div>
  )
}

describe('MatterLinkPopover — 键盘可退出 + 焦点归位（codex #8）', () => {
  test('Esc 关闭面板，并把焦点还给触发按钮', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
    })
    render(
      <QueryClientProvider client={client}>
        <ToggleHost />
      </QueryClientProvider>
    )
    const trigger = screen.getByTestId('trigger')
    trigger.focus()
    fireEvent.click(trigger)
    await screen.findByRole('dialog', { name: '事项' })

    // 它是 role="dialog"，此前却只能点遮罩/关闭钮退出 —— 键盘用户按 Esc 毫无反应。
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '事项' })).toBeNull())
    // portal 到 body 之后，不显式归位焦点就会落到 body 上（键盘位置当场丢失）。
    expect(document.activeElement).toBe(trigger)
  })
})

test('打开后焦点进到搜索框，Tab 在面板里转圈不跑出去', async () => {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ToggleHost />
    </QueryClientProvider>
  )
  const trigger = screen.getByTestId('trigger')
  trigger.focus()
  fireEvent.click(trigger)
  const panel = await screen.findByRole('dialog', { name: '事项' })
  const search = screen.getByPlaceholderText(i18n.t('matters.capture.search'))
  await waitFor(() => expect(document.activeElement).toBe(search))

  const focusables = [...panel.querySelectorAll<HTMLElement>('button, input')]
  focusables[focusables.length - 1]!.focus()
  fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
  expect(panel.contains(document.activeElement)).toBe(true)
})

test('上层弹窗已经处理过的 Esc 不再关掉面板', async () => {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ToggleHost />
    </QueryClientProvider>
  )
  const trigger = screen.getByTestId('trigger')
  fireEvent.click(trigger)
  await screen.findByRole('dialog', { name: '事项' })
  trigger.addEventListener('keydown', (event) => event.preventDefault(), { once: true })
  fireEvent.keyDown(trigger, { key: 'Escape' })
  expect(screen.queryByRole('dialog', { name: '事项' })).toBeTruthy()
})

/** G-25 (Q2=c)：工具栏捕获形态 —— AI 调研创建 / 快速新建 / 跟进 Agent 次级入口。 */
function CaptureHost({
  onAiResearch,
  onCreateFollowupAgent
}: {
  onAiResearch?: () => void
  onCreateFollowupAgent?: () => void
}): React.ReactElement {
  const anchorRef = useRef<HTMLDivElement>(null)
  return (
    <div ref={anchorRef} className="relative">
      <MatterLinkPopover
        open
        anchorRef={anchorRef}
        source={{
          internalId: 42,
          threadId: 'thread-1',
          subject: 'Vendor launch',
          sender: 'a@b.test',
          receivedAt: null,
          threadCount: 3
        }}
        onAiResearch={onAiResearch}
        onCreateFollowupAgent={onCreateFollowupAgent}
        onClose={vi.fn()}
      />
    </div>
  )
}

describe('MatterLinkPopover — 捕获浮层的三个新行（G-25）', () => {
  test('传了 onAiResearch → 「AI 调研创建」行在最上、创建行改标「快速新建」，点击各自触发', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
    })
    const onAiResearch = vi.fn()
    const onCreateFollowupAgent = vi.fn()
    render(
      <QueryClientProvider client={client}>
        <CaptureHost onAiResearch={onAiResearch} onCreateFollowupAgent={onCreateFollowupAgent} />
      </QueryClientProvider>
    )
    await screen.findByRole('dialog', { name: '事项' })

    fireEvent.click(screen.getByRole('button', { name: 'AI 调研创建' }))
    expect(onAiResearch).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: '快速新建' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '创建新事项' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '为此线程建立跟进 Agent' }))
    expect(onCreateFollowupAgent).toHaveBeenCalledTimes(1)
    // 新建在团队页里做，不再开旧抽屉。
    expect(navigate).toHaveBeenCalledWith({ to: '/agents' })
  })

  test('不传两个新入口（⌘K 消费方）→ 形态与既有版本一致', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
    })
    render(
      <QueryClientProvider client={client}>
        <CaptureHost />
      </QueryClientProvider>
    )
    await screen.findByRole('dialog', { name: '事项' })
    expect(screen.getByRole('button', { name: '创建新事项' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'AI 调研创建' })).toBeNull()
    expect(screen.queryByRole('button', { name: '为此线程建立跟进 Agent' })).toBeNull()
  })
})

// ── 2a review MEDIUM —— 手动关联必须落成「已确认」 ────────────────────────────
//
// `ResourceRow` 以 `link.confirmed_at === null` 当「Agent 建议」态（带确认 / 忽略两颗钮），
// 而 REST 的 `confirmed` 默认 False —— 不显式带上，用户自己从工具栏挂上去的邮件会出现在事项
// 里等着被「确认」。捕获浮层的两个手动关联出口各钉一条。

/** 只有候选列的宿主：点候选行 = 「加入已有事项」那条路。 */
function CandidateHost(): React.ReactElement {
  const anchorRef = useRef<HTMLDivElement>(null)
  return (
    <div ref={anchorRef} className="relative">
      <MatterLinkPopover
        open
        anchorRef={anchorRef}
        source={{
          internalId: 42,
          threadId: 'thread-9',
          subject: 'Vendor launch',
          sender: 'a@b.test',
          receivedAt: null,
          threadCount: 3
        }}
        onClose={vi.fn()}
      />
    </div>
  )
}

describe('MatterLinkPopover — 手动关联带 confirmed', () => {
  test('点候选事项 → linkResource 带 confirmed: true', async () => {
    const candidateMatter: Matter = {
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
      version: 2,
      archived_at: null,
      archived_by_kind: null,
      archived_by_id: null,
      deleted_at: null,
      deleted_by_kind: null,
      deleted_by_id: null,
      purge_after: null,
      created_at: 1,
      updated_at: 1
    }
    mattersApi.list.mockResolvedValue({
      items: [candidateMatter],
      next_cursor: null
    })
    mattersApi.linkResource.mockResolvedValue({ matter: { version: 3 } })
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
    })
    render(
      <QueryClientProvider client={client}>
        <CandidateHost />
      </QueryClientProvider>
    )
    fireEvent.click(await screen.findByRole('button', { name: /Vendor launch/ }))
    await waitFor(() => expect(mattersApi.linkResource).toHaveBeenCalledTimes(1))
    const [, payload] = mattersApi.linkResource.mock.calls[0]
    expect(payload.confirmed).toBe(true)
    expect(payload.source_resource.link_scope).toBe('thread')
  })
})

describe('MatterLinkPopover — 候选列表的加载与失败', () => {
  const renderCandidates = (): void => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
    })
    render(
      <QueryClientProvider client={client}>
        <CandidateHost />
      </QueryClientProvider>
    )
  }

  test('还没返回时显示加载中，不说「没有候选」', async () => {
    mattersApi.list.mockImplementation(() => new Promise(() => {}))
    renderCandidates()
    await screen.findByRole('dialog', { name: '事项' })
    expect(screen.getByText(i18n.t('common.loading'))).toBeTruthy()
    expect(screen.queryByText(i18n.t('matters.capture.noCandidates'))).toBeNull()
  })

  test('读取失败：说没加载出来，可以重试；重试成功后才说「没有候选」', async () => {
    mattersApi.list.mockRejectedValue(Object.assign(new Error('down'), { code: 'E_INTERNAL' }))
    renderCandidates()
    expect(await screen.findByText(i18n.t('matters.capture.candidatesFailed'))).toBeTruthy()
    expect(screen.queryByText(i18n.t('matters.capture.noCandidates'))).toBeNull()

    mattersApi.list.mockResolvedValue({ items: [], next_cursor: null })
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.reload') }))
    expect(await screen.findByText(i18n.t('matters.capture.noCandidates'))).toBeTruthy()
  })
})
