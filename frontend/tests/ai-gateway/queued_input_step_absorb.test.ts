import { describe, expect, test, vi } from 'vitest'
import { simulateReadableStream, tool, type ToolSet } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { z } from 'zod'

import { prepareChatRun } from '../../src/ai-gateway/chatRun'
import type { AiGatewayConfig } from '../../src/ai-gateway/config'

const USAGE = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 12, text: 12, reasoning: 0 }
}

function makeReadTool(name = 'echo_tool'): ToolSet {
  return {
    [name]: tool({
      description: 'Echo a query',
      inputSchema: z.object({ query: z.string() }),
      execute: async ({ query }) => ({ echoed: query })
    })
  }
}

function makeApprovalTool(name = 'gated_write'): ToolSet {
  return {
    [name]: tool({
      description: 'Write requiring approval',
      inputSchema: z.object({ value: z.string() }),
      needsApproval: true,
      execute: async ({ value }) => ({ saved: value })
    })
  }
}

function extractPromptUserTexts(prompt: ReadonlyArray<{ role: string; content: unknown }>): string[] {
  const texts: string[] = []
  for (const msg of prompt) {
    if (msg.role !== 'user') continue
    if (typeof msg.content === 'string') {
      texts.push(msg.content)
    } else if (Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (
          part != null &&
          typeof part === 'object' &&
          (part as { type?: unknown }).type === 'text' &&
          typeof (part as { text?: unknown }).text === 'string'
        ) {
          texts.push((part as { text: string }).text)
        }
      }
    }
  }
  return texts
}

describe('prepareChatRun — prepareStep mid-run queued input absorption', () => {
  test('absorbs queued input before step 1 (never step 0) and completes UI message stream cleanly', async () => {
    const capturedPrompts: Array<ReadonlyArray<{ role: string; content: unknown }>> = []
    const events: string[] = []
    let stepIndex = 0

    const model = new MockLanguageModelV3({
      doStream: async (options) => {
        const current = stepIndex++
        events.push(`doStream:${current}`)
        capturedPrompts.push(options.prompt as ReadonlyArray<{ role: string; content: unknown }>)
        if (current === 0) {
          return {
            stream: simulateReadableStream({
              chunks: [
                { type: 'stream-start' as const, warnings: [] },
                {
                  type: 'tool-call' as const,
                  toolCallId: 'tc-echo-1',
                  toolName: 'echo_tool',
                  input: JSON.stringify({ query: 'Q3' })
                },
                {
                  type: 'finish' as const,
                  finishReason: { unified: 'tool-calls' as const, raw: undefined },
                  usage: USAGE
                }
              ]
            })
          }
        }
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start' as const, warnings: [] },
              { type: 'text-start' as const, id: 't-final' },
              { type: 'text-delta' as const, id: 't-final', delta: 'Checked Q3 and Q4.' },
              { type: 'text-end' as const, id: 't-final' },
              {
                type: 'finish' as const,
                finishReason: { unified: 'stop' as const, raw: undefined },
                usage: USAGE
              }
            ]
          })
        }
      }
    })

    const absorbQueuedInputInStep = vi.fn(async (sessionId: number) => {
      events.push(`absorb:${sessionId}`)
      return {
        envelope: '<queued_followups>\n  <message>also check Q4</message>\n</queued_followups>',
        rowIds: [7],
        userMessageId: 'u-q-1'
      }
    })

    const cfg: AiGatewayConfig = {
      port: 0,
      baseUrl: 'https://crs.example/api',
      apiKey: 'sk-test',
      model: 'claude-sonnet-4-6',
      createModel: () => model,
      buildTools: () => makeReadTool('echo_tool'),
      absorbQueuedInputInStep
    }

    const outcome = await prepareChatRun(
      {
        sessionId: 42,
        messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'check Q3' }] }]
      },
      cfg,
      new AbortController().signal,
      'manual_chat'
    )
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return

    const streamChunks: Array<{ type: string; delta?: string }> = []
    for await (const chunk of outcome.run.result.toUIMessageStream()) {
      streamChunks.push(chunk as { type: string; delta?: string })
    }

    expect(streamChunks.find((c) => c.type === 'error')).toBeUndefined()
    const replyText = streamChunks
      .filter((c) => c.type === 'text-delta')
      .map((c) => c.delta ?? '')
      .join('')
    expect(replyText).toBe('Checked Q3 and Q4.')

    expect(events).toEqual(['doStream:0', 'absorb:42', 'doStream:1'])
    expect(absorbQueuedInputInStep).toHaveBeenCalledTimes(1)
    expect(absorbQueuedInputInStep).toHaveBeenCalledWith(42)

    expect(capturedPrompts).toHaveLength(2)
    expect(extractPromptUserTexts(capturedPrompts[0]).join('\n')).not.toContain('also check Q4')
    expect(extractPromptUserTexts(capturedPrompts[1]).join('\n')).toContain('also check Q4')
  })

  test('does not call absorbQueuedInputInStep when contextMode is not manual_chat', async () => {
    let stepIndex = 0
    const model = new MockLanguageModelV3({
      doStream: async () => {
        const current = stepIndex++
        if (current === 0) {
          return {
            stream: simulateReadableStream({
              chunks: [
                { type: 'stream-start' as const, warnings: [] },
                {
                  type: 'tool-call' as const,
                  toolCallId: 'tc-echo-2',
                  toolName: 'echo_tool',
                  input: JSON.stringify({ query: 'Q3' })
                },
                {
                  type: 'finish' as const,
                  finishReason: { unified: 'tool-calls' as const, raw: undefined },
                  usage: USAGE
                }
              ]
            })
          }
        }
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start' as const, warnings: [] },
              { type: 'text-start' as const, id: 't2' },
              { type: 'text-delta' as const, id: 't2', delta: 'Done.' },
              { type: 'text-end' as const, id: 't2' },
              {
                type: 'finish' as const,
                finishReason: { unified: 'stop' as const, raw: undefined },
                usage: USAGE
              }
            ]
          })
        }
      }
    })

    const absorbQueuedInputInStep = vi.fn(async () => ({
      envelope: '<queued_followups>\n  <message>should not absorb</message>\n</queued_followups>',
      rowIds: [9],
      userMessageId: 'u-q-2'
    }))

    const cfg: AiGatewayConfig = {
      port: 0,
      baseUrl: 'https://crs.example/api',
      apiKey: 'sk-test',
      model: 'claude-sonnet-4-6',
      createModel: () => model,
      buildTools: () => makeReadTool('echo_tool'),
      absorbQueuedInputInStep
    }

    const outcome = await prepareChatRun(
      {
        sessionId: 42,
        messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'headless check' }] }]
      },
      cfg,
      new AbortController().signal,
      'cron_headless'
    )
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return

    for await (const _chunk of outcome.run.result.toUIMessageStream()) {
      /* drain */
    }

    expect(stepIndex).toBe(2)
    expect(absorbQueuedInputInStep).not.toHaveBeenCalled()
  })

  test('does not call absorbQueuedInputInStep when step 0 pauses for tool approval', async () => {
    let stepIndex = 0
    const model = new MockLanguageModelV3({
      doStream: async () => {
        stepIndex++
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start' as const, warnings: [] },
              {
                type: 'tool-call' as const,
                toolCallId: 'tc-write-1',
                toolName: 'gated_write',
                input: JSON.stringify({ value: 'draft' })
              },
              {
                type: 'finish' as const,
                finishReason: { unified: 'tool-calls' as const, raw: undefined },
                usage: USAGE
              }
            ]
          })
        }
      }
    })

    const absorbQueuedInputInStep = vi.fn(async () => ({
      envelope: '<queued_followups>\n  <message>should not absorb</message>\n</queued_followups>',
      rowIds: [11],
      userMessageId: 'u-q-3'
    }))

    const cfg: AiGatewayConfig = {
      port: 0,
      baseUrl: 'https://crs.example/api',
      apiKey: 'sk-test',
      model: 'claude-sonnet-4-6',
      createModel: () => model,
      buildTools: () => makeApprovalTool('gated_write'),
      absorbQueuedInputInStep
    }

    const outcome = await prepareChatRun(
      {
        sessionId: 42,
        messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'save draft' }] }]
      },
      cfg,
      new AbortController().signal,
      'manual_chat'
    )
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return

    const streamChunks: Array<{ type: string }> = []
    for await (const chunk of outcome.run.result.toUIMessageStream()) {
      streamChunks.push(chunk as { type: string })
    }

    expect(stepIndex).toBe(1)
    expect(streamChunks.some((c) => c.type === 'tool-approval-request')).toBe(true)
    expect(absorbQueuedInputInStep).not.toHaveBeenCalled()
  })
})
