// @vitest-environment happy-dom
//
// 阶段 4 P4-6 — 审批卡上的「以后这类……」面板。直接渲染组件，预览和新建接口用桩：
//   1. 入口：只在人批准或拒绝之后、且工具会去问规则时出现。
//   2. 选项只来自预览回答（两档出两档、四档出四档、预览失败不出选项、没有动作类别说明不适用）。
//   3. 那句话只由固定文案和结构化字段拼出；收件人以文本节点显示；请求体只有结构化字段。
//   4. 建立：请求体、成功后的入口状态、四种错误码的本地化说明、网络失败可重试。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const api = vi.hoisted(() => ({
  previewStandingRule: vi.fn(),
  createStandingRule: vi.fn(),
  getProactiveSettings: vi.fn()
}))
vi.mock('@shared/api/standingRules', () => ({
  previewStandingRule: api.previewStandingRule,
  createStandingRule: api.createStandingRule
}))
vi.mock('@shared/api/assistant', () => ({ getProactiveSettings: api.getProactiveSettings }))

import i18n from '@shared/i18n'
import {
  RuleFromCardSheet,
  type RuleFromCardSheetProps
} from '@shared/assistant/rules/RuleFromCardSheet'
import { ruleSentence } from '@shared/assistant/rules/ruleSentence'

await i18n.changeLanguage('zh-CN')

const GLOBAL_SCOPE = {
  scope_kind: 'global',
  scope_matter_id: null,
  scope_matter_public_id: null,
  scope_agent_id: null
}
const MATTER_SCOPE = {
  scope_kind: 'matter',
  scope_matter_id: 7,
  scope_matter_public_id: 'mt_7',
  scope_agent_id: null
}

function preview(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    action_class: 'email.send.internal',
    levels: ['deny', 'ask'],
    scopes: [GLOBAL_SCOPE],
    suggested_recipients: ['a@example.test', 'b@example.test'],
    floors: ['not_owner_present', 'external_content'],
    ...over
  }
}

function renderSheet(over: Partial<RuleFromCardSheetProps> = {}): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(
    <QueryClientProvider client={qc}>
      <RuleFromCardSheet
        toolName="email_prepare_send"
        toolCallId="call-1"
        decision="approved"
        recipients={['a@example.test', 'b@example.test']}
        {...over}
      />
    </QueryClientProvider>
  )
}

async function openSheet(): Promise<void> {
  fireEvent.click(screen.getByTestId('rule-from-card-entry'))
  await screen.findByTestId('rule-from-card-sheet')
}

const radioNames = (group: string): string[] =>
  within(screen.getByRole('radiogroup', { name: group }))
    .getAllByRole('radio')
    .map((r) => r.closest('label')?.textContent ?? '')

beforeEach(() => {
  api.previewStandingRule.mockResolvedValue(preview())
  api.createStandingRule.mockResolvedValue({ id: 1 })
  api.getProactiveSettings.mockResolvedValue({ rule_send_window_seconds: 90 })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('入口', () => {
  test('批准后出现，拒绝后也出现', () => {
    renderSheet({ decision: 'approved' })
    expect(screen.getByTestId('rule-from-card-entry').textContent).toBe('以后这类……')
    cleanup()
    renderSheet({ decision: 'rejected' })
    expect(screen.getByTestId('rule-from-card-entry')).toBeTruthy()
  })

  test('卡还在等人决定（decision 为空）时没有入口，也不调预览', () => {
    renderSheet({ decision: null })
    expect(screen.queryByTestId('rule-from-card-entry')).toBeNull()
    expect(api.previewStandingRule).not.toHaveBeenCalled()
  })

  test('工具不在会去问规则的七个里时没有入口', () => {
    renderSheet({ toolName: 'run_command' })
    expect(screen.queryByTestId('rule-from-card-entry')).toBeNull()
  })

  test('没有点开之前不发任何请求', () => {
    renderSheet()
    expect(api.previewStandingRule).not.toHaveBeenCalled()
  })
})

describe('选项只来自预览', () => {
  test('预览只回两档时只出这两档', async () => {
    renderSheet()
    await openSheet()
    await waitFor(() => expect(screen.getByRole('radiogroup', { name: '处理方式' })).toBeTruthy())
    expect(radioNames('处理方式')).toEqual(['不做', '先问我'])
  })

  test('预览回四档时出四档，用契约原词', async () => {
    api.previewStandingRule.mockResolvedValue(
      preview({ levels: ['deny', 'ask', 'allow', 'allow_if'] })
    )
    renderSheet()
    await openSheet()
    await waitFor(() => expect(screen.getByRole('radiogroup', { name: '处理方式' })).toBeTruthy())
    expect(radioNames('处理方式')).toEqual(['不做', '先问我', '不问直接做', '通常不问'])
  })

  test('预览失败：一句说明，没有任何可选项，可以重试', async () => {
    api.previewStandingRule.mockRejectedValueOnce(new Error('E_INTERNAL raw backend text'))
    renderSheet()
    await openSheet()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('暂时读不到可选项，稍后再试。')
    expect(screen.queryAllByRole('radio')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: '建立' })).toBeNull()
    expect(document.body.textContent).not.toContain('raw backend text')
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    await waitFor(() => expect(screen.getByRole('radiogroup', { name: '处理方式' })).toBeTruthy())
  })

  test('预览没有动作类别（电脑操作停在提交前）时说明不适用，没有选项', async () => {
    api.previewStandingRule.mockResolvedValue(preview({ action_class: '', levels: [] }))
    renderSheet({ toolName: 'computer_use_run', recipients: undefined })
    await openSheet()
    expect((await screen.findByTestId('rule-from-card-not-applicable')).textContent).toBe(
      '这一类操作不支持建立规则。'
    )
    expect(screen.queryAllByRole('radio')).toHaveLength(0)
  })

  test('范围选项来自预览：多个范围时按预览列出', async () => {
    api.previewStandingRule.mockResolvedValue(preview({ scopes: [GLOBAL_SCOPE, MATTER_SCOPE] }))
    renderSheet({ sessionId: 3 })
    await openSheet()
    await waitFor(() => expect(screen.getByRole('radiogroup', { name: '适用范围' })).toBeTruthy())
    expect(radioNames('适用范围')).toEqual(['所有对话', '当前对话所在的事项'])
  })

  test('放行档只留全局范围', async () => {
    api.previewStandingRule.mockResolvedValue(
      preview({ levels: ['deny', 'allow'], scopes: [GLOBAL_SCOPE, MATTER_SCOPE] })
    )
    renderSheet({ sessionId: 3 })
    await openSheet()
    await screen.findByRole('radiogroup', { name: '处理方式' })
    fireEvent.click(screen.getByRole('radio', { name: '不问直接做' }))
    expect(screen.queryByRole('radiogroup', { name: '适用范围' })).toBeNull()
  })
})

describe('请求只带结构化字段', () => {
  test('预览请求：工具名、收件人、会话编号、助手编号，别的都没有', async () => {
    renderSheet({ sessionId: 12, agentId: 'agent-x' })
    await openSheet()
    await waitFor(() => expect(api.previewStandingRule).toHaveBeenCalled())
    expect(api.previewStandingRule).toHaveBeenCalledWith({
      tool_name: 'email_prepare_send',
      recipients: ['a@example.test', 'b@example.test'],
      session_id: 12,
      agent_id: 'agent-x'
    })
  })

  test('没有收件人和会话时请求里不带这些键', async () => {
    api.previewStandingRule.mockResolvedValue(
      preview({ action_class: 'teams.send', suggested_recipients: [] })
    )
    renderSheet({ toolName: 'teams_prepare_send', recipients: undefined })
    await openSheet()
    await waitFor(() => expect(api.previewStandingRule).toHaveBeenCalled())
    expect(api.previewStandingRule.mock.calls[0]![0]).toEqual({ tool_name: 'teams_prepare_send' })
  })

  test('新建请求：结构化字段加 created_via 和调用编号，没有主题、正文、说明文字', async () => {
    renderSheet()
    await openSheet()
    fireEvent.click(await screen.findByRole('radio', { name: '先问我' }))
    fireEvent.click(screen.getByRole('button', { name: '建立' }))
    await waitFor(() => expect(api.createStandingRule).toHaveBeenCalled())
    expect(api.createStandingRule.mock.calls[0]![0]).toEqual({
      action_class: 'email.send.internal',
      level: 'ask',
      scope_kind: 'global',
      scope_matter_id: null,
      scope_agent_id: null,
      recipients: ['a@example.test', 'b@example.test'],
      created_via: 'approval_card',
      created_ref: 'call-1'
    })
  })
})

describe('那句话没有模型写的文字', () => {
  test('收件人带 <a href> 和 ** 时按原文字显示，不成为链接或加粗', async () => {
    const hostile = ['<a href="https://evil.test">点我</a>@example.test', '**bold**@example.test']
    api.previewStandingRule.mockResolvedValue(preview({ suggested_recipients: hostile }))
    renderSheet({ recipients: hostile })
    await openSheet()
    fireEvent.click(await screen.findByRole('radio', { name: '先问我' }))
    const list = screen.getByRole('list', { name: '地址清单' })
    const items = within(list).getAllByRole('listitem')
    expect(items.map((li) => li.textContent)).toEqual(hostile)
    expect(list.querySelector('a')).toBeNull()
    expect(list.querySelector('strong, b')).toBeNull()
    expect(screen.getByTestId('rule-from-card-sentence').querySelector('a')).toBeNull()
  })

  test('句子只含固定文案和个数，不含地址原文', async () => {
    renderSheet()
    await openSheet()
    fireEvent.click(await screen.findByRole('radio', { name: '不做' }))
    const sentence = screen.getByTestId('rule-from-card-sentence').querySelector('p')!.textContent
    expect(sentence).toBe('以后发信给内部收件人时，收件人里有下面 2 个地址中的任何一个，就不做。')
  })

  test('「不做」「先问我」的收件人含义是任一；「先问我」写明完全授权打开时不生效', async () => {
    renderSheet()
    await openSheet()
    fireEvent.click(await screen.findByRole('radio', { name: '先问我' }))
    const box = screen.getByTestId('rule-from-card-sentence')
    expect(box.textContent).toContain('任何一个')
    expect(box.textContent).not.toContain('全部收件人')
    expect(box.textContent).toContain('完全授权打开时不生效')
    fireEvent.click(screen.getByRole('radio', { name: '不做' }))
    expect(screen.getByTestId('rule-from-card-sentence').textContent).not.toContain(
      '完全授权打开时不生效'
    )
  })

  test('不限收件人时，邮件类的句子写「任何一个属于这一类的地址」', async () => {
    renderSheet()
    await openSheet()
    fireEvent.click(await screen.findByRole('radio', { name: '先问我' }))
    fireEvent.click(screen.getByRole('radio', { name: '不限收件人' }))
    const box = screen.getByTestId('rule-from-card-sentence')
    expect(box.querySelector('p')!.textContent).toBe(
      '以后发信给内部收件人时（收件人里有任何一个属于这一类的地址），先问我。'
    )
    expect(within(box).queryByRole('list', { name: '地址清单' })).toBeNull()
  })

  test('非邮件类没有收件人部分', async () => {
    api.previewStandingRule.mockResolvedValue(
      preview({ action_class: 'calendar.delete', suggested_recipients: [] })
    )
    renderSheet({ toolName: 'calendar_event_delete', recipients: undefined })
    await openSheet()
    fireEvent.click(await screen.findByRole('radio', { name: '不做' }))
    expect(screen.queryByRole('radiogroup', { name: '收件人' })).toBeNull()
    expect(screen.getByTestId('rule-from-card-sentence').textContent).toBe(
      '以后删除会议时，一律不做。'
    )
  })
})

describe('放行档的句子', () => {
  beforeEach(() => {
    api.previewStandingRule.mockResolvedValue(
      preview({ levels: ['deny', 'ask', 'allow', 'allow_if'] })
    )
  })

  test('「不问直接做」写明全部收件人、等待秒数、可撤回和仍会询问的情形', async () => {
    renderSheet()
    await openSheet()
    fireEvent.click(await screen.findByRole('radio', { name: '不问直接做' }))
    await waitFor(() =>
      expect(screen.getByTestId('rule-from-card-sentence').textContent).toContain('等 90 秒')
    )
    const box = screen.getByTestId('rule-from-card-sentence')
    expect(box.querySelector('p')!.textContent).toBe(
      '以后在手动对话里发信给内部收件人，全部收件人都在下面 2 个地址里时，不再询问；发出前等 90 秒，可撤回。'
    )
    expect(box.textContent).toContain('出现下列情形时仍会询问：')
    expect(box.textContent).toContain('不是在手动对话里')
    expect(box.textContent).toContain(
      '这个对话里读过邮件、Teams、网页或资料，提及过邮件，或开着记忆'
    )
    expect(box.textContent).not.toContain('任何一个')
  })

  test('读不到发出前等待秒数时用不带数字的说法', async () => {
    api.getProactiveSettings.mockRejectedValue(new Error('down'))
    renderSheet()
    await openSheet()
    fireEvent.click(await screen.findByRole('radio', { name: '不问直接做' }))
    expect(screen.getByTestId('rule-from-card-sentence').textContent).toContain(
      '发出前会先等一会儿，可撤回'
    )
  })

  test('硬性清单只显示预览回答里有的情形', async () => {
    api.previewStandingRule.mockResolvedValue(
      preview({ levels: ['allow'], floors: ['release_rate'] })
    )
    renderSheet()
    await openSheet()
    fireEvent.click(await screen.findByRole('radio', { name: '不问直接做' }))
    const box = screen.getByTestId('rule-from-card-sentence')
    expect(
      within(box)
        .getAllByRole('listitem')
        .map((li) => li.textContent)
    ).toContain('一小时内放行次数超限')
    expect(box.textContent).not.toContain('不是在手动对话里')
  })

  test('「通常不问」固定限定收件人：没有「不限收件人」选项，没有清单时拦住', async () => {
    renderSheet()
    await openSheet()
    fireEvent.click(await screen.findByRole('radio', { name: '通常不问' }))
    expect(screen.queryByRole('radiogroup', { name: '收件人' })).toBeNull()
    expect(screen.getByTestId('rule-from-card-sentence').textContent).toContain('通常不再询问')
    expect((screen.getByRole('button', { name: '建立' }) as HTMLButtonElement).disabled).toBe(false)
  })

  test('先选了「不限收件人」再改选「通常不问」：仍然限定收件人', async () => {
    renderSheet()
    await openSheet()
    fireEvent.click(await screen.findByRole('radio', { name: '先问我' }))
    fireEvent.click(screen.getByRole('radio', { name: '不限收件人' }))
    fireEvent.click(screen.getByRole('radio', { name: '通常不问' }))
    expect(screen.getByRole('list', { name: '地址清单' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '建立' }))
    await waitFor(() => expect(api.createStandingRule).toHaveBeenCalled())
    expect(api.createStandingRule.mock.calls[0]![0]).toMatchObject({
      level: 'allow_if',
      recipients: ['a@example.test', 'b@example.test']
    })
  })

  test('「通常不问」在没有可用地址时不能建立', async () => {
    api.previewStandingRule.mockResolvedValue(
      preview({ levels: ['allow_if'], suggested_recipients: [] })
    )
    renderSheet({ recipients: [] })
    await openSheet()
    fireEvent.click(await screen.findByRole('radio', { name: '通常不问' }))
    expect(screen.getByRole('alert').textContent).toContain('必须限定收件人')
    expect((screen.getByRole('button', { name: '建立' }) as HTMLButtonElement).disabled).toBe(true)
  })

  test('放行档建立：范围固定全局、清单随请求', async () => {
    api.previewStandingRule.mockResolvedValue(
      preview({ levels: ['allow_if'], scopes: [GLOBAL_SCOPE, MATTER_SCOPE] })
    )
    renderSheet({ sessionId: 3 })
    await openSheet()
    fireEvent.click(await screen.findByRole('radio', { name: '通常不问' }))
    fireEvent.click(screen.getByRole('button', { name: '建立' }))
    await waitFor(() => expect(api.createStandingRule).toHaveBeenCalled())
    expect(api.createStandingRule.mock.calls[0]![0]).toMatchObject({
      level: 'allow_if',
      scope_kind: 'global',
      recipients: ['a@example.test', 'b@example.test']
    })
  })
})

describe('建立', () => {
  test('选「不限收件人」建立：请求里没有收件人清单', async () => {
    renderSheet()
    await openSheet()
    fireEvent.click(await screen.findByRole('radio', { name: '先问我' }))
    fireEvent.click(screen.getByRole('radio', { name: '不限收件人' }))
    fireEvent.click(screen.getByRole('button', { name: '建立' }))
    await waitFor(() => expect(api.createStandingRule).toHaveBeenCalled())
    expect(api.createStandingRule.mock.calls[0]![0]).toMatchObject({ recipients: null })
  })

  test('选范围「当前对话所在的事项」建立：请求带事项编号', async () => {
    api.previewStandingRule.mockResolvedValue(preview({ scopes: [GLOBAL_SCOPE, MATTER_SCOPE] }))
    renderSheet({ sessionId: 3 })
    await openSheet()
    fireEvent.click(await screen.findByRole('radio', { name: '不做' }))
    fireEvent.click(screen.getByRole('radio', { name: '当前对话所在的事项' }))
    fireEvent.click(screen.getByRole('button', { name: '建立' }))
    await waitFor(() => expect(api.createStandingRule).toHaveBeenCalled())
    expect(api.createStandingRule.mock.calls[0]![0]).toMatchObject({
      scope_kind: 'matter',
      scope_matter_id: 7
    })
  })

  test('没选档位时不能建立', async () => {
    renderSheet()
    await openSheet()
    await screen.findByRole('radiogroup', { name: '处理方式' })
    expect((screen.getByRole('button', { name: '建立' }) as HTMLButtonElement).disabled).toBe(true)
  })

  test('成功后面板关闭，入口换成「已建立规则」和撤销位置', async () => {
    renderSheet()
    await openSheet()
    fireEvent.click(await screen.findByRole('radio', { name: '不做' }))
    fireEvent.click(screen.getByRole('button', { name: '建立' }))
    const done = await screen.findByTestId('rule-from-card-created')
    expect(done.textContent).toContain('已建立规则')
    expect(done.textContent).toContain('设置的「对外动作的规则」')
    expect(screen.queryByTestId('rule-from-card-entry')).toBeNull()
    expect(screen.queryByTestId('rule-from-card-sheet')).toBeNull()
  })

  test.each([
    ['E_RULE_DUPLICATE', '已经有一条一样的规则。'],
    ['E_RULE_LIMIT', '规则数量已达上限，请先在设置里撤销不用的规则。'],
    ['E_RULE_LEVEL_NOT_ALLOWED', '这一档暂时不能选。'],
    ['E_INVALID_ARG', '这条规则的内容没有通过校验，请调整后重试。']
  ])('%s 显示本地化说明，不显示后端原文', async (code, text) => {
    api.createStandingRule.mockRejectedValueOnce(
      Object.assign(new Error('backend raw english message'), { code })
    )
    renderSheet()
    await openSheet()
    fireEvent.click(await screen.findByRole('radio', { name: '不做' }))
    fireEvent.click(screen.getByRole('button', { name: '建立' }))
    expect((await screen.findByTestId('rule-from-card-error')).textContent).toBe(text)
    expect(document.body.textContent).not.toContain('backend raw english message')
    expect(screen.queryByTestId('rule-from-card-created')).toBeNull()
  })

  test('网络失败显示通用说明，面板留着，可以重试成功', async () => {
    api.createStandingRule.mockRejectedValueOnce(
      Object.assign(new Error('fetch failed'), { code: 'E_NETWORK' })
    )
    renderSheet()
    await openSheet()
    fireEvent.click(await screen.findByRole('radio', { name: '不做' }))
    fireEvent.click(screen.getByRole('button', { name: '建立' }))
    expect((await screen.findByTestId('rule-from-card-error')).textContent).toBe(
      '没有建立成功，可以重试。'
    )
    fireEvent.click(screen.getByRole('button', { name: '建立' }))
    await screen.findByTestId('rule-from-card-created')
    expect(api.createStandingRule).toHaveBeenCalledTimes(2)
  })
})

describe('键盘和焦点', () => {
  test('Esc 关闭面板，焦点回到入口', async () => {
    renderSheet()
    const entry = screen.getByTestId('rule-from-card-entry')
    entry.focus()
    fireEvent.click(entry)
    const sheet = await screen.findByTestId('rule-from-card-sheet')
    fireEvent.keyDown(sheet, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('rule-from-card-sheet')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(entry))
  })

  test('取消按钮关闭面板，焦点回到入口', async () => {
    renderSheet()
    const entry = screen.getByTestId('rule-from-card-entry')
    entry.focus()
    fireEvent.click(entry)
    await screen.findByRole('radiogroup', { name: '处理方式' })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByTestId('rule-from-card-sheet')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(entry))
  })

  test('面板打开时有对话框角色和标题', async () => {
    renderSheet()
    await openSheet()
    expect(screen.getByRole('dialog', { name: '以后这类……' })).toBeTruthy()
  })
})

describe('英文文案', () => {
  test('英文下入口、档位和句子都有文案，没有漏掉的键', async () => {
    await i18n.changeLanguage('en-US')
    try {
      api.previewStandingRule.mockResolvedValue(
        preview({ levels: ['deny', 'ask', 'allow', 'allow_if'] })
      )
      renderSheet()
      expect(screen.getByTestId('rule-from-card-entry').textContent).toBe(
        'From now on, for this kind…'
      )
      await openSheet()
      await screen.findByRole('radiogroup', { name: 'Handling' })
      for (const name of ['Never do', 'Ask me first', 'Do without asking', 'Usually do not ask']) {
        fireEvent.click(screen.getByRole('radio', { name }))
        const text = screen.getByTestId('rule-from-card-sentence').textContent ?? ''
        expect(text).not.toMatch(/chat\.standingRules|\{|\}/)
        expect(text).toContain('2 addresses')
      }
    } finally {
      await i18n.changeLanguage('zh-CN')
    }
  })
})

describe('ruleSentence', () => {
  test('不存在的组合返回空串：「通常不问」不限收件人', () => {
    expect(
      ruleSentence(i18n.t, {
        actionClass: 'email.send.internal',
        level: 'allow_if',
        recipientMode: 'all',
        recipientCount: 0,
        waitSeconds: 60
      })
    ).toBe('')
  })
})
