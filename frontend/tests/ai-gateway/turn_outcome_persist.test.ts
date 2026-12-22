// issues #77 / #82 — a finished chat turn records HOW it ended instead of a blanket 'complete':
//   #77 an upstream error that arrives INSIDE an HTTP-200 stream (`{"type":"error"}`) used to
//       persist status='complete' with no error_message and no trace in the message;
//   #82 a turn that ran tools / reasoning and never wrote a text part persisted the same way.
// Pure-Node, same harness as length_finish_warning.test.ts (real streamText through
// startAiGatewayServer + MockLanguageModelV3 — no real provider call).

import { afterEach, describe, expect, test, vi } from 'vitest'
import { simulateReadableStream, tool } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { z } from 'zod'

import { startAiGatewayServer, type AiGatewayHandle } from '../../src/ai-gateway/server'
import {
  EMPTY_REPLY_ERROR_CODE,
  EMPTY_REPLY_NOTICE_TEXT,
  STREAM_ERROR_NOTICE_PREFIX,
  classifyTurnOutcome,
  noteStreamError,
  streamErrorOf
} from '../../src/ai-gateway/chatRunPersist'
import type { PersistTurnInput } from '../../src/ai-gateway/config'
import type { MailAgentUIMessage } from '../../src/shared/assistant/uiMessage'
import { extractTextFromUIMessage } from '../../src/shared/assistant/uiMessage'

const handles: AiGatewayHandle[] = []
async function start(cfg: Parameters<typeof startAiGatewayServer>[0]): Promise<AiGatewayHandle> {
  const h = await startAiGatewayServer(cfg)
  handles.push(h)
  return h
}
afterEach(async () => {
  while (handles.length) await handles.pop()!.close()
})

const USAGE = {
  inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 7, text: 7, reasoning: 0 }
}
const STOP_FINISH = {
  type: 'finish' as const,
  finishReason: { unified: 'stop' as const, raw: undefined },
  usage: USAGE
}
const CHAT_CFG = {
  port: 0,
  baseUrl: 'https://crs.example/api',
  apiKey: 'sk-test-key',
  model: 'claude-sonnet-4-6'
} as const

function msg(parts: unknown[]): MailAgentUIMessage {
  return { id: 'a1', role: 'assistant', parts } as unknown as MailAgentUIMessage
}

function modelWith(chunks: unknown[]): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [{ type: 'stream-start' as const, warnings: [] }, ...chunks] as never[]
      })
    })
  })
}

async function drain(res: Response): Promise<string> {
  return await res.text()
}

async function runTurn(
  model: MockLanguageModelV3,
  over?: Partial<Parameters<typeof startAiGatewayServer>[0]>
): Promise<PersistTurnInput> {
  const persisted: PersistTurnInput[] = []
  const h = await start({
    ...CHAT_CFG,
    ...over,
    createModel: () => model,
    persistTurn: (turn) => {
      persisted.push(turn)
    }
  })
  const res = await fetch(`http://127.0.0.1:${h.port}/api/ai/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sessionId: 7,
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }]
    })
  })
  await drain(res)
  await vi.waitFor(() => expect(persisted.length).toBe(1))
  return persisted[0]
}

describe('classifyTurnOutcome (pure)', () => {
  test('a text reply is complete', () => {
    expect(classifyTurnOutcome(msg([{ type: 'text', text: 'done' }]), 'stop', null)).toEqual({
      status: 'complete'
    })
  })

  test('a reported stream error wins, even when some text streamed first', () => {
    const out = classifyTurnOutcome(
      msg([{ type: 'text', text: 'partial' }]),
      'error',
      'HTTP 200 — {"type":"error","code":"server_is_overloaded"}'
    )
    expect(out.status).toBe('error')
    if (out.status !== 'error') return
    expect(out.errorMessage).toContain('server_is_overloaded')
    expect(out.notice.startsWith(STREAM_ERROR_NOTICE_PREFIX)).toBe(true)
  })

  test('finishReason=error without a reported text still is not complete', () => {
    const out = classifyTurnOutcome(msg([{ type: 'text', text: 'x' }]), 'error', undefined)
    expect(out.status).toBe('error')
  })

  test('no non-blank text part (tools / reasoning only) → E_EMPTY_REPLY with the finish reason', () => {
    const parts = [
      { type: 'step-start' },
      { type: 'reasoning', text: 'thinking…' },
      { type: 'tool-suggest_followups', toolCallId: 't1', state: 'output-available' },
      { type: 'text', text: '   ' }
    ]
    const out = classifyTurnOutcome(msg(parts), 'tool-calls', null)
    expect(out.status).toBe('error')
    if (out.status !== 'error') return
    expect(out.errorMessage.startsWith(`${EMPTY_REPLY_ERROR_CODE}:`)).toBe(true)
    expect(out.errorMessage).toContain('finishReason=tool-calls')
    expect(out.notice).toBe(EMPTY_REPLY_NOTICE_TEXT)
  })

  test('long error text is cut to one line in the notice, kept whole (capped) in errorMessage', () => {
    const long = `line1\n${'x'.repeat(5000)}`
    const out = classifyTurnOutcome(msg([]), 'error', long)
    if (out.status !== 'error') throw new Error('expected error')
    expect(out.errorMessage.length).toBe(2000)
    expect(out.notice).not.toContain('\nx')
    expect(out.notice.endsWith('…')).toBe(true)
  })
})

describe('noteStreamError / streamErrorOf', () => {
  test('returns the text unchanged; the FIRST one is the stream error', () => {
    const run: { streamErrorTexts?: string[] } = {}
    expect(noteStreamError(run, 'first')).toBe('first')
    expect(noteStreamError(run, 'second wrapped')).toBe('second wrapped')
    expect(streamErrorOf(msg([]), run.streamErrorTexts)).toBe('first')
  })

  test('a text that a tool part already carries is not a stream error', () => {
    const parts = [
      { type: 'step-start' },
      { type: 'tool-probe', toolCallId: 'c1', state: 'output-error', errorText: 'bad input' },
      { type: 'step-start' },
      { type: 'text', text: 'done' }
    ]
    expect(streamErrorOf(msg(parts), ['bad input'])).toBeNull()
    expect(streamErrorOf(msg(parts), ['bad input', 'HTTP 500'])).toBe('HTTP 500')
    expect(streamErrorOf(msg(parts), undefined)).toBeNull()
  })

  test('a turn whose last step only failed tool calls ended on that error', () => {
    const failed = { type: 'tool-probe', state: 'output-error', errorText: 'no such tool' }
    const last = (...calls: unknown[]): MailAgentUIMessage =>
      msg([{ type: 'text', text: 'let me check' }, { type: 'step-start' }, ...calls])
    expect(streamErrorOf(last(failed), ['no such tool'])).toBe('no such tool')
    expect(streamErrorOf(last(failed, { type: 'tool-ok', state: 'output-available' }), [])).toBeNull()
  })
})

describe('/api/ai/chat persists the turn outcome', () => {
  test('a normal text reply persists status complete, no error message', async () => {
    const turn = await runTurn(
      modelWith([
        { type: 'text-start', id: '1' },
        { type: 'text-delta', id: '1', delta: 'hello' },
        { type: 'text-end', id: '1' },
        STOP_FINISH
      ])
    )
    expect(turn.status).toBe('complete')
    expect(turn.errorMessage).toBeNull()
    expect(extractTextFromUIMessage(turn.responseMessage)).toBe('hello')
  })

  test('#82 — a turn with no text part persists status error + E_EMPTY_REPLY + a visible notice', async () => {
    const turn = await runTurn(
      modelWith([
        { type: 'reasoning-start', id: 'r1' },
        { type: 'reasoning-delta', id: 'r1', delta: 'let me think' },
        { type: 'reasoning-end', id: 'r1' },
        STOP_FINISH
      ])
    )
    expect(turn.status).toBe('error')
    expect(turn.errorMessage).toMatch(new RegExp(`^${EMPTY_REPLY_ERROR_CODE}:`))
    expect(extractTextFromUIMessage(turn.responseMessage)).toContain(EMPTY_REPLY_NOTICE_TEXT.trim())
  })

  test('#77 — an in-stream provider error persists status error with the provider reason', async () => {
    const turn = await runTurn(
      modelWith([
        { type: 'text-start', id: '1' },
        { type: 'text-delta', id: '1', delta: 'partial ' },
        { type: 'error', error: new Error('server_is_overloaded: service_unavailable_error') }
      ])
    )
    expect(turn.status).toBe('error')
    expect(turn.errorMessage).toContain('server_is_overloaded')
    expect(extractTextFromUIMessage(turn.responseMessage)).toContain('server_is_overloaded')
  })

  test('a tool call the model got wrong once and then finished persists status complete', async () => {
    const steps = [
      [
        { type: 'tool-call', toolCallId: 'c1', toolName: 'probe', input: '{}' },
        {
          type: 'finish',
          finishReason: { unified: 'tool-calls', raw: undefined },
          usage: USAGE
        }
      ],
      [
        { type: 'text-start', id: '1' },
        { type: 'text-delta', id: '1', delta: 'done' },
        { type: 'text-end', id: '1' },
        STOP_FINISH
      ]
    ]
    const model = new MockLanguageModelV3({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [{ type: 'stream-start', warnings: [] }, ...(steps.shift() ?? [])] as never[]
        })
      })
    })
    const turn = await runTurn(model, {
      buildTools: () => ({
        probe: tool({
          description: 'probe',
          inputSchema: z.object({ query: z.string() }),
          execute: async () => 'ok'
        })
      })
    })
    expect(turn.status).toBe('complete')
    expect(turn.errorMessage).toBeNull()
    expect(extractTextFromUIMessage(turn.responseMessage)).toBe('done')
  })
})
