// 阶段 1B 契约 6.5 — 行动项运行的步骤上报器；阶段 3 契约 5.2 — 加计划上报。
//
// handleAgentRun 只为 runKind 'matter_item_run' 且锚点完整的运行建一个，作为 onToolEvent 交给
// runHeadlessAgent。它把每次工具调用的开始和结束转成契约 6.3 的请求体，经本地令牌腿发给后端。
// `plan_update` 不生成调用行：执行成功后把整份计划排进同一条队列，报给后端的计划接口。
// `run_subtasks` 也不生成调用行（阶段 3 契约 7.6）：它的子循环的每次调用各自上报，带
// `parent_call_id` 和子任务的步骤编号。
//
// 🔴 旁路（安全线 S4）：onToolEvent 同步返回、从不抛错；请求在一条串行队列里发，失败、超时、
//    排队满被丢弃都只吞掉，每轮最多记一条调试日志，日志只写任务号和错误码。运行结束时不等队列排空。
// 🔴 不带工具返回内容（S3）：HeadlessToolEvent 的 end 本来就没有输出；请求体只有 6.3 列出的字段。
//    计划上报体只有 `plan_update` 入参里的目标、步骤编号、标题、状态和备注。
// 🔴 工作说明（S5）：只从白名单里那一个参数取，来自模型生成的参数、可能夹带邮件文字，只当纯文本：
//    去掉控制字符和双向文字控制符、折叠空白、截到 80 个字符。计划文字同样来自模型，这里只截长，
//    清洗在后端做（阶段 3 契约 S8）。

import { PLAN_UPDATE_TOOL_NAME } from '../shared/assistant/plan'
import type { HeadlessToolEvent } from './agentRun'
import type { AiGatewayConfig } from './config'
import type { DomainMatterPlanReport, DomainMatterStepReport } from './python/domainTypes'
import { RUN_SUBTASKS_TOOL_NAME } from './subtasks'
import { planUpdateSchema } from './tools/schemas'

/** 工作说明的白名单（Q8）：工具机器名 → 取哪一个字符串参数。只登记只读检索类工具的检索词；
 *  会写入、发送、改动数据的工具一律不登记。不在表里的工具不带 caption。 */
export const STEP_CAPTION_PARAMS: ReadonlyMap<string, string> = new Map([
  ['email_search_fulltext', 'query'],
  ['email_search_attachments', 'query'],
  ['library_search', 'q'],
  ['contact_search', 'query'],
  ['matter_find', 'q'],
  ['kos_query', 'query'],
  ['kos_search', 'query'],
  ['chat_session_search', 'query'],
  ['teams_search', 'query']
])

/** 阶段 3 契约 3.8 — 带副作用的工具，`src/matters/models.py::SIDE_EFFECT_TOOL_NAMES` 的镜像；
 *  tests/config/test_side_effect_tools_parity.py 对账两边。 */
export const SIDE_EFFECT_TOOL_NAMES = [
  'library_append',
  'computer_use_run',
  'email_draft_reply'
] as const

export const STEP_CAPTION_MAX_CHARS = 80
export const STEP_QUEUE_MAX_PENDING = 64
export const STEP_REPORT_TIMEOUT_MS = 2000

/** 阶段 3 契约 5.2 计划上报体各字段的截长（按码点，同后端的口径）。 */
export const PLAN_GOAL_MAX_CHARS = 2000
export const PLAN_STEP_KEY_MAX_CHARS = 200
export const PLAN_STEP_TITLE_MAX_CHARS = 1000
export const PLAN_STEP_NOTE_MAX_CHARS = 4000

/** 契约 6.3 的 call_id 字符集；不合规的调用不上报。 */
const CALL_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/

const SIDE_EFFECT_TOOLS: ReadonlySet<string> = new Set(SIDE_EFFECT_TOOL_NAMES)

function isControl(code: number): boolean {
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f)
}

function isBidiControl(code: number): boolean {
  return (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)
}

/** 按码点截断，不切开代理对。 */
function clip(text: string, max: number): string {
  const chars = Array.from(text)
  return chars.length <= max ? text : chars.slice(0, max).join('')
}

/** 按白名单取工作说明并清洗。取不到、取到的不是字符串或清洗后为空 → undefined。 */
export function stepCaption(toolName: string, input: unknown): string | undefined {
  const param = STEP_CAPTION_PARAMS.get(toolName)
  if (param === undefined || input == null || typeof input !== 'object') return undefined
  const raw = (input as Record<string, unknown>)[param]
  if (typeof raw !== 'string') return undefined
  let cleaned = ''
  for (const ch of raw) {
    const code = ch.codePointAt(0) as number
    if (isBidiControl(code)) continue
    cleaned += isControl(code) ? ' ' : ch
  }
  // 按码点截断，不切开代理对；后端按同样的口径再截一次。
  const chars = Array.from(cleaned.replace(/\s+/g, ' ').trim())
  if (chars.length === 0) return undefined
  return chars.slice(0, STEP_CAPTION_MAX_CHARS).join('')
}

/** `computer_use_run` 的实时观看表面：入参 `target_hint` 是 browser 时为 browser，否则 computer。 */
function liveSurface(input: unknown): 'browser' | 'computer' {
  const hint =
    input != null && typeof input === 'object'
      ? (input as Record<string, unknown>).target_hint
      : undefined
  return hint === 'browser' ? 'browser' : 'computer'
}

/** 把 `plan_update` 的入参按工具自己的模式再解析一次，转成计划上报体。解析失败 → null。 */
function planReportOf(jobId: number, input: unknown): DomainMatterPlanReport | null {
  const parsed = planUpdateSchema.safeParse(input)
  if (!parsed.success) return null
  return {
    job_id: jobId,
    goal: clip(parsed.data.goal, PLAN_GOAL_MAX_CHARS),
    steps: parsed.data.steps.map((step) => ({
      key: clip(step.id, PLAN_STEP_KEY_MAX_CHARS),
      title: clip(step.title, PLAN_STEP_TITLE_MAX_CHARS),
      status: step.status,
      ...(step.note ? { note: clip(step.note, PLAN_STEP_NOTE_MAX_CHARS) } : {})
    }))
  }
}

/** 当前步骤键：第一个进行中的；没有就第一个未开始的；再没有就最后一个；计划为空时为空。 */
function currentStepKeyOf(plan: DomainMatterPlanReport): string | undefined {
  const steps = plan.steps
  return (
    steps.find((s) => s.status === 'in_progress')?.key ??
    steps.find((s) => s.status === 'pending')?.key ??
    steps[steps.length - 1]?.key
  )
}

function errorCodeOf(err: unknown): string {
  const code = (err as { code?: unknown } | null | undefined)?.code
  if (typeof code === 'string') return code
  return err instanceof Error ? err.name : ''
}

export interface StepReporterOpts {
  publicId: string
  dispatchId: number
  jobId: number
  report: NonNullable<AiGatewayConfig['reportMatterStep']>
  /** 阶段 3 契约 5.2 — 计划上报钩子。缺省时计划不上报，`plan_update` 仍不生成调用行。 */
  reportPlan?: AiGatewayConfig['reportMatterPlan']
  /** 本轮的合并中止信号。已触发时，带副作用工具的失败结束不上报。 */
  abortSignal?: AbortSignal
}

/** 为一轮行动项运行建上报器，返回交给 runHeadlessAgent 的 onToolEvent。 */
export function createStepReporter(opts: StepReporterOpts): (e: HeadlessToolEvent) => void {
  const calls = new Map<string, { t0: number; toolName: string }>()
  const planInputs = new Map<string, unknown>()
  const subtaskCalls = new Set<string>()
  let currentStepKey: string | undefined
  const pending: Array<(signal: AbortSignal) => Promise<unknown>> = []
  let draining = false
  let logged = false

  const note = (reason: string, err?: unknown): void => {
    if (logged) return
    logged = true
    // 只写任务号和错误码：后端的报错文字可能回显请求体里的模型文字（安全线 S9）。
    console.debug(
      `[ai-gateway] matter step report ${reason} (job ${opts.jobId}; later failures this run are silent)`,
      err === undefined ? '' : errorCodeOf(err)
    )
  }

  const sendOne = async (send: (signal: AbortSignal) => Promise<unknown>): Promise<void> => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    // 自己计时而不只靠 signal：钩子不理会中止、永不返回时，队列也要在 2 秒后继续。
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(Object.assign(new Error('timeout'), { code: 'E_TIMEOUT' }))
      }, STEP_REPORT_TIMEOUT_MS)
    })
    try {
      await Promise.race([send(controller.signal), timeout])
    } finally {
      clearTimeout(timer)
    }
  }

  const drain = async (): Promise<void> => {
    draining = true
    while (pending.length > 0) {
      const send = pending.shift() as (signal: AbortSignal) => Promise<unknown>
      try {
        await sendOne(send)
      } catch (err) {
        note('failed', err)
      }
    }
    draining = false
  }

  const enqueue = (send: (signal: AbortSignal) => Promise<unknown>): void => {
    if (pending.length >= STEP_QUEUE_MAX_PENDING) {
      note('dropped: queue full')
      return
    }
    pending.push(send)
    if (!draining) void drain()
  }

  const enqueueStep = (body: DomainMatterStepReport): void =>
    enqueue((signal) => opts.report(opts.publicId, opts.dispatchId, body, signal))

  const onPlanEnd = (input: unknown): void => {
    const plan = planReportOf(opts.jobId, input)
    if (plan === null) return
    currentStepKey = currentStepKeyOf(plan)
    const reportPlan = opts.reportPlan
    if (reportPlan) enqueue((signal) => reportPlan(opts.publicId, opts.dispatchId, plan, signal))
  }

  return (e) => {
    try {
      // plan_update 不是一步：开始只记入参，成功结束才报计划。调用编号只在内存里配对起止。
      if (e.phase === 'start' && e.toolName === PLAN_UPDATE_TOOL_NAME) {
        planInputs.set(e.callId, e.input)
        return
      }
      if (e.phase === 'end' && planInputs.has(e.callId)) {
        const input = planInputs.get(e.callId)
        planInputs.delete(e.callId)
        if (e.ok) onPlanEnd(input)
        return
      }
      if (e.phase === 'start' && e.toolName === RUN_SUBTASKS_TOOL_NAME) {
        subtaskCalls.add(e.callId)
        return
      }
      if (e.phase === 'end' && subtaskCalls.delete(e.callId)) return
      if (!CALL_ID_RE.test(e.callId)) return
      if (e.phase === 'start') {
        calls.set(e.callId, { t0: performance.now(), toolName: e.toolName })
        const caption = stepCaption(e.toolName, e.input)
        // 子循环的调用归到自己子任务的步骤；其余调用归到当前步骤。
        const planStepKey = e.planStepKey ?? currentStepKey
        enqueueStep({
          job_id: opts.jobId,
          phase: 'start',
          call_id: e.callId,
          tool_name: e.toolName,
          ...(caption !== undefined ? { caption } : {}),
          ...(planStepKey !== undefined ? { plan_step_key: planStepKey } : {}),
          ...(e.parentCallId !== undefined && CALL_ID_RE.test(e.parentCallId)
            ? { parent_call_id: e.parentCallId }
            : {}),
          ...(e.toolName === 'computer_use_run' ? { live: liveSurface(e.input) } : {})
        })
        return
      }
      const call = calls.get(e.callId)
      calls.delete(e.callId)
      // 中止时这次调用到底写没写成，Gateway 不知道：不报失败结束，调用行留在 running，
      // 由后端归「结果未知」（阶段 3 契约 5.2）。中止前的失败、任何时候的成功都照常报。
      if (!e.ok && call && SIDE_EFFECT_TOOLS.has(call.toolName) && opts.abortSignal?.aborted) {
        return
      }
      enqueueStep({
        job_id: opts.jobId,
        phase: 'end',
        call_id: e.callId,
        ok: e.ok,
        ...(call !== undefined
          ? { duration_ms: Math.max(0, Math.round(performance.now() - call.t0)) }
          : {})
      })
    } catch (err) {
      note('skipped', err)
    }
  }
}
