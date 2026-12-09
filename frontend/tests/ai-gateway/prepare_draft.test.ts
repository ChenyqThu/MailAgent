import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { AiGatewayConfig } from '../../src/ai-gateway/config'
import type { ProviderModelResolver, ResolvedProviderModel } from '../../src/ai-gateway/providerRef'
import { startAiGatewayServer, type AiGatewayHandle } from '../../src/ai-gateway/server'
import {
  PREWARM_COOLDOWN_MS,
  PREWARM_DEBOUNCE_MS,
  resetDraftPrewarmCacheForTests,
  scheduleDraftPrewarm
} from '../../src/shared/assistant/runtime/useDraftPrewarm'
import {
  estimatePayloadChars,
  HEAVY_JSON_THRESHOLD_CHARS,
  serializeJsonOffThread,
  terminateHeavyJsonWorker
} from '../../src/electron/main/ai_gateway/heavyJsonWorker'

const handles: AiGatewayHandle[] = []

async function start(cfg: AiGatewayConfig): Promise<AiGatewayHandle> {
  const handle = await startAiGatewayServer(cfg)
  handles.push(handle)
  return handle
}

afterEach(async () => {
  while (handles.length > 0) {
    await handles.pop()!.close()
  }
})

const BASE_CFG: AiGatewayConfig = {
  port: 0,
  baseUrl: 'https://crs.example/api',
  apiKey: 'sk-test-key',
  model: 'claude-sonnet-4-6'
}

describe('POST /api/ai/prepare-draft', () => {
  test('warms all configured caches concurrently and echoes target model', async () => {
    const systemPromptProvider = vi.fn(async () => ({ standingContext: 'SOUL' }))
    const ensureConnectorManifest = vi.fn(async () => undefined)
    const resolveGlobalApprovalMode = vi.fn(async () => 'manual' as const)
    const resolveToolApprovalPrefs = vi.fn(async () => null)
    const resolveModel = vi.fn(
      async (modelRef: string): Promise<ResolvedProviderModel> => ({
        providerId: 'openai',
        modelId: modelRef,
        protocol: 'openai',
        model: {} as ResolvedProviderModel['model']
      })
    )
    const providerModelResolver: ProviderModelResolver = {
      resolve: resolveModel
    }

    const h = await start({
      ...BASE_CFG,
      providerRegistryEnabled: true,
      providerModelResolver,
      systemPromptProvider,
      ensureConnectorManifest,
      resolveGlobalApprovalMode,
      resolveToolApprovalPrefs
    })

    const res = await fetch(`http://127.0.0.1:${h.port}/api/ai/prepare-draft`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'openai:gpt-5.4', sessionId: 42 })
    })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, model: 'openai:gpt-5.4' })
    expect(systemPromptProvider).toHaveBeenCalledTimes(1)
    expect(ensureConnectorManifest).toHaveBeenCalledTimes(1)
    expect(resolveGlobalApprovalMode).toHaveBeenCalledTimes(1)
    expect(resolveToolApprovalPrefs).toHaveBeenCalledTimes(1)
    expect(resolveModel).toHaveBeenCalledWith('openai:gpt-5.4')
  })

  test('tolerates empty body and falls back to cfg.model', async () => {
    const resolveGlobalApprovalMode = vi.fn(() => 'manual' as const)
    const h = await start({
      ...BASE_CFG,
      resolveGlobalApprovalMode
    })

    const res = await fetch(`http://127.0.0.1:${h.port}/api/ai/prepare-draft`, {
      method: 'POST'
    })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, model: BASE_CFG.model })
    expect(resolveGlobalApprovalMode).toHaveBeenCalledTimes(1)
  })

  test('still returns 200 ok when warm-up hooks throw or reject', async () => {
    const systemPromptProvider = vi.fn(() => {
      throw new Error('sync prompt boom')
    })
    const ensureConnectorManifest = vi.fn(async () => {
      throw new Error('async manifest boom')
    })
    const resolveGlobalApprovalMode = vi.fn(async () => 'manual' as const)
    const resolveToolApprovalPrefs = vi.fn(async () => null)

    const h = await start({
      ...BASE_CFG,
      systemPromptProvider,
      ensureConnectorManifest,
      resolveGlobalApprovalMode,
      resolveToolApprovalPrefs
    })

    const res = await fetch(`http://127.0.0.1:${h.port}/api/ai/prepare-draft`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, model: BASE_CFG.model })
    expect(systemPromptProvider).toHaveBeenCalledTimes(1)
    expect(ensureConnectorManifest).toHaveBeenCalledTimes(1)
    expect(resolveGlobalApprovalMode).toHaveBeenCalledTimes(1)
    expect(resolveToolApprovalPrefs).toHaveBeenCalledTimes(1)
  })
})

describe('scheduleDraftPrewarm debounce and cooldown', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    resetDraftPrewarmCacheForTests()
  })

  afterEach(() => {
    vi.useRealTimers()
    resetDraftPrewarmCacheForTests()
  })

  test('debounces by 250ms, cancels cleanly on cleanup, and enforces 12s per-key cooldown', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))

    const cancelEarly = scheduleDraftPrewarm(
      {
        gatewayBaseUrl: 'http://127.0.0.1:8300',
        model: 'claude-sonnet-4-6',
        hasDraftText: true
      },
      fetchMock as unknown as typeof fetch
    )
    vi.advanceTimersByTime(PREWARM_DEBOUNCE_MS - 50)
    cancelEarly()
    vi.advanceTimersByTime(100)
    expect(fetchMock).not.toHaveBeenCalled()

    scheduleDraftPrewarm(
      {
        gatewayBaseUrl: 'http://127.0.0.1:8300',
        model: 'claude-sonnet-4-6',
        hasDraftText: true
      },
      fetchMock as unknown as typeof fetch
    )
    vi.advanceTimersByTime(PREWARM_DEBOUNCE_MS)
    await Promise.resolve()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenLastCalledWith('http://127.0.0.1:8300/api/ai/prepare-draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'claude-sonnet-4-6' })
    })

    // Within 12s cooldown for the same baseUrl+model -> skipped
    vi.advanceTimersByTime(PREWARM_COOLDOWN_MS - 1_000)
    scheduleDraftPrewarm(
      {
        gatewayBaseUrl: 'http://127.0.0.1:8300',
        model: 'claude-sonnet-4-6',
        hasDraftText: true
      },
      fetchMock as unknown as typeof fetch
    )
    vi.advanceTimersByTime(PREWARM_DEBOUNCE_MS)
    await Promise.resolve()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Different model uses a separate cooldown key -> fires after debounce
    scheduleDraftPrewarm(
      {
        gatewayBaseUrl: 'http://127.0.0.1:8300',
        model: 'openai:gpt-5.4',
        hasDraftText: true
      },
      fetchMock as unknown as typeof fetch
    )
    vi.advanceTimersByTime(PREWARM_DEBOUNCE_MS)
    await Promise.resolve()
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // After cooldown expires for the original model -> fires again
    vi.advanceTimersByTime(1_000)
    scheduleDraftPrewarm(
      {
        gatewayBaseUrl: 'http://127.0.0.1:8300',
        model: 'claude-sonnet-4-6',
        hasDraftText: true
      },
      fetchMock as unknown as typeof fetch
    )
    vi.advanceTimersByTime(PREWARM_DEBOUNCE_MS)
    await Promise.resolve()
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  test('skips when disabled, gatewayBaseUrl is null, or draft is empty; supports empty-string same-origin baseUrl', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))

    scheduleDraftPrewarm(
      { gatewayBaseUrl: null, model: null, hasDraftText: true },
      fetchMock as unknown as typeof fetch
    )
    scheduleDraftPrewarm(
      { gatewayBaseUrl: 'http://127.0.0.1:8300', model: null, hasDraftText: false },
      fetchMock as unknown as typeof fetch
    )
    scheduleDraftPrewarm(
      {
        gatewayBaseUrl: 'http://127.0.0.1:8300',
        model: null,
        hasDraftText: true,
        disabled: true
      },
      fetchMock as unknown as typeof fetch
    )
    vi.advanceTimersByTime(PREWARM_DEBOUNCE_MS)
    await Promise.resolve()
    expect(fetchMock).not.toHaveBeenCalled()

    scheduleDraftPrewarm(
      { gatewayBaseUrl: '', model: null, hasDraftText: true },
      fetchMock as unknown as typeof fetch
    )
    vi.advanceTimersByTime(PREWARM_DEBOUNCE_MS)
    await Promise.resolve()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith('/api/ai/prepare-draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: null })
    })
  })
})

describe('heavyJsonWorker — off-thread serialization', () => {
  afterAll(async () => {
    await terminateHeavyJsonWorker()
  })

  test('fast synchronous path for payloads below 128 KB', async () => {
    const small = { id: 'm1', role: 'assistant', parts: [{ type: 'text', text: 'hello' }] }
    expect(estimatePayloadChars(small)).toBeLessThan(HEAVY_JSON_THRESHOLD_CHARS)
    const json = await serializeJsonOffThread(small)
    expect(json).toBe(JSON.stringify(small))
  })

  test('offloads payloads >= 128 KB onto worker_threads and matches JSON.stringify', async () => {
    const heavy = {
      id: 'm2',
      role: 'assistant',
      parts: [{ type: 'text', text: 'A'.repeat(HEAVY_JSON_THRESHOLD_CHARS + 16_384) }]
    }
    expect(estimatePayloadChars(heavy)).toBeGreaterThanOrEqual(HEAVY_JSON_THRESHOLD_CHARS)
    const json = await serializeJsonOffThread(heavy)
    expect(json).toBe(JSON.stringify(heavy))
  })

  test('falls back to synchronous JSON.stringify when structured clone fails', async () => {
    const nonCloneableHeavy = {
      id: 'm3',
      payload: 'B'.repeat(HEAVY_JSON_THRESHOLD_CHARS + 4_096),
      ignoredFn: () => 'cannot-clone'
    }
    const json = await serializeJsonOffThread(nonCloneableHeavy)
    expect(json).toBe(JSON.stringify(nonCloneableHeavy))
  })

  test('estimatePayloadChars handles cyclic graphs without infinite recursion', () => {
    const cyclic: Record<string, unknown> = { label: 'node' }
    cyclic.self = cyclic
    expect(estimatePayloadChars(cyclic)).toBeGreaterThan(0)
    expect(estimatePayloadChars(cyclic)).toBeLessThan(HEAVY_JSON_THRESHOLD_CHARS)
  })
})
