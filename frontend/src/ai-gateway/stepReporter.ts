// 阶段 1B 契约 6.5 — 行动项运行的步骤上报器。
//
// handleAgentRun 只为 runKind 'matter_item_run' 且锚点完整的运行建一个，作为 onToolEvent 交给
// runHeadlessAgent。它把每次工具调用的开始和结束转成契约 6.3 的请求体，经本地令牌腿发给后端。
//
// 🔴 旁路（安全线 S4）：onToolEvent 同步返回、从不抛错；请求在一条串行队列里发，失败、超时、
//    排队满被丢弃都只吞掉，每轮最多记一条调试日志。运行结束时不等队列排空。
// 🔴 不带工具返回内容（S3）：HeadlessToolEvent 的 end 本来就没有输出；请求体只有 6.3 列出的字段。
// 🔴 工作说明（S5）：只从白名单里那一个参数取，来自模型生成的参数、可能夹带邮件文字，只当纯文本：
//    去掉控制字符和双向文字控制符、折叠空白、截到 80 个字符。

import type { HeadlessToolEvent } from './agentRun'
import type { AiGatewayConfig } from './config'
import type { DomainMatterStepReport } from './python/domainTypes'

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

export const STEP_CAPTION_MAX_CHARS = 80
export const STEP_QUEUE_MAX_PENDING = 64
export const STEP_REPORT_TIMEOUT_MS = 2000

/** 契约 6.3 的 call_id 字符集；不合规的调用不上报。 */
const CALL_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/

function isControl(code: number): boolean {
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f)
}

function isBidiControl(code: number): boolean {
  return (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)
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

export interface StepReporterOpts {
  publicId: string
  dispatchId: number
  jobId: number
  report: NonNullable<AiGatewayConfig['reportMatterStep']>
}

/** 为一轮行动项运行建上报器，返回交给 runHeadlessAgent 的 onToolEvent。 */
export function createStepReporter(opts: StepReporterOpts): (e: HeadlessToolEvent) => void {
  const startedAt = new Map<string, number>()
  const pending: DomainMatterStepReport[] = []
  let draining = false
  let logged = false

  const note = (reason: string, err?: unknown): void => {
    if (logged) return
    logged = true
    console.debug(
      `[ai-gateway] matter step report ${reason} (job ${opts.jobId}; later failures this run are silent)`,
      err instanceof Error ? err.message : (err ?? '')
    )
  }

  const sendOne = async (body: DomainMatterStepReport): Promise<void> => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    // 自己计时而不只靠 signal：钩子不理会中止、永不返回时，队列也要在 2 秒后继续。
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(new Error('timeout'))
      }, STEP_REPORT_TIMEOUT_MS)
    })
    try {
      await Promise.race([
        opts.report(opts.publicId, opts.dispatchId, body, controller.signal),
        timeout
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  const drain = async (): Promise<void> => {
    draining = true
    while (pending.length > 0) {
      const body = pending.shift() as DomainMatterStepReport
      try {
        await sendOne(body)
      } catch (err) {
        note('failed', err)
      }
    }
    draining = false
  }

  const enqueue = (body: DomainMatterStepReport): void => {
    if (pending.length >= STEP_QUEUE_MAX_PENDING) {
      note('dropped: queue full')
      return
    }
    pending.push(body)
    if (!draining) void drain()
  }

  return (e) => {
    try {
      if (!CALL_ID_RE.test(e.callId)) return
      if (e.phase === 'start') {
        startedAt.set(e.callId, performance.now())
        const caption = stepCaption(e.toolName, e.input)
        enqueue({
          job_id: opts.jobId,
          phase: 'start',
          call_id: e.callId,
          tool_name: e.toolName,
          ...(caption !== undefined ? { caption } : {})
        })
        return
      }
      const t0 = startedAt.get(e.callId)
      startedAt.delete(e.callId)
      enqueue({
        job_id: opts.jobId,
        phase: 'end',
        call_id: e.callId,
        ok: e.ok,
        ...(t0 !== undefined
          ? { duration_ms: Math.max(0, Math.round(performance.now() - t0)) }
          : {})
      })
    } catch (err) {
      note('skipped', err)
    }
  }
}
