// 本场景的假数据：全部虚构，只在本目录里用。
// 消息形状是 AI SDK 的 UIMessage：part 的 state 决定工具卡处在哪个阶段。

import type { FakeMessage } from './host'

export const USER_MSG: FakeMessage = {
  id: 'u1',
  role: 'user',
  parts: [{ type: 'text', text: '帮我查一下澜山物流去年的报价条款，再看看他们官网怎么写的。' }]
}

type Part = Record<string, unknown>

const SEARCH_INPUT = { query: '澜山物流 2025 报价条款' }
const FETCH_INPUT = { url: 'https://example.test/lanshan/pricing' }

/** 已批准、正在执行（没有结果） */
export function runningTool(name: string, id: string, input: Record<string, unknown>): Part {
  return {
    type: `tool-${name}`,
    toolCallId: id,
    state: 'approval-responded',
    input,
    approval: { id: `apr-${id}`, approved: true }
  }
}

/** 已批准、已有结果 */
export function doneTool(
  name: string,
  id: string,
  input: Record<string, unknown>,
  output: unknown = { ok: true }
): Part {
  return {
    type: `tool-${name}`,
    toolCallId: id,
    state: 'output-available',
    input,
    output,
    approval: { id: `apr-${id}`, approved: true }
  }
}

/** 等待批准 */
export function pendingTool(name: string, id: string, input: Record<string, unknown>): Part {
  return {
    type: `tool-${name}`,
    toolCallId: id,
    state: 'approval-requested',
    input,
    approval: { id: `apr-${id}` }
  }
}

/** 无需批准的读取类工具：执行中（没有结果） */
export function silentRunning(name: string, id: string, input: Record<string, unknown>): Part {
  return { type: `tool-${name}`, toolCallId: id, state: 'input-available', input }
}

/** 无需批准的读取类工具：已有结果 */
export function silentDone(
  name: string,
  id: string,
  input: Record<string, unknown>,
  output: unknown
): Part {
  return { type: `tool-${name}`, toolCallId: id, state: 'output-available', input, output }
}

export function reasoning(text: string, streaming: boolean): Part {
  return { type: 'reasoning', text, state: streaming ? 'streaming' : 'done' }
}

export function text(body: string, streaming = false): Part {
  return { type: 'text', text: body, state: streaming ? 'streaming' : 'done' }
}

export function assistant(id: string, parts: Part[]): FakeMessage {
  return { id, role: 'assistant', parts }
}

// ── 第 1 段：一个回合里的流光 ──────────────────────────────────────────

export const FLOW_STEPS = ['思考', '调用工具', '思考和工具并行', '写正文'] as const
export type FlowStep = 0 | 1 | 2 | 3

const THINK_TEXT =
  '**先查报价条款**\n澜山物流去年有两版报价单，先用全文搜索找到邮件，再去官网核对公开价目。'

export function flowMessages(step: number): FakeMessage[] {
  const parts: Part[] =
    step === 0
      ? [reasoning(THINK_TEXT, true)]
      : step === 1
        ? [
            reasoning(THINK_TEXT, false),
            runningTool('web_search', 't1', SEARCH_INPUT),
            runningTool('web_fetch', 't2', FETCH_INPUT)
          ]
        : step === 2
          ? [
              reasoning(THINK_TEXT, true),
              runningTool('web_search', 't1', SEARCH_INPUT),
              runningTool('web_fetch', 't2', FETCH_INPUT)
            ]
          : [
              reasoning(THINK_TEXT, false),
              doneTool('web_search', 't1', SEARCH_INPUT),
              doneTool('web_fetch', 't2', FETCH_INPUT),
              text('澜山物流去年两版报价单的差别主要在三处：燃油附加费、', true)
            ]
  return [USER_MSG, assistant('a1', parts)]
}

export const THINK_HEADING = '先查报价条款'

export { SEARCH_INPUT, FETCH_INPUT, THINK_TEXT }

// ── 第 3 段：审批牌堆 ──────────────────────────────────────────────────

export const DECK_ITEMS = [
  { id: 'd1', name: 'web_fetch', input: { url: 'https://example.test/lanshan/pricing' } },
  { id: 'd2', name: 'web_search', input: { query: '澜山物流 燃油附加费 公告' } },
  { id: 'd3', name: 'web_fetch', input: { url: 'https://example.test/lanshan/terms' } }
] as const

export type DeckState = Record<string, 'pending' | 'approved' | 'rejected'>

export const DECK_INITIAL: DeckState = { d1: 'pending', d2: 'pending', d3: 'pending' }

export function deckMessages(state: DeckState): FakeMessage[] {
  const parts = DECK_ITEMS.map((it) => {
    const s = state[it.id]
    if (s === 'approved') return doneTool(it.name, it.id, it.input)
    if (s === 'rejected')
      return {
        type: `tool-${it.name}`,
        toolCallId: it.id,
        state: 'output-denied',
        input: it.input,
        approval: { id: `apr-${it.id}`, approved: false, reason: '用户拒绝' }
      }
    return pendingTool(it.name, it.id, it.input)
  })
  return [USER_MSG, assistant('a1', parts)]
}

// ── 第 5 段：时间线收起 ────────────────────────────────────────────────

export const FOLD_STEPS = ['思考', '搜索邮件', '读取邮件', '回合结束'] as const

const MAIL_SEARCH_INPUT = { query: '澜山物流 报价单' }
const MAIL_GET_INPUT = { message_id: 'msg-2025-0314' }
const FOLD_THINK = '**先找报价单邮件**\n去年的报价单应该在三月前后，先全文搜索，再读最新一封。'

/** 三步过程，没有正文：回合结束时整块收起（正文开始时的收起走另一条路，两栏都立即收起） */
export function foldMessages(step: number): { messages: FakeMessage[]; running: boolean } {
  const parts: Part[] = []
  parts.push(reasoning(FOLD_THINK, step === 0))
  if (step >= 1)
    parts.push(
      step === 1
        ? silentRunning('email_search_fulltext', 'f1', MAIL_SEARCH_INPUT)
        : silentDone('email_search_fulltext', 'f1', MAIL_SEARCH_INPUT, { count: 4 })
    )
  if (step >= 2)
    parts.push(
      step === 2
        ? silentRunning('email_get', 'f2', MAIL_GET_INPUT)
        : silentDone('email_get', 'f2', MAIL_GET_INPUT, { ok: true })
    )
  return { messages: [USER_MSG, assistant('a1', parts)], running: step < 3 }
}

// ── 第 6 段：回答后的跟进建议 ──────────────────────────────────────────

export const SUGGEST_STEPS = ['写正文', '回合结束，建议出现'] as const

const SUGGEST_ANSWER =
  '去年两版报价单的差别在燃油附加费、最低起运量和付款周期。三月版按月结 30 天，九月版改成 45 天，其余条款一致。'
const SUGGEST_PROMPTS = [
  '把两版差别整理成一张表',
  '起草一封向澜山物流确认付款周期的邮件',
  '这些条款对应哪几个在途事项'
]

export function suggestMessages(step: number): { messages: FakeMessage[]; running: boolean } {
  const parts: Part[] =
    step === 0
      ? [text(SUGGEST_ANSWER.slice(0, 40), true)]
      : [
          text(SUGGEST_ANSWER),
          silentDone(
            'suggest_followups',
            's1',
            { prompts: SUGGEST_PROMPTS },
            { prompts: SUGGEST_PROMPTS }
          )
        ]
  return { messages: [USER_MSG, assistant('a1', parts)], running: step === 0 }
}
