// @vitest-environment happy-dom
//
// demo-fidelity Phase 7 → S3 W2 — MailAgent agent-view component render smoke.
//
// Mounts the agent-view thread (AgentThread + AgentMessage + AgentComposer) on the
// AI SDK runtime seeded with initialMessages (the same mount AgentConversation uses
// for reload + the D6 read-only path) — the legacy ExternalStore runtime is deleted.
// Asserts the demo layout renders: assistant prose + user message, the empty-state
// welcome + centered composer + quick-action chips, the shared ModelPicker (chip variant) /
// attachment toolbar (with controls), and readOnly composer suppression. The shared
// MarkdownText is mocked to a plain div (its internals are covered by its own tests).

import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { ChatMessage, ChatSessionListItem } from '@shared/api/types'
import i18n from '@shared/i18n'

vi.mock('@shared/components/email/TranslatedBody', () => ({
  TranslatedBody: ({ text }: { text: string }) => <div data-testid="md">{text}</div>
}))

import { AiSdkRuntimeProvider } from '@shared/assistant/runtime/AiSdkRuntimeProvider'
import { chatMessageToUIMessage } from '@shared/assistant/uiMessage'
import { ChatComposerControlsProvider } from '@shared/assistant/components/composerControls'
import { type ChatComposerControls } from '@shared/assistant/components/composerControlsContext'
import { AgentThread } from '@shared/components/agents/AgentThread'
import { AgentQuickActions } from '@shared/components/agents/AgentQuickActions'
import { AgentThreadList } from '@shared/components/agents/AgentThreadList'
import { useCommandContext } from '@shared/state/command-context'

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
  // assistant-ui Viewport relies on observers happy-dom lacks; stub them.
  if (!('ResizeObserver' in globalThis)) {
    ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  }
  if (!('IntersectionObserver' in globalThis)) {
    ;(globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
      takeRecords(): [] {
        return []
      }
    }
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = (): void => {}
  }
})

afterEach(() => {
  cleanup()
})

function fakeMessage(over: Partial<ChatMessage>): ChatMessage {
  return {
    id: 1,
    session_id: 10,
    role: 'assistant',
    content: '',
    tokens_input: null,
    tokens_output: null,
    cost_usd: null,
    model: null,
    status: 'complete',
    error_message: null,
    metadata: null,
    thinking: null,
    ui_message_json: null,
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    ...over
  }
}

/** Mount an AgentThread on the AI SDK runtime seeded with the given rows (the
 *  reload / D6 read-only mount shape). The transport never fires in these tests
 *  (no send), so a dummy loopback base is fine. */
function mountThread(
  messages: ChatMessage[],
  thread: React.ReactElement
): ReturnType<typeof render> {
  return render(
    <AiSdkRuntimeProvider
      gatewayBaseUrl=""
      sessionId={null}
      initialMessages={messages.map(chatMessageToUIMessage)}
    >
      {thread}
    </AiSdkRuntimeProvider>
  )
}

function stubControls(over: Partial<ChatComposerControls> = {}): ChatComposerControls {
  return {
    model: 'claude-sonnet-4-6',
    // W8 (08-04) — availableModels 升成富对象数组；这里给「零元数据」形态（provider 表不可达时
    // useComposerModels 就是这么退化的），确保 picker 在最贫瘠的输入下也照常渲染。
    availableModels: ['claude-sonnet-4-6', 'gpt-4o', 'gemini-2.0-flash'].map((ref) => ({
      ref,
      providerId: 'default',
      providerLabel: null,
      protocol: null,
      modelId: ref,
      displayName: ref,
      capabilities: null,
      maxOutput: null,
      contextWindow: null,
      catalogMeta: null
    })),
    onModelChange: vi.fn(),
    modelPickerDisabled: false,
    mentions: [],
    onAddMention: vi.fn(),
    onRemoveMention: vi.fn(),
    agentMentions: [],
    onAddAgentMention: vi.fn(),
    onRemoveAgentMention: vi.fn(),
    attachments: [],
    onAddAttachment: vi.fn(),
    onRemoveAttachment: vi.fn(),
    ...over
  }
}

describe('Agent view — demo-fidelity thread', () => {
  test('user + assistant messages render in the agent layout', async () => {
    mountThread(
      [
        fakeMessage({ id: 1, role: 'user', content: '帮我安排今天的邮件' }),
        fakeMessage({ id: 2, role: 'assistant', content: '好的，这是今天的待办。' })
      ],
      <AgentThread quickActions={<AgentQuickActions />} />
    )
    await waitFor(() => expect(screen.getByText('帮我安排今天的邮件')).toBeTruthy())
    expect(screen.getByText('好的，这是今天的待办。')).toBeTruthy()
  })

  test('empty thread shows the welcome + composer + quick-action chips', async () => {
    mountThread([], <AgentThread quickActions={<AgentQuickActions />} />)
    await waitFor(() => expect(screen.getByText(i18n.t('agentView.welcome'))).toBeTruthy())
    // composer present (LexicalComposerInput renders a contenteditable, not an aria-labelled input,
    // so assert the send button — our toolbar chrome — as the "composer rendered" signal).
    expect(screen.getByLabelText(i18n.t('chat.composer.send'))).toBeTruthy()
    // a quick-action category label sits below the centered composer
    expect(screen.getByText(i18n.t('agentView.quickActions.summarize.label'))).toBeTruthy()
  })

  test('事项对话的快捷提问围绕事项，点了只填进输入框不发出', async () => {
    mountThread([], <AgentThread quickActions={<AgentQuickActions variant="matter" />} />)
    const chip = await screen.findByText(i18n.t('agentView.matterQuickActions.progress.label'))
    expect(screen.queryByText(i18n.t('agentView.quickActions.summarize.label'))).toBeNull()
    fireEvent.click(chip)
    await waitFor(() =>
      expect(document.querySelector('[contenteditable="true"]')?.textContent).toBe(
        i18n.t('agentView.matterQuickActions.progress.prompt')
      )
    )
    // 没发出：线程里没有出现用户消息，欢迎语还在。
    expect(screen.getByText(i18n.t('agentView.welcome'))).toBeTruthy()
  })

  // 09-01 dogfood：头像嵌进句中——「和 [头像] 名字 开始新对话」，整句一个横排 h1。
  // 事项对话的 override（无 icon）不受影响，走原竖排 —— 见下一条用例。
  test('welcome override with icon (团队对话) — 头像嵌在句中（和 [头像] 名字…）', async () => {
    mountThread(
      [],
      <AgentThread
        welcomeOverride={{
          titlePre: '和',
          title: '跟进员 开始新对话',
          hint: '每天 9:00 自动运行',
          icon: <span data-testid="welcome-icon">🤖</span>
        }}
      />
    )
    const title = await screen.findByText('跟进员 开始新对话')
    const icon = screen.getByTestId('welcome-icon')
    const row = icon.closest('[data-welcome-agent-row]')
    // 🔴 窄面板换行闸：句首片段与头像都是 shrink-0（en-US 句首约 230px），h1 缺 flex-wrap
    // 名字段会被 Viewport 的 overflow-x-hidden 硬裁。happy-dom 量不出布局，锁 class。
    expect(row?.classList.contains('flex-wrap')).toBe(true)
    // 句首片段、头像、剩余句子同处一个横排容器，且头像在句首片段之后、名字之前。
    expect(row).toBe(title.parentElement)
    const pre = screen.getByText('和')
    expect(pre.parentElement).toBe(row)
    const order = Array.from(row?.children ?? [])
    expect(order.indexOf(pre)).toBeLessThan(order.indexOf(icon.parentElement as Element))
    expect(order.indexOf(icon.parentElement as Element)).toBeLessThan(order.indexOf(title))
    expect(screen.getByText('每天 9:00 自动运行')).toBeTruthy()
  })

  // 事项对话只带 title/hint、无 icon —— 必须仍是原竖排（h1 独占一行），横排改动不能
  // 悄悄波及它（AgentWelcome 的两个分支只按 icon 有无区分）。
  test('welcome override without icon（事项对话）— 仍是竖排，无横排容器', async () => {
    mountThread(
      [],
      <AgentThread welcomeOverride={{ title: '跟进「Q3 续约」', hint: '继续这件事的对话' }} />
    )
    await screen.findByText('跟进「Q3 续约」')
    expect(screen.getByText('继续这件事的对话')).toBeTruthy()
    expect(document.querySelector('[data-welcome-agent-row]')).toBeNull()
    expect(document.querySelector('[data-welcome-agent-icon]')).toBeNull()
  })

  test('readOnly suppresses the composer (D6 read-only mount)', async () => {
    mountThread(
      [fakeMessage({ id: 2, role: 'assistant', content: '历史回答' })],
      <AgentThread quickActions={<AgentQuickActions />} readOnly />
    )
    await waitFor(() => expect(screen.getByText('历史回答')).toBeTruthy())
    // readOnly drops the composer entirely → no send button.
    expect(screen.queryByLabelText(i18n.t('chat.composer.send'))).toBeNull()
  })

  test('composer toolbar (with controls) shows the model picker + "+" menu', async () => {
    // With controls, AgentComposer mounts AgentMentionButton → MentionPopover, which runs a useQuery
    // unconditionally → a QueryClientProvider is required (the search itself stays disabled while empty).
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <ChatComposerControlsProvider value={stubControls()}>
          <AiSdkRuntimeProvider gatewayBaseUrl="" sessionId={null}>
            <AgentThread quickActions={<AgentQuickActions />} />
          </AiSdkRuntimeProvider>
        </ChatComposerControlsProvider>
      </QueryClientProvider>
    )
    // model picker trigger shows the active model id (vendor icon is aria-hidden); @ is now in-field
    // (lexical trigger popover), so there is no separate @ button — only the "+" menu (08-04 WP6:
    // attachment + connectors live behind it) + model picker remain.
    await waitFor(() => expect(screen.getByText('claude-sonnet-4-6')).toBeTruthy())
    expect(screen.getByLabelText(i18n.t('chat.composer.plus'))).toBeTruthy()
  })

  test('⌘K 里登记对话命令：新建对话、切换模型、切换授权模式；没有回复时不出现「重新生成」', async () => {
    const onNewChat = vi.fn()
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <ChatComposerControlsProvider value={stubControls({ onNewChat })}>
          <AiSdkRuntimeProvider gatewayBaseUrl="" sessionId={null}>
            <AgentThread />
          </AiSdkRuntimeProvider>
        </ChatComposerControlsProvider>
      </QueryClientProvider>
    )
    const commands = (): Map<string, { run: () => void | Promise<void> }> =>
      new Map(
        useCommandContext
          .getState()
          .registrations.flatMap((r) => r.commands)
          .map((c) => [c.id, c])
      )
    await waitFor(() => expect(commands().has('switchModel')).toBe(true))
    expect([...commands().keys()]).toEqual(
      expect.arrayContaining(['newChat', 'switchModel', 'switchApprovalMode'])
    )
    expect(commands().has('regenerate')).toBe(false)
    expect(commands().has('chatStop')).toBe(false)
    void commands().get('newChat')!.run()
    expect(onNewChat).toHaveBeenCalledTimes(1)
    void commands().get('switchModel')!.run()
    await waitFor(() => expect(screen.getByRole('menu', { name: i18n.t('chat.composer.model') })).toBeTruthy())
  })
})

function fakeListItem(over: Partial<ChatSessionListItem>): ChatSessionListItem {
  const now = Date.now()
  return {
    id: 1,
    email_id: null,
    anchor_type: 'general',
    anchor_id: null,
    backend_kind: 'ai-sdk',
    backend_model: null,
    backend_agent_page_id: null,
    title: null,
    archived: false,
    created_at: now,
    updated_at: now,
    first_user_message: null,
    message_count: 1,
    email_subject: null,
    email_sender: null,
    ...over
  }
}

describe('Agent view — unified history list (Phase 9)', () => {
  const handlers = {
    status: 'ready' as const,
    onRetry: vi.fn(),
    activeSessionId: null,
    onSelect: vi.fn(),
    onNew: vi.fn(),
    onDelete: vi.fn(),
    onRename: vi.fn(),
    onArchive: vi.fn(),
    onRestore: vi.fn(),
    onPin: vi.fn(),
    onStar: vi.fn()
  }

  test('email session shows its subject; general session shows the first user message', () => {
    render(
      <AgentThreadList
        items={[
          fakeListItem({ id: 1, anchor_type: 'email', email_id: 99, email_subject: '续约确认' }),
          fakeListItem({ id: 2, anchor_type: 'general', first_user_message: '帮我总结今天的邮件' })
        ]}
        {...handlers}
      />
    )
    expect(screen.getByText('续约确认')).toBeTruthy()
    expect(screen.getByText('帮我总结今天的邮件')).toBeTruthy()
  })

  test('revealArchived 展开已归档的分组，只请求一次', () => {
    const onArchivedRevealed = vi.fn()
    const items = [fakeListItem({ id: 3, archived: true, first_user_message: '旧的报销问题' })]
    const { rerender } = render(<AgentThreadList items={items} {...handlers} />)
    expect(screen.queryByText('旧的报销问题')).toBeNull()
    rerender(
      <AgentThreadList
        items={items}
        {...handlers}
        revealArchived
        onArchivedRevealed={onArchivedRevealed}
      />
    )
    expect(screen.getByText('旧的报销问题')).toBeTruthy()
    expect(onArchivedRevealed).toHaveBeenCalledTimes(1)
  })

  test('empty unified list shows the empty-history hint', () => {
    render(<AgentThreadList items={[]} {...handlers} />)
    expect(screen.getByText(i18n.t('agentView.emptyHistory'))).toBeTruthy()
  })

  test('还在读取和读取失败都不显示成「还没有对话」；失败时可以重新加载', () => {
    const { rerender } = render(<AgentThreadList items={[]} {...handlers} status="pending" />)
    expect(screen.queryByText(i18n.t('agentView.emptyHistory'))).toBeNull()
    const onRetry = vi.fn()
    rerender(
      <AgentThreadList
        items={[]}
        {...handlers}
        status="error"
        error={new Error('offline')}
        onRetry={onRetry}
      />
    )
    expect(screen.queryByText(i18n.t('agentView.emptyHistory'))).toBeNull()
    expect(screen.getByText(i18n.t('agentView.historyLoadFailed'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.reload') }))
    expect(onRetry).toHaveBeenCalled()
  })

  test('搜索按标题和首条消息筛选，Esc 清空', () => {
    render(
      <AgentThreadList
        items={[
          fakeListItem({ id: 1, anchor_type: 'email', email_id: 99, email_subject: '续约确认' }),
          fakeListItem({ id: 2, anchor_type: 'general', first_user_message: '帮我总结今天的邮件' })
        ]}
        {...handlers}
      />
    )
    const box = screen.getByPlaceholderText(i18n.t('sessions.searchPlaceholder'))
    fireEvent.change(box, { target: { value: '总结' } })
    expect(screen.queryByText('续约确认')).toBeNull()
    expect(screen.getByText('帮我总结今天的邮件')).toBeTruthy()
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.getByText('续约确认')).toBeTruthy()
  })

  test('点清除按钮后焦点回到搜索框，可以接着输入', () => {
    render(
      <AgentThreadList
        items={[fakeListItem({ id: 1, first_user_message: '帮我总结今天的邮件' })]}
        {...handlers}
      />
    )
    const box = screen.getByPlaceholderText(
      i18n.t('sessions.searchPlaceholder')
    ) as HTMLInputElement
    fireEvent.change(box, { target: { value: '总结' } })
    const clear = screen.getByRole('button', { name: i18n.t('sessions.clearSearch') })
    clear.focus()
    fireEvent.click(clear)
    expect(box.value).toBe('')
    expect(document.activeElement).toBe(box)
  })

  // 08-27 标签工作区批：对话域的页面自管列充当二级栏；09-01 侧栏批起列宽读
  // `--app-second-w`（对话域自己的记忆，默认 336，nav-shell store 写）—— 不再手抄像素。
  // 改这里 = 改左列宽度契约，要与 tests/shared/nav-shell.test.ts 的变量闸一起动。
  test('列宽读 --app-second-w（默认 336）；顶栏收起时整列 0 宽不可见', () => {
    const { container } = render(<AgentThreadList items={[]} {...handlers} />)
    expect(container.querySelector('aside')?.className).toContain('w-[var(--app-second-w,336px)]')
    expect(container.querySelector('aside')?.getAttribute('data-nav-second')).not.toBeNull()
    cleanup()
    const { container: hidden } = render(<AgentThreadList items={[]} {...handlers} navHidden />)
    const aside = hidden.querySelector('aside') as HTMLElement
    expect(aside.style.width).toBe('0px')
    expect(aside.style.visibility).toBe('hidden')
  })
})

// ── 会话行的星标：动作在「…」菜单里，行上只有加了星才画一颗实心琥珀星 ─────────────────
//
// 覆盖的契约：
//   1. 行上不常驻 star 按钮；
//   2. 星标态由标题前的实心琥珀 star 表达（用 `--c-impt`，不是 warn/fail —— 后两个在本 app 恒
//      表示「出问题了」），带可及名；没加星什么都不画；
//   3. 星标和**置顶**在菜单里是分开的两项（pin 排序、star 标识，两件事）。
describe('Agent view — 会话行星标（08-06 ④）', () => {
  const handlers = {
    status: 'ready' as const,
    onRetry: vi.fn(),
    activeSessionId: null,
    onSelect: vi.fn(),
    onNew: vi.fn(),
    onDelete: vi.fn(),
    onRename: vi.fn(),
    onArchive: vi.fn(),
    onRestore: vi.fn(),
    onPin: vi.fn(),
    onStar: vi.fn()
  }
  const starIcon = (root: HTMLElement): Element | null =>
    root.querySelector('svg.lucide-star[fill="currentColor"]')

  test('🔴 行上不常驻 star 按钮', () => {
    render(
      <AgentThreadList
        items={[fakeListItem({ id: 1, first_user_message: 'hi', starred: 1 })]}
        {...handlers}
      />
    )
    // 菜单没打开时，整棵树里不该有星标动作的可点面。
    expect(screen.queryByRole('button', { name: i18n.t('agentView.unstar') })).toBeNull()
    expect(screen.queryByRole('button', { name: i18n.t('agentView.star') })).toBeNull()
  })

  test('🔴 星标态 = 标题前的实心琥珀星；没加星不画', () => {
    const { container, rerender } = render(
      <AgentThreadList
        items={[fakeListItem({ id: 1, first_user_message: 'hi', starred: 0 })]}
        {...handlers}
      />
    )
    expect(starIcon(container)).toBeNull()

    rerender(
      <AgentThreadList
        items={[fakeListItem({ id: 1, first_user_message: 'hi', starred: 1 })]}
        {...handlers}
      />
    )
    const star = starIcon(container)
    expect(star).toBeTruthy()
    // 琥珀（--c-impt），不是 accent/warn/fail。
    expect(star!.getAttribute('class')).toContain('text-impt')
  })

  test('🔴 星标态对读屏可见', () => {
    render(
      <AgentThreadList
        items={[fakeListItem({ id: 1, first_user_message: 'hi', starred: 1 })]}
        {...handlers}
      />
    )
    expect(screen.getByRole('img', { name: i18n.t('agentView.starred') })).toBeTruthy()
  })

  test('第二行：时间 · 来源 · 条数，后端没给的不写', () => {
    render(
      <AgentThreadList
        items={[
          fakeListItem({ id: 1, title: '有来源', agent_id: 'weekly', message_count: 9 }),
          fakeListItem({ id: 2, title: '没来源', message_count: 0 })
        ]}
        {...handlers}
        agentNames={{ weekly: '周报助手' }}
      />
    )
    expect(document.querySelector('[data-list-row="1"]')?.textContent).toMatch(
      /有来源.* · 周报助手 · 9/
    )
    expect(document.querySelector('[data-list-row="2"]')?.textContent).not.toContain(' · ')
  })

  test('筛选：只看加星、按 Agent；没有匹配时能清除', async () => {
    render(
      <AgentThreadList
        items={[
          fakeListItem({ id: 1, title: '加星的', starred: 1 }),
          fakeListItem({ id: 2, title: '周报的', agent_id: 'weekly' })
        ]}
        {...handlers}
        agentNames={{ weekly: '周报助手' }}
      />
    )
    const filter = screen.getByRole('button', { name: i18n.t('agentView.filter.button') })
    fireEvent.click(filter)
    fireEvent.click(await screen.findByRole('menuitemradio', { name: '周报助手' }))
    expect(screen.queryByText('加星的')).toBeNull()
    expect(screen.getByText('周报的')).toBeTruthy()

    fireEvent.click(filter)
    fireEvent.click(
      await screen.findByRole('menuitemcheckbox', { name: i18n.t('agentView.filter.starred') })
    )
    expect(screen.queryByText('周报的')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: i18n.t('agentView.filter.clear') }))
    expect(screen.getByText('加星的')).toBeTruthy()
    expect(screen.getByText('周报的')).toBeTruthy()
  })

  test('右键一行打开和「…」同一份菜单', async () => {
    handlers.onArchive.mockClear()
    render(<AgentThreadList items={[fakeListItem({ id: 7, title: '甲' })]} {...handlers} />)
    fireEvent.contextMenu(document.querySelector('[data-list-row="7"]')!)
    fireEvent.click(
      await screen.findByRole('menuitem', { name: new RegExp(`^${i18n.t('agentView.archive')}`) })
    )
    expect(handlers.onArchive).toHaveBeenCalledWith(7)
  })

  test('「…」菜单里能加星 / 取消星标，且与置顶分开两项', async () => {
    handlers.onStar.mockClear()
    handlers.onPin.mockClear()
    const { rerender } = render(
      <AgentThreadList
        items={[fakeListItem({ id: 7, first_user_message: 'hi', starred: 0 })]}
        {...handlers}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: i18n.t('agentView.more') }))
    const starItem = await screen.findByRole('menuitem', { name: new RegExp(`^${i18n.t('agentView.star')}`) })
    // 置顶是**另一项**（两件事：pin 管排序、star 管标识），断言要在菜单还开着的时候做 ——
    // 点了星标菜单就收了。
    expect(screen.getByRole('menuitem', { name: new RegExp(`^${i18n.t('agentView.pin')}`) })).toBeTruthy()
    fireEvent.click(starItem)
    expect(handlers.onStar).toHaveBeenCalledWith(7, true)
    expect(handlers.onPin).not.toHaveBeenCalled()

    // 已星标的行：同一项翻成「取消星标」。
    rerender(
      <AgentThreadList
        items={[fakeListItem({ id: 7, first_user_message: 'hi', starred: 1 })]}
        {...handlers}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: i18n.t('agentView.more') }))
    fireEvent.click(await screen.findByRole('menuitem', { name: new RegExp(`^${i18n.t('agentView.unstar')}`) }))
    expect(handlers.onStar).toHaveBeenLastCalledWith(7, false)
  })
})
