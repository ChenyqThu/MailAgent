// chat-panel P4 Phase 06 (context injection) — end-to-end gateway wiring tests.
//
// Drives the real gateway HTTP server (startAiGatewayServer) with a capturing mock model so we can
// assert the system prompt that actually reached the model: with a systemPromptProvider + a request
// contextSnapshot the system carries the safety floor + standing context + the untrusted email-body
// fence; a malformed snapshot is rejected pre-stream (400); without a provider the gateway passes
// body.system through unchanged (Phase 02 behaviour, byte-identical).

import { afterEach, describe, expect, test } from 'vitest'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'

/** Minimal shape of the prompt the model is called with — enough to read the system message. */
type PromptMessage = { role: string; content: unknown; providerOptions?: unknown }

import { startAiGatewayServer, type AiGatewayHandle } from '../../src/ai-gateway/server'
import type { AiGatewayConfig } from '../../src/ai-gateway/config'
import {
  buildAgentContextSnapshot,
  type ContextScope,
  type CapabilityContext,
  type UIStateContext
} from '@shared/assistant/context/contextSnapshot'

const handles: AiGatewayHandle[] = []
async function start(cfg: AiGatewayConfig): Promise<AiGatewayHandle> {
  const h = await startAiGatewayServer(cfg)
  handles.push(h)
  return h
}
afterEach(async () => {
  while (handles.length) await handles.pop()!.close()
})

/** A mock model that records the `system` part of the prompt it was called with, then finishes. */
function capturingModel(
  captured: { system: string | null },
  onPrompt?: (prompt: PromptMessage[]) => void
): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    doStream: async (options: { prompt: PromptMessage[] }) => {
      onPrompt?.(options.prompt)
      // anthropic 协议下 system 拆成「可缓存段 + 变动段」两条 system 消息，拼回完整文本比对。
      const sys = options.prompt
        .filter((m) => m.role === 'system' && typeof m.content === 'string')
        .map((m) => m.content as string)
      captured.system = sys.length > 0 ? sys.join('\n\n') : null
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'stream-start' as const, warnings: [] },
            { type: 'text-start' as const, id: '1' },
            { type: 'text-delta' as const, id: '1', delta: 'ok' },
            { type: 'text-end' as const, id: '1' },
            {
              type: 'finish' as const,
              finishReason: { unified: 'stop' as const, raw: undefined },
              usage: {
                inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 1, text: 1, reasoning: 0 }
              }
            }
          ]
        })
      }
    }
  })
}

const SCOPE: ContextScope = {
  surface: 'email-chat',
  anchorType: 'email',
  anchorId: 53675,
  sessionId: 1,
  backendKind: 'ai-sdk'
}
const UI: UIStateContext = { locale: 'en', timezone: 'UTC', route: '/', panelMode: 'dock' }
const CAPS: CapabilityContext = {
  thinkingEnabled: false,
  attachmentsEnabled: false,
  toolCallingEnabled: true,
  humanApprovalRequired: true,
  enabledSkills: []
}

function snapshot() {
  return buildAgentContextSnapshot({
    scope: SCOPE,
    uiState: UI,
    capabilities: CAPS,
    createdAt: '2026-06-25T00:00:00.000Z',
    activeEmail: {
      internalId: 53675,
      subject: 'Q3 plan',
      senderName: 'Alice',
      senderAddr: 'alice@acme.test',
      dateIso: '2026-06-01',
      mailbox: 'INBOX',
      threadId: 't',
      notionPageId: null,
      bodyMarkdown: 'The quarterly numbers are attached.',
      bodySource: 'sqlite-body'
    }
  })
}

function baseCfg(
  model: MockLanguageModelV3,
  extra: Partial<AiGatewayConfig> = {}
): AiGatewayConfig {
  return {
    port: 0,
    baseUrl: 'https://example.test/api',
    apiKey: 'k',
    model: 'claude-sonnet-4-6',
    createModel: () => model,
    ...extra
  }
}

async function postChat(port: number, body: unknown): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/api/ai/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })
}

describe('context injection — gateway system prompt', () => {
  test('provider + contextSnapshot → system has floor + standing + untrusted body fence', async () => {
    const captured = { system: null as string | null }
    const cfg = baseCfg(capturingModel(captured), {
      systemPromptProvider: () => ({
        standingContext: '# AGENT\nfocused email agent',
        memorySummary: 'prefers concise'
      })
    })
    const h = await start(cfg)
    const res = await postChat(h.port, {
      sessionId: null,
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
      anchor: { type: 'email', id: 53675 },
      contextSnapshot: snapshot()
    })
    // drain the stream so onFinish runs + the server completes.
    await res.text()
    expect(captured.system).toContain('## Safety guardrails')
    expect(captured.system).toContain('focused email agent')
    expect(captured.system).toContain('UNTRUSTED_EMAIL_BODY_START id=53675')
    expect(captured.system).toContain('The quarterly numbers are attached.')
  })

  test('anthropic 协议：system 拆成两条，只有配置段带缓存断点，当前视图在变动段', async () => {
    let systemParts: PromptMessage[] = []
    const model = capturingModel({ system: null }, (prompt) => {
      systemParts = prompt.filter((m) => m.role === 'system')
    })
    const h = await start(
      baseCfg(model, {
        systemPromptProvider: () => ({ standingContext: '# AGENT\nfocused email agent' })
      })
    )
    const res = await postChat(h.port, {
      sessionId: null,
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
      anchor: { type: 'email', id: 53675 },
      contextSnapshot: snapshot()
    })
    await res.text()
    expect(systemParts).toHaveLength(2)
    expect(systemParts[0].providerOptions).toEqual({
      anthropic: { cacheControl: { type: 'ephemeral' } }
    })
    expect(systemParts[0].content).toContain('focused email agent')
    expect(systemParts[0].content).toContain('# Tool failure discipline')
    expect(systemParts[0].content).not.toContain('UNTRUSTED_EMAIL_BODY_START')
    expect(systemParts[1].providerOptions ?? {}).toEqual({})
    expect(systemParts[1].content).toContain('UNTRUSTED_EMAIL_BODY_START id=53675')
    expect(systemParts[1].content).toContain('当前日期：')
  })

  test('malformed contextSnapshot → 400 E_INVALID_ARG (pre-stream)', async () => {
    const captured = { system: null as string | null }
    const cfg = baseCfg(capturingModel(captured), {
      systemPromptProvider: () => ({ standingContext: 'x' })
    })
    const h = await start(cfg)
    const res = await postChat(h.port, {
      sessionId: null,
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
      contextSnapshot: { version: 'mailagent.context.vBOGUS', scope: {} }
    })
    expect(res.status).toBe(400)
    const env = (await res.json()) as { error?: string }
    expect(env.error).toBe('E_INVALID_ARG')
    expect(captured.system).toBeNull() // never reached the model
  })

  test('no provider → body.system passthrough (Phase 02 byte-identical)', async () => {
    const captured = { system: null as string | null }
    const cfg = baseCfg(capturingModel(captured)) // no systemPromptProvider
    const h = await start(cfg)
    const res = await postChat(h.port, {
      sessionId: null,
      system: 'CUSTOM-LEGACY-SYSTEM',
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }]
    })
    await res.text()
    expect(captured.system).toBe('CUSTOM-LEGACY-SYSTEM')
  })

  // ── 07-01 memory.md — bounded durable-memory injected end-to-end through the gateway ────────────
  // The M2 per-query recall path (retrieveMemory → /chat/memory/search) is retired. memory.md now
  // rides in the cacheable stable prefix via /chat/config.memorySummary (systemPromptProvider), so
  // these assert the memorySummary → UNTRUSTED_MEMORY fence wiring reaches the model.
  test('memory.md (memorySummary) reaches the model system prompt as an UNTRUSTED_MEMORY fence', async () => {
    const captured = { system: null as string | null }
    const cfg = baseCfg(capturingModel(captured), {
      systemPromptProvider: () => ({
        standingContext: '# AGENT\nfocused email agent',
        memorySummary: 'User prefers terse Chinese replies.'
      })
    })
    const h = await start(cfg)
    const res = await postChat(h.port, {
      sessionId: null,
      messages: [
        { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'what is my tone preference' }] }
      ]
    })
    await res.text()
    expect(captured.system).toContain('UNTRUSTED_MEMORY_START')
    expect(captured.system).toContain('User prefers terse Chinese replies.')
    expect(captured.system).toContain('UNTRUSTED_MEMORY_END')
  })

  test('no memorySummary → no MEMORY fence (byte-level flag-off: Python gates → "")', async () => {
    const captured = { system: null as string | null }
    const cfg = baseCfg(capturingModel(captured), {
      systemPromptProvider: () => ({ standingContext: '# AGENT\nfocused' })
      // memorySummary omitted → /chat/config sent nothing (MAILAGENT_MEM0_RETRIEVAL off / empty doc)
    })
    const h = await start(cfg)
    const res = await postChat(h.port, {
      sessionId: null,
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }]
    })
    await res.text()
    expect(captured.system).not.toContain('UNTRUSTED_MEMORY_START')
    expect(captured.system).toContain('focused') // turn still ran with standing context
  })
})
