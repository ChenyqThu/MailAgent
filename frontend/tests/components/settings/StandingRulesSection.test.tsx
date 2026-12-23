// @vitest-environment happy-dom
//
// 设置 → AI →「对外动作的规则」（阶段 4 契约 12.5）：规则的那句话只由固定文案拼出（收件人原文显示）、
// 档位选项来自预览回答、撤销要二次确认、新建的错误码各有本地化说明、命中记录的结果和撤回原因、
// 排队中才有「撤回」、发出前等待的乐观更新和回滚、三个事件失效重读。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import type {
  StandingRuleDto,
  StandingRuleHitDto,
  StandingRulePreviewData,
  StandingTaskGrantDto
} from '@shared/api/standingRules'
import type { ProactiveSettingsDto } from '@shared/api/assistant'
import type { StandingActionClass } from '@shared/lib/standingRuleVocab'
import { __resetPageDrafts } from '@shared/components/settings/parts/pageDraft'
import i18n from '@shared/i18n'

const {
  listStandingRules,
  previewStandingRule,
  createStandingRule,
  revokeStandingRule,
  listStandingRuleHits,
  listStandingTaskGrants,
  revokeStandingTaskGrant,
  getProactiveSettings,
  updateProactiveSettings,
  cancelScheduledSend,
  onEvent,
  toastFailure
} = vi.hoisted(() => ({
  listStandingRules: vi.fn(),
  previewStandingRule: vi.fn(),
  createStandingRule: vi.fn(),
  revokeStandingRule: vi.fn(),
  listStandingRuleHits: vi.fn(),
  listStandingTaskGrants: vi.fn(),
  revokeStandingTaskGrant: vi.fn(),
  getProactiveSettings: vi.fn(),
  updateProactiveSettings: vi.fn(),
  cancelScheduledSend: vi.fn(),
  onEvent: vi.fn(),
  toastFailure: vi.fn()
}))

vi.mock('@shared/api/standingRules', () => ({
  listStandingRules,
  previewStandingRule,
  createStandingRule,
  revokeStandingRule,
  listStandingRuleHits,
  listStandingTaskGrants,
  revokeStandingTaskGrant
}))
vi.mock('@shared/api/assistant', () => ({ getProactiveSettings, updateProactiveSettings }))
vi.mock('@shared/lib/toastFailure', () => ({ toastFailure }))
vi.mock('@shared/hooks/useMailApi', () => {
  const api = { events: { onEvent }, email: { cancelScheduledSend } }
  return { useMailApi: () => api }
})

/** 打开下拉再点选项。 */
function chooseOption(label: string, option: string): void {
  fireEvent.keyDown(screen.getByRole('combobox', { name: label }), { key: 'ArrowDown' })
  fireEvent.click(screen.getByRole('option', { name: option }))
}

const actionLabelOf = (value: StandingActionClass): string => actionLabel(i18n.t, value)

const { actionLabel } = await import('@shared/components/settings/rules/ruleText')
const { StandingRulesSection } =
  await import('@shared/components/settings/rules/StandingRulesSection')

await i18n.changeLanguage('zh-CN')

const SETTINGS = { rule_send_window_seconds: 60 } as ProactiveSettingsDto

function rule(patch: Partial<StandingRuleDto> = {}): StandingRuleDto {
  return {
    id: 1,
    action_class: 'email.send.internal',
    level: 'ask',
    scope_kind: 'global',
    scope_matter_id: null,
    scope_matter_public_id: null,
    scope_agent_id: null,
    recipients: null,
    created_via: 'settings',
    hit_count: 0,
    last_hit_at: null,
    created_at: 1_000,
    revoked_at: null,
    ...patch
  }
}

function hit(patch: Partial<StandingRuleHitDto> = {}): StandingRuleHitDto {
  return {
    id: 1,
    basis: 'rule',
    rule_id: 1,
    grant_id: null,
    outcome: 'asked',
    floor_code: null,
    action_class: 'email.send.internal',
    tool_name: 'email_prepare_send',
    context_mode: 'manual_chat',
    session_id: 1,
    agent_id: null,
    job_id: null,
    tool_call_id: 'tc-1',
    recipients: null,
    consumed_at: null,
    schedule_id: null,
    created_at: 1_700_000_000_000,
    send_status: null,
    cancel_reason: null,
    send_at: null,
    subject: null,
    ...patch
  }
}

const GLOBAL_SCOPE = {
  scope_kind: 'global',
  scope_matter_id: null,
  scope_matter_public_id: null,
  scope_agent_id: null
}

function preview(levels: string[], patch: Partial<StandingRulePreviewData> = {}) {
  return {
    action_class: 'email.send.internal',
    levels,
    scopes: [GLOBAL_SCOPE],
    suggested_recipients: [],
    floors: ['not_owner_present', 'external_content'],
    ...patch
  } satisfies StandingRulePreviewData
}

let client: QueryClient
let rules: { items: StandingRuleDto[]; revoked: StandingRuleDto[] }
let hits: StandingRuleHitDto[]
let grants: StandingTaskGrantDto[]
let eventHandler: ((ev: { event_type: string; data?: unknown }) => void) | null
const disposer = vi.fn()

function mount() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <StandingRulesSection />
    </QueryClientProvider>
  )
}

function codedError(code: string, message = 'backend raw english text') {
  return Object.assign(new Error(message), { code })
}

beforeEach(() => {
  vi.clearAllMocks()
  rules = { items: [], revoked: [] }
  hits = []
  grants = []
  eventHandler = null
  listStandingTaskGrants.mockImplementation(async () => ({ items: grants }))
  getProactiveSettings.mockResolvedValue(SETTINGS)
  listStandingRules.mockImplementation(async () => rules)
  listStandingRuleHits.mockImplementation(async () => ({
    items: hits,
    has_more: false,
    next_cursor: null
  }))
  previewStandingRule.mockResolvedValue(preview(['deny', 'ask']))
  onEvent.mockImplementation((handler) => {
    eventHandler = handler
    return disposer
  })
})
afterEach(() => {
  cleanup()
  __resetPageDrafts()
})

describe('规则列表', () => {
  test('没有规则、没有记录时各有一句说明', async () => {
    mount()
    expect(await screen.findByText(/还没有规则/)).toBeTruthy()
    expect(await screen.findByText(/还没有记录/)).toBeTruthy()
  })

  test('收紧档的句子：带清单时写「任何一个」，不写成只发给这几个', async () => {
    rules.items = [
      rule({
        id: 7,
        level: 'deny',
        recipients: ['a@example.test', 'b@example.test'],
        hit_count: 3,
        last_hit_at: 1_700_000_000_000
      })
    ]
    mount()
    const sentence = await screen.findByTestId('standing-rule-sentence')
    expect(sentence.textContent).toContain(
      '全局：发信给内部收件人，收件人里有下列 2 个地址中的任何一个时，不做。'
    )
    expect(sentence.textContent).not.toContain('全部收件人')
    expect(within(sentence).getByRole('list', { name: '收件人清单' }).children).toHaveLength(2)
    expect(screen.getByText(/命中 3 次/)).toBeTruthy()
    expect(screen.queryByText('尚未命中')).toBeNull()
  })

  test('没命中过的规则显示「尚未命中」', async () => {
    rules.items = [rule()]
    mount()
    expect(await screen.findByText(/尚未命中/)).toBeTruthy()
  })

  test('放行档的句子：写明「全部收件人都在清单里」、窗口秒数、会继续询问的情形', async () => {
    getProactiveSettings.mockResolvedValue({ ...SETTINGS, rule_send_window_seconds: 90 })
    rules.items = [
      rule({
        id: 2,
        level: 'allow_if',
        recipients: ['a@example.test'],
        action_class: 'email.send.external'
      })
    ]
    mount()
    await waitFor(() =>
      expect(screen.getByTestId('standing-rule-sentence').textContent).toContain('等 90 秒，可撤回')
    )
    const text = screen.getByTestId('standing-rule-sentence').textContent ?? ''
    expect(text).toContain('全部收件人都在下列 1 个地址中时，通常不问')
    expect(text).not.toContain('任何一个')
    expect(text).toContain('遇到下列情形仍会询问')
    expect(text).toContain('这个对话里读过邮件、Teams、网页或资料')
  })

  test('「先问我」写明完全授权打开时不生效', async () => {
    rules.items = [rule({ level: 'ask' })]
    mount()
    expect(await screen.findByText('完全授权打开时不生效。')).toBeTruthy()
  })

  test('收件人带链接标记、加粗标记、换行时按原文字显示，不渲染成链接或粗体', async () => {
    const nasty = ['<a href="https://evil.example.test">点我</a>', '**粗**', 'x@example.test\ny']
    rules.items = [rule({ recipients: nasty })]
    mount()
    const list = await screen.findByRole('list', { name: '收件人清单' })
    expect([...list.children].map((li) => li.textContent)).toEqual(nasty)
    expect(list.querySelector('a, strong, b')).toBeNull()
  })

  test('事项和助手范围用编号显示，作为文本', async () => {
    rules.items = [
      rule({ id: 1, scope_kind: 'matter', scope_matter_id: 9, scope_matter_public_id: 'mt_abc' }),
      rule({ id: 2, scope_kind: 'agent', scope_agent_id: '<b>agent</b>' })
    ]
    mount()
    expect(await screen.findByText(/事项 mt_abc：/)).toBeTruthy()
    expect(screen.getByText(/助手 <b>agent<\/b>：/)).toBeTruthy()
  })
})

describe('撤销', () => {
  test('二次确认：确认前不发请求；成功后移到「已撤销」', async () => {
    rules.items = [rule({ id: 5, recipients: ['a@example.test'] })]
    revokeStandingRule.mockImplementation(async () => {
      const revoked = { ...rules.items[0], revoked_at: 1_700_000_000_000 }
      rules = { items: [], revoked: [revoked] }
      return { rule: revoked, cancelled_schedule_ids: [] }
    })
    mount()
    fireEvent.click(await screen.findByRole('button', { name: '撤销规则 5' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(revokeStandingRule).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: '撤销规则' }))
    await waitFor(() => expect(revokeStandingRule).toHaveBeenCalledWith(5))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await screen.findByText(/还没有规则/)
    fireEvent.click(screen.getByRole('button', { name: /已撤销/ }))
    const revokedList = await screen.findByTestId('standing-rules-revoked')
    expect(revokedList.textContent).toContain('收件人里有下列 1 个地址中的任何一个时')
    expect(within(revokedList).queryByRole('button', { name: /撤销规则/ })).toBeNull()
  })

  test('打开确认框时没有 DOM 嵌套报错，确认框里仍写明规则的句子', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      rules.items = [rule({ id: 5, level: 'allow_if', recipients: ['a@example.test'] })]
      mount()
      fireEvent.click(await screen.findByRole('button', { name: '撤销规则 5' }))
      const dialog = await screen.findByRole('alertdialog')
      expect(dialog.textContent).toContain('发信给内部收件人')
      expect(dialog.querySelector('p p, p div, p ul')).toBeNull()
      const messages = errors.mock.calls.map((c) => c.map(String).join(' '))
      expect(
        messages.filter((m) => /validateDOMNesting|cannot be a descendant|cannot contain/.test(m))
      ).toEqual([])
    } finally {
      errors.mockRestore()
    }
  })

  test('取消确认框不发请求', async () => {
    rules.items = [rule({ id: 5 })]
    mount()
    fireEvent.click(await screen.findByRole('button', { name: '撤销规则 5' }))
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(revokeStandingRule).not.toHaveBeenCalled()
  })

  test('失败时提示，规则仍在列表里', async () => {
    rules.items = [rule({ id: 5 })]
    revokeStandingRule.mockRejectedValue(codedError('E_INTERNAL'))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: '撤销规则 5' }))
    fireEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: '撤销规则' })
    )
    await waitFor(() => expect(toastFailure).toHaveBeenCalled())
    expect(toastFailure.mock.calls[0][0].title).toBe('没能撤销这条规则')
    // 确认框还开着，列表在它后面被标成不可访问
    expect(screen.getByRole('button', { name: '撤销规则 5', hidden: true })).toBeTruthy()
    expect(screen.getByRole('alertdialog')).toBeTruthy()
  })
})

describe('新建', () => {
  async function openForm() {
    mount()
    fireEvent.click(await screen.findByRole('button', { name: '新建规则' }))
    await screen.findByRole('form', { name: '新建规则' })
  }

  test('档位选项来自预览：回两个出两个，回四个出四个', async () => {
    await openForm()
    await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(2))
    expect(screen.getAllByRole('radio').map((r) => r.getAttribute('aria-label'))).toEqual([
      '不做',
      '先问我'
    ])
    previewStandingRule.mockResolvedValue(
      preview(['deny', 'ask', 'allow', 'allow_if'], { floors: ['not_owner_present'] })
    )
    chooseOption('动作类别', actionLabelOf('email.send.external'))
    await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(4))
    expect(screen.getAllByRole('radio').map((r) => r.getAttribute('aria-label'))).toEqual([
      '不做',
      '先问我',
      '不问直接做',
      '通常不问'
    ])
    expect(previewStandingRule).toHaveBeenLastCalledWith({ action_class: 'email.send.external' })
  })

  test('预览的 floors 决定放行句子里列哪些情形', async () => {
    previewStandingRule.mockResolvedValue(preview(['deny', 'allow'], { floors: ['release_rate'] }))
    await openForm()
    await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(2))
    fireEvent.click(screen.getByRole('radio', { name: '不问直接做' }))
    const form = screen.getByRole('form', { name: '新建规则' })
    await waitFor(() => expect(form.textContent).toContain('一小时内放行已达 10 次'))
    expect(form.textContent).not.toContain('这个对话里读过邮件')
  })

  test('「通常不问」不带收件人清单：前端拦住，不发请求', async () => {
    previewStandingRule.mockResolvedValue(preview(['deny', 'ask', 'allow_if']))
    await openForm()
    await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(3))
    fireEvent.click(screen.getByRole('radio', { name: '通常不问' }))
    fireEvent.click(screen.getByRole('button', { name: '建立' }))
    expect((await screen.findByTestId('standing-rule-form-problem')).textContent).toBe(
      '「通常不问」必须填写收件人清单。'
    )
    expect(createStandingRule).not.toHaveBeenCalled()
  })

  test('成功：请求体来自表单，建好的规则出现在列表里', async () => {
    createStandingRule.mockImplementation(async (body) => {
      const created = rule({ id: 11, level: body.level, recipients: body.recipients })
      rules = { items: [created], revoked: [] }
      return created
    })
    await openForm()
    await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(2))
    fireEvent.click(screen.getByRole('radio', { name: '不做' }))
    fireEvent.change(screen.getByLabelText('收件人清单（可选）'), {
      target: { value: 'a@example.test, b@example.test\nc@example.test' }
    })
    fireEvent.click(screen.getByRole('button', { name: '建立' }))
    await waitFor(() => expect(createStandingRule).toHaveBeenCalled())
    expect(createStandingRule).toHaveBeenCalledWith({
      action_class: 'email.send.internal',
      level: 'deny',
      scope_kind: 'global',
      scope_matter_id: null,
      scope_agent_id: null,
      recipients: ['a@example.test', 'b@example.test', 'c@example.test'],
      created_via: 'settings'
    })
    await waitFor(() => expect(screen.getByRole('button', { name: '撤销规则 11' })).toBeTruthy())
    expect(screen.queryByRole('form', { name: '新建规则' })).toBeNull()
  })

  test.each([
    ['E_RULE_DUPLICATE', '已经有一条完全相同的规则。'],
    ['E_RULE_LIMIT', '有效规则已满 200 条，先撤销几条再建。'],
    ['E_RULE_LEVEL_NOT_ALLOWED', '这一类现在不能建这个档位，请换一个档位。'],
    ['E_INVALID_ARG', '档位、范围或收件人不符合要求，请检查后再建。'],
    ['E_SOMETHING_ELSE', '没能建立这条规则，请稍后再试。']
  ])('%s 显示本地化说明，不显示后端原文', async (code, text) => {
    createStandingRule.mockRejectedValue(codedError(code, 'backend raw english text'))
    await openForm()
    await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(2))
    fireEvent.click(screen.getByRole('button', { name: '建立' }))
    const problem = await screen.findByTestId('standing-rule-form-problem')
    expect(problem.textContent).toBe(text)
    expect(screen.queryByText(/backend raw english text/)).toBeNull()
    expect(screen.getByRole('form', { name: '新建规则' })).toBeTruthy()
  })

  test('非邮件类没有收件人清单输入', async () => {
    previewStandingRule.mockResolvedValue(preview(['deny', 'ask'], { action_class: 'teams.send' }))
    await openForm()
    expect(screen.getByLabelText('收件人清单（可选）')).toBeTruthy()
    chooseOption('动作类别', actionLabelOf('teams.send'))
    expect(screen.queryByLabelText('收件人清单（可选）')).toBeNull()
  })

  test('填到一半离开这一页，回来还在；取消后不留', async () => {
    await openForm()
    await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(2))
    fireEvent.click(screen.getByRole('radio', { name: '先问我' }))
    fireEvent.change(screen.getByLabelText('收件人清单（可选）'), {
      target: { value: 'a@example.test' }
    })
    cleanup()

    mount()
    await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(2))
    expect(screen.getByRole('radio', { name: '先问我' }).getAttribute('aria-checked')).toBe('true')
    const recipients = screen.getByLabelText<HTMLTextAreaElement>('收件人清单（可选）')
    expect(recipients.value).toBe('a@example.test')
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    cleanup()

    await openForm()
    expect(screen.getByLabelText<HTMLTextAreaElement>('收件人清单（可选）').value).toBe('')
  })
})

describe('规则命中记录', () => {
  test('四种结果和六种撤回原因都有本地化文案', async () => {
    const reasons = [
      ['user', '本人撤回'],
      ['rule_revoked', '规则已撤销'],
      ['grant_revoked', '授权已撤销'],
      ['restart', '应用重启'],
      ['app_quit', '应用退出'],
      ['stale', '到点后没能及时发出']
    ] as const
    hits = [
      hit({ id: 1, outcome: 'allowed', send_status: 'sent', schedule_id: 's0' }),
      hit({ id: 2, outcome: 'denied' }),
      hit({ id: 3, outcome: 'asked' }),
      hit({ id: 4, outcome: 'floored', floor_code: 'release_rate' }),
      ...reasons.map(([reason], i) =>
        hit({
          id: 10 + i,
          outcome: 'allowed',
          schedule_id: `c${i}`,
          send_status: 'cancelled',
          cancel_reason: reason
        })
      )
    ]
    mount()
    const block = await screen.findByTestId('standing-rule-hits')
    await within(block).findByText(/被挡住：一小时内放行已达 10 次/)
    const text = block.textContent ?? ''
    for (const label of ['放行', '拒绝', '出卡', '被挡住']) expect(text).toContain(label)
    for (const [, label] of reasons) expect(text).toContain(`已撤回：${label}`)
    expect(text).toContain('已发出')
  })

  test('只有排队中的有「撤回」；点了调撤回接口，状态变成已撤回', async () => {
    hits = [
      hit({
        id: 1,
        outcome: 'allowed',
        schedule_id: 'q1',
        send_status: 'pending',
        subject: '季度汇报'
      }),
      hit({ id: 2, outcome: 'allowed', schedule_id: 'q2', send_status: 'sending' }),
      hit({ id: 3, outcome: 'allowed', schedule_id: 'q3', send_status: 'sent' }),
      hit({ id: 4, outcome: 'allowed', schedule_id: 'q4', send_status: 'failed' }),
      hit({ id: 5, outcome: 'allowed', schedule_id: null, send_status: null }),
      hit({ id: 6, outcome: 'denied' })
    ]
    cancelScheduledSend.mockResolvedValue({ status: 'cancelled' })
    mount()
    const buttons = await screen.findAllByRole('button', { name: '撤回这封排队中的信' })
    expect(buttons).toHaveLength(1)
    const text = screen.getByTestId('standing-rule-hits').textContent ?? ''
    for (const label of ['排队中', '发送中', '已发出', '没发出', '没有用到', '季度汇报'])
      expect(text).toContain(label)
    fireEvent.click(buttons[0])
    await waitFor(() => expect(cancelScheduledSend).toHaveBeenCalledWith('q1'))
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: '撤回这封排队中的信' })).toBeNull()
    )
    expect(screen.getByTestId('standing-rule-hits').textContent).toContain('已撤回：本人撤回')
  })

  test('撤回失败：提示，仍显示排队中和「撤回」', async () => {
    hits = [hit({ id: 1, outcome: 'allowed', schedule_id: 'q1', send_status: 'pending' })]
    cancelScheduledSend.mockRejectedValue(codedError('E_CONFLICT'))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: '撤回这封排队中的信' }))
    await waitFor(() => expect(toastFailure).toHaveBeenCalled())
    expect(screen.getByRole('button', { name: '撤回这封排队中的信' })).toBeTruthy()
  })

  test('主题和收件人按原文字显示', async () => {
    hits = [
      hit({
        id: 1,
        outcome: 'allowed',
        recipients: ['<a href="https://x.example.test">x</a>'],
        subject: '**重要**\n第二行',
        schedule_id: 's',
        send_status: 'sent'
      })
    ]
    mount()
    const block = await screen.findByTestId('standing-rule-hits')
    await within(block).findByText(/重要/)
    expect(block.querySelector('a, strong, b')).toBeNull()
    expect(block.textContent).toContain('<a href="https://x.example.test">x</a>')
    expect(block.textContent).toContain('**重要**\n第二行')
  })

  test('「加载更多」把 next_cursor 当 before 传回去', async () => {
    listStandingRuleHits.mockImplementation(async (query: { before?: number }) =>
      query.before === undefined
        ? { items: [hit({ id: 30, outcome: 'denied' })], has_more: true, next_cursor: 30 }
        : { items: [hit({ id: 29, outcome: 'asked' })], has_more: false, next_cursor: null }
    )
    mount()
    fireEvent.click(await screen.findByRole('button', { name: '加载更多' }))
    await waitFor(() =>
      expect(listStandingRuleHits).toHaveBeenLastCalledWith({ limit: 50, before: 30 })
    )
    await waitFor(() => expect(screen.queryByRole('button', { name: '加载更多' })).toBeNull())
    expect(screen.getAllByText(/依据：规则 1/)).toHaveLength(2)
  })
})

describe('发出前等待', () => {
  test('输入框旁边写明单位「秒」，读屏也能读到单位', async () => {
    mount()
    const unit = await screen.findByTestId('standing-rule-window-unit')
    expect(unit.textContent).toBe('秒')
    expect(screen.getByRole('spinbutton', { name: '发出前等待', description: '秒' })).toBeTruthy()
  })

  const input = () => screen.getByLabelText('发出前等待') as HTMLInputElement

  function commit(value: string) {
    fireEvent.change(input(), { target: { value } })
    fireEvent.blur(input())
  }

  test('显示接口里的值；改值只发这一个键，并先更新界面', async () => {
    let release: (v: unknown) => void = () => {}
    updateProactiveSettings.mockReturnValue(new Promise((resolve) => (release = resolve)))
    mount()
    await waitFor(() => expect(input().value).toBe('60'))
    commit('120')
    await waitFor(() => expect(input().value).toBe('120'))
    expect(updateProactiveSettings).toHaveBeenCalledWith({ rule_send_window_seconds: 120 })
    release({ ...SETTINGS, rule_send_window_seconds: 120 })
  })

  test.each(['25', '305', '45', '', '60.5'])('「%s」不合范围：前端先拦，不发请求', async (bad) => {
    mount()
    await waitFor(() => expect(input().value).toBe('60'))
    commit(bad)
    expect((await screen.findByTestId('standing-rule-window-problem')).textContent).toBe(
      '等待时间要在 30 到 300 秒之间，按 10 秒一档。'
    )
    expect(updateProactiveSettings).not.toHaveBeenCalled()
    expect(input().value).toBe('60')
  })

  test('边界值 30 和 300 可以保存', async () => {
    updateProactiveSettings.mockResolvedValue(SETTINGS)
    mount()
    await waitFor(() => expect(input().value).toBe('60'))
    commit('30')
    await waitFor(() =>
      expect(updateProactiveSettings).toHaveBeenLastCalledWith({ rule_send_window_seconds: 30 })
    )
    await waitFor(() => expect(input().value).toBe('30'))
    commit('300')
    await waitFor(() =>
      expect(updateProactiveSettings).toHaveBeenLastCalledWith({ rule_send_window_seconds: 300 })
    )
  })

  test('服务端拒绝：重新读取还没回来时界面已经回到原值，并显示本地化说明', async () => {
    getProactiveSettings
      .mockResolvedValueOnce(SETTINGS)
      .mockImplementation(() => new Promise(() => {}))
    updateProactiveSettings.mockRejectedValue(
      codedError('E_INVALID_ARG', 'backend raw english text')
    )
    mount()
    await waitFor(() => expect(input().value).toBe('60'))
    commit('120')
    expect((await screen.findByTestId('standing-rule-window-problem')).textContent).toBe(
      '等待时间没能保存：取值不合要求，已恢复成原来的值'
    )
    expect(input().value).toBe('60')
    expect(screen.queryByText(/backend raw english text/)).toBeNull()
  })

  test('其他失败：弹出失败提示并回到原值', async () => {
    getProactiveSettings
      .mockResolvedValueOnce(SETTINGS)
      .mockImplementation(() => new Promise(() => {}))
    updateProactiveSettings.mockRejectedValue(codedError('E_INTERNAL'))
    mount()
    await waitFor(() => expect(input().value).toBe('60'))
    commit('120')
    await waitFor(() => expect(toastFailure).toHaveBeenCalled())
    expect(toastFailure.mock.calls[0][0].title).toBe('没能保存等待时间')
    expect(input().value).toBe('60')
  })

  test('什么时候不起作用写在标题旁的提示里，键盘聚焦也能看到', async () => {
    mount()
    fireEvent.focus(await screen.findByRole('button', { name: '「发出前等待」的更多说明' }))
    expect((await screen.findByRole('tooltip')).textContent).toBe(
      '没有「不问直接做」「通常不问」的规则，也没有有效的任务内授权时，这个值不起作用。'
    )
  })
})

describe('事件', () => {
  test.each([
    ['standing_rule.changed', { rules: 1, hits: 1 }],
    ['standing_rule.hit', { rules: 1, hits: 1 }],
    ['email.send.cancelled', { rules: 0, hits: 1 }]
  ])('%s 让对应的查询失效重读', async (type, expected) => {
    mount()
    await screen.findByText(/还没有记录/)
    const rulesBefore = listStandingRules.mock.calls.length
    const hitsBefore = listStandingRuleHits.mock.calls.length
    act(() => eventHandler?.({ event_type: type, data: {} }))
    await waitFor(() =>
      expect(listStandingRuleHits.mock.calls.length).toBe(hitsBefore + expected.hits)
    )
    expect(listStandingRules.mock.calls.length).toBe(rulesBefore + expected.rules)
  })

  test('无关事件不重读；卸载时调用订阅返回的清理函数', async () => {
    const view = mount()
    await screen.findByText(/还没有记录/)
    const before = listStandingRuleHits.mock.calls.length
    act(() => eventHandler?.({ event_type: 'mail.new', data: {} }))
    await new Promise((r) => setTimeout(r, 30))
    expect(listStandingRuleHits.mock.calls.length).toBe(before)
    view.unmount()
    expect(disposer).toHaveBeenCalledTimes(1)
  })
})

describe('英文', () => {
  test('档位和句子有英文文案', async () => {
    await i18n.changeLanguage('en-US')
    try {
      rules.items = [rule({ level: 'deny', recipients: ['a@example.test'] })]
      mount()
      const sentence = await screen.findByTestId('standing-rule-sentence')
      expect(sentence.textContent).toContain('any of the 1 address below')
      expect(sentence.textContent).toContain('Do not do it')
    } finally {
      await i18n.changeLanguage('zh-CN')
    }
  })
})

function grant(patch: Partial<StandingTaskGrantDto> = {}): StandingTaskGrantDto {
  return {
    id: 7,
    session_id: 42,
    action_class: 'email.send.internal',
    recipients: ['a@example.test', '<b>x</b>@example.test'],
    source_tool_call_id: 'tc-1',
    created_at: 1_700_000_000_000,
    expires_at: 1_700_014_400_000,
    use_count: 2,
    last_used_at: null,
    revoked_at: null,
    ...patch
  }
}

describe('本任务内授权', () => {
  test('列出有效的授权：会话、收件人（原文字）、到期时刻、用过几次', async () => {
    grants = [grant()]
    mount()
    const block = await screen.findByTestId('standing-task-grants')
    await within(block).findByText('对话 42')
    expect(block.textContent).toContain('a@example.test')
    expect(block.textContent).toContain('<b>x</b>@example.test')
    expect(block.querySelector('b')).toBeNull()
    expect(block.textContent).toContain('已用 2 次')
    expect(block.textContent).toContain('到期')
  })

  test('没有授权时给一句说明', async () => {
    mount()
    const block = await screen.findByTestId('standing-task-grants')
    await within(block).findByText('没有有效的授权。')
  })

  test('撤销：调用撤销接口，列表里这一条消失', async () => {
    grants = [grant()]
    revokeStandingTaskGrant.mockImplementation(async (id: number) => {
      grants = grants.filter((g) => g.id !== id)
      return { grant: grant({ revoked_at: 1 }), cancelled_schedule_ids: [] }
    })
    mount()
    const block = await screen.findByTestId('standing-task-grants')
    fireEvent.click(await within(block).findByRole('button', { name: '撤销对话 42 的授权' }))
    await waitFor(() => expect(revokeStandingTaskGrant).toHaveBeenCalledWith(7))
    await waitFor(() => expect(within(block).queryByText('对话 42')).toBeNull())
  })

  test('撤销失败：提示失败，这一条还在', async () => {
    grants = [grant()]
    revokeStandingTaskGrant.mockRejectedValue(new Error('x'))
    mount()
    const block = await screen.findByTestId('standing-task-grants')
    fireEvent.click(await within(block).findByRole('button', { name: '撤销对话 42 的授权' }))
    await waitFor(() => expect(toastFailure).toHaveBeenCalled())
    expect(within(block).getByText('对话 42')).toBeTruthy()
  })
})
