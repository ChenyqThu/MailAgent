// harness-chat lane A B1 (task 07-15) — detach-tolerant chat runs (MAILAGENT_CHAT_DETACHED_RUNS).
//
// Pins the four B1 contracts against the real gateway (MockLanguageModelV3, no provider call):
//   1. FLAG ON: a client disconnect mid-stream does NOT abort the run — the server-side drain
//      completes and persistTurn fires exactly once with the full turn.
//   2. FLAG OFF (baseline fixation, research §3.1 step-0): the legacy close→abort wiring — a client
//      disconnect aborts the upstream call and NOTHING persists (onFinish isAborted skips). This is
//      the pre-B1 gateway truth the emergency rollback returns to.
//   3. Explicit stop channel: POST /api/ai/run/stop aborts the run (nothing persists) and frees the
//      session; GET /api/ai/run/active reports the live truth (active during, 404 after).
//   4. Same-session concurrency: a second POST /api/ai/chat while a run is active → 409 E_RUN_ACTIVE
//      (a different session is unaffected).
// Plus ActiveRunRegistry unit coverage (atomic gate / runId-matched release / stale takeover).

import { afterEach, describe, expect, test, vi } from 'vitest'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'

import { startAiGatewayServer, type AiGatewayHandle } from '../../src/ai-gateway/server'
import type { AiGatewayConfig, PersistTurnInput } from '../../src/ai-gateway/config'
import { ActiveRunRegistry, STALE_RUN_MS } from '../../src/ai-gateway/activeRuns'

const handles: AiGatewayHandle[] = []
async function start(cfg: Parameters<typeof startAiGatewayServer>[0]): Promise<AiGatewayHandle> {
  const h = await startAiGatewayServer(cfg)
  handles.push(h)
  return h
}
afterEach(async () => {
  while (handles.length) await handles.pop()!.close()
})

/** A v3 model that streams `parts` as text-delta chunks with a per-chunk delay (so a test can
 *  disconnect / probe / stop mid-stream deterministically). */
function slowTextModel(parts: string[], chunkDelayInMs: number): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunkDelayInMs,
        chunks: [
          { type: 'stream-start' as const, warnings: [] },
          { type: 'text-start' as const, id: '1' },
          ...parts.map((delta) => ({ type: 'text-delta' as const, id: '1', delta })),
          { type: 'text-end' as const, id: '1' },
          {
            type: 'finish' as const,
            finishReason: { unified: 'stop' as const, raw: undefined },
            usage: {
              inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 7, text: 7, reasoning: 0 }
            }
          }
        ]
      })
    })
  })
}

function baseCfg(opts: {
  model: MockLanguageModelV3
  persisted: PersistTurnInput[]
  detached: boolean
  registry?: ActiveRunRegistry
}): AiGatewayConfig {
  return {
    port: 0,
    baseUrl: 'https://crs.example/api',
    apiKey: 'sk-test',
    model: 'claude-sonnet-4-6',
    createModel: () => opts.model,
    persistTurn: (t) => {
      opts.persisted.push(t)
    },
    // codex r2 [A] — a registry may now ride along with detached OFF (the production rollback
    // shape: the lifecycle builds it unconditionally). No registry + no detached = the registry-
    // unwired harness shape (endpoints 404, no lease domain).
    ...(opts.detached ? { detachedRunsEnabled: true } : {}),
    ...(opts.detached || opts.registry
      ? { activeRuns: opts.registry ?? new ActiveRunRegistry() }
      : {})
  }
}

function chatBody(sessionId: number): string {
  return JSON.stringify({
    sessionId,
    messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'go' }] }]
  })
}

function postChat(port: number, sessionId: number, signal?: AbortSignal): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/api/ai/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: chatBody(sessionId),
    ...(signal ? { signal } : {})
  })
}

function runActive(port: number, sessionId: number): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/api/ai/run/active?sessionId=${sessionId}`)
}

function runStop(port: number, sessionId: number): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/api/ai/run/stop`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId })
  })
}

/** Read `frames` SSE frames from a streaming response, then abort the fetch (client disconnect). */
async function readSomeThenAbort(
  res: Response,
  ac: AbortController,
  frames: number
): Promise<void> {
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let seen = 0
  let buf = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      const parts = buf.split('\n\n')
      buf = parts.pop() ?? ''
      seen += parts.length
      if (seen >= frames) {
        ac.abort()
        return
      }
    }
  } catch {
    /* abort surfaces as a read error — expected */
  }
}

/** Drain a streaming response to completion, returning the concatenated text-delta payload. */
async function drainText(res: Response): Promise<string> {
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  let text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
    const parts = buf.split('\n\n')
    buf = parts.pop() ?? ''
    for (const part of parts) {
      const line = part.replace(/^data: /, '').trim()
      if (!line || line === '[DONE]') continue
      try {
        const f = JSON.parse(line) as { type?: string; delta?: string }
        if (f.type === 'text-delta' && typeof f.delta === 'string') text += f.delta
      } catch {
        /* keepalive */
      }
    }
  }
  return text
}

describe('B1 — detached runs (flag ON): client disconnect never loses the turn', () => {
  test('disconnect mid-stream → the drain completes and persistTurn fires exactly once (full text)', async () => {
    const persisted: PersistTurnInput[] = []
    const h = await start(
      baseCfg({
        model: slowTextModel(['一', '二', '三', '四', '五'], 30),
        persisted,
        detached: true
      })
    )
    const ac = new AbortController()
    const res = await postChat(h.port, 11, ac.signal)
    expect(res.status).toBe(200)
    await readSomeThenAbort(res, ac, 2) // client gone after ~2 frames of a 5-delta stream

    // The gateway drains server-side to onFinish → persistTurn with the FULL assistant text.
    await vi.waitFor(() => expect(persisted).toHaveLength(1), { timeout: 3000 })
    const turn = persisted[0]
    expect(turn.sessionId).toBe(11)
    // codex r2 [C] — the persisted turn carries the run's lease id (the 'chat:turn-persisted'
    // broadcast's per-run dedup key), matching the response's own-run attribution header.
    expect(turn.runId).toBe(res.headers.get('x-mailagent-run-id'))
    expect(turn.runId).toBeTruthy()
    const text = turn.responseMessage.parts
      .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
      .map((p) => p.text)
      .join('')
    expect(text).toBe('一二三四五')
    // …and never a second persist (exactly once).
    await new Promise((r) => setTimeout(r, 150))
    expect(persisted).toHaveLength(1)
  })

  test('the session frees after completion: /run/active flips active→404', async () => {
    const persisted: PersistTurnInput[] = []
    const registry = new ActiveRunRegistry()
    const h = await start(
      baseCfg({ model: slowTextModel(['a', 'b', 'c'], 40), persisted, detached: true, registry })
    )
    const res = await postChat(h.port, 12)
    // wire parity with ai@7's pipeUIMessageStreamToResponse: the manual drain must send the same
    // UI_MESSAGE_STREAM_HEADERS (the ai@6 renderer client keys off the stream marker header).
    expect(res.headers.get('content-type')).toBe('text/event-stream')
    expect(res.headers.get('x-vercel-ai-ui-message-stream')).toBe('v1')
    // headers arrived → the run is registered; the stream is still delaying chunks.
    const during = await runActive(h.port, 12)
    expect(during.status).toBe(200)
    const duringBody = (await during.json()) as { active: boolean; runId?: string }
    expect(duringBody.active).toBe(true)
    // codex r2 [C] — the response advertises the lease id (own-run attribution for the renderer's
    // settle door) and exposes it for CORS readers; it matches the /run/active truth.
    expect(res.headers.get('x-mailagent-run-id')).toBe(duringBody.runId)
    expect(res.headers.get('access-control-expose-headers')).toContain('x-mailagent-run-id')

    await drainText(res)
    await vi.waitFor(() => expect(persisted).toHaveLength(1), { timeout: 3000 })
    const after = await runActive(h.port, 12)
    expect(after.status).toBe(404)
    expect(((await after.json()) as { active: boolean }).active).toBe(false)
    expect(registry.size()).toBe(0)
  })
})

// P1-3 (codex r1) — a client that disconnects BEFORE the response headers (i.e. during the
// readJsonBody / prepareChatRun awaits) must not wedge the drain: the 'close'/'error' listeners are
// armed before the first await, so clientGone is already true when the drain starts — it skips
// writeHead, drains the stream to onFinish → persistTurn, and the finally releases the slot. With
// the pre-fix listener placement (installed at drain time) this test hangs forever: the missed
// 'close' left clientGone false → res.write on the destroyed response returned false → the drain
// awaited a 'drain'/'close' that never fires → persist never ran, the slot wedged 15 min.
describe('P1-3 — pre-header client abort never wedges the detached drain', () => {
  test('abort during the prepare awaits → drain completes, persistTurn fires, slot released', async () => {
    const persisted: PersistTurnInput[] = []
    const registry = new ActiveRunRegistry()
    // Gate INSIDE prepareChatRun (systemPromptProvider is awaited there): the handler parks past
    // the listener arming but before writeHead, giving a deterministic pre-header abort window.
    let releaseGate!: () => void
    const gate = new Promise<void>((r) => {
      releaseGate = r
    })
    let signalReached!: () => void
    const reached = new Promise<void>((r) => {
      signalReached = r
    })
    const h = await start({
      ...baseCfg({
        model: slowTextModel(['一', '二', '三'], 5),
        persisted,
        detached: true,
        registry
      }),
      systemPromptProvider: async () => {
        signalReached()
        await gate
        return null // context-light fallback — fine for a mock-model turn
      }
    })
    const ac = new AbortController()
    // Headers never arrive → the fetch rejects with AbortError; swallow it.
    const resP = postChat(h.port, 41, ac.signal).catch(() => null)
    await reached // the handler is parked inside prepareChatRun (post-arming, pre-header)
    ac.abort() // client disconnect BEFORE any response headers
    await new Promise((r) => setTimeout(r, 50)) // let the socket close propagate to 'close'
    releaseGate()

    // The turn still persists in full and the registry slot is released (no 15-min wedge).
    await vi.waitFor(() => expect(persisted).toHaveLength(1), { timeout: 3000 })
    const text = persisted[0].responseMessage.parts
      .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
      .map((p) => p.text)
      .join('')
    expect(text).toBe('一二三')
    expect(registry.size()).toBe(0)
    const after = await runActive(h.port, 41)
    expect(after.status).toBe(404)
    await resP
  })
})

describe('B1 — flag OFF baseline (research §3.1 step-0 fixation): close → abort → turn LOST', () => {
  test('disconnect mid-stream aborts the upstream run; persistTurn never fires', async () => {
    const persisted: PersistTurnInput[] = []
    const h = await start(
      baseCfg({
        // deltas carry CJK chars + \n, so the gateway's smoothStream chunking
        // (CJK per-char / latin per-word) emits within each delta — the abort must
        // land mid-stream, not after a single end-of-stream flush.
        model: slowTextModel(['一。\n', '二。\n', '三。\n', '四。\n', '五。\n'], 30),
        persisted,
        detached: false
      })
    )
    const ac = new AbortController()
    const res = await postChat(h.port, 21, ac.signal)
    await readSomeThenAbort(res, ac, 2)
    // Give the (aborted) run ample time — nothing may persist (onFinish isAborted skips).
    await new Promise((r) => setTimeout(r, 400))
    expect(persisted).toHaveLength(0)
  })

  test('run endpoints are unwired: /run/active → 404 {active:false}, /run/stop → 404 E_NOT_IMPLEMENTED', async () => {
    const h = await start(
      baseCfg({ model: slowTextModel(['x'], 5), persisted: [], detached: false })
    )
    const active = await runActive(h.port, 1)
    expect(active.status).toBe(404)
    expect(((await active.json()) as { active: boolean }).active).toBe(false)
    const stop = await runStop(h.port, 1)
    expect(stop.status).toBe(404)
    expect(((await stop.json()) as { error: string }).error).toBe('E_NOT_IMPLEMENTED')
  })
})

// codex r2 [A] — the PRODUCTION rollback shape: MAILAGENT_CHAT_DETACHED_RUNS=false with the
// registry still wired (the lifecycle now builds the ActiveRunRegistry unconditionally — it is the
// always-on approval-resume mutex, not a detached-runs feature). Pins the off-branch slot lifecycle:
// an attached run takes the session slot, /run/active reports it truthfully, and BOTH exits
// (client disconnect→abort, normal completion) release it promptly — abort 即释放, a fresh turn is
// never fenced by a dead run.
describe('detached-OFF with the registry wired (production rollback shape)', () => {
  test('disconnect aborts (legacy drain, turn lost) AND releases the slot; a fresh POST then succeeds', async () => {
    const persisted: PersistTurnInput[] = []
    const registry = new ActiveRunRegistry()
    const h = await start(
      baseCfg({
        // chunk-boundary-carrying deltas — same rationale as the B1 baseline above.
        model: slowTextModel(['一。\n', '二。\n', '三。\n', '四。\n', '五。\n'], 30),
        persisted,
        detached: false,
        registry
      })
    )
    const ac = new AbortController()
    const res = await postChat(h.port, 51, ac.signal)
    expect(res.status).toBe(200)
    // the attached run holds the slot while streaming
    expect(registry.hasActive(51)).toBe(true)
    const during = await runActive(h.port, 51)
    expect(during.status).toBe(200)
    await readSomeThenAbort(res, ac, 2)

    // legacy close→abort drain semantics preserved: nothing persists…
    await new Promise((r) => setTimeout(r, 400))
    expect(persisted).toHaveLength(0)
    // …and the slot was released on the response close (no 15-min wedge in the rollback shape).
    await vi.waitFor(() => expect(registry.size()).toBe(0), { timeout: 3000 })

    // the session is immediately free for a fresh turn (the original P1-2 would 409 on a leak).
    const res2 = await postChat(h.port, 51)
    expect(res2.status).toBe(200)
    await drainText(res2)
    await vi.waitFor(() => expect(persisted).toHaveLength(1), { timeout: 3000 })
    expect(registry.size()).toBe(0)
  })

  test('normal completion releases the slot; same-session concurrency still 409s while streaming', async () => {
    const persisted: PersistTurnInput[] = []
    const registry = new ActiveRunRegistry()
    const h = await start(
      baseCfg({
        model: slowTextModel(['一', '二', '三', '四', '五'], 60),
        persisted,
        detached: false,
        registry
      })
    )
    const res1 = await postChat(h.port, 52)
    expect(res1.status).toBe(200)
    // codex r2 [C] — the attached pipe advertises the lease id too (same own-run attribution).
    expect(res1.headers.get('x-mailagent-run-id')).toBeTruthy()
    // the off-branch keeps the same-session 409 fence (the mutex is flag-independent)…
    const raced = await postChat(h.port, 52)
    expect(raced.status).toBe(409)
    expect(((await raced.json()) as { error: string }).error).toBe('E_RUN_ACTIVE')
    // …and a different session streams fine.
    const other = await postChat(h.port, 53)
    expect(other.status).toBe(200)

    await Promise.all([drainText(res1), drainText(other)])
    await vi.waitFor(() => expect(persisted).toHaveLength(2), { timeout: 3000 })
    await vi.waitFor(() => expect(registry.size()).toBe(0), { timeout: 3000 })
  })
})

describe('B1 — explicit stop channel (POST /api/ai/run/stop)', () => {
  test('stop mid-stream aborts the run: nothing persists, session freed, stream ends', async () => {
    const persisted: PersistTurnInput[] = []
    const registry = new ActiveRunRegistry()
    const h = await start(
      baseCfg({
        model: slowTextModel(['一', '二', '三', '四', '五', '六', '七', '八'], 60),
        persisted,
        detached: true,
        registry
      })
    )
    const res = await postChat(h.port, 31)
    const stop = await runStop(h.port, 31)
    expect(stop.status).toBe(200)
    expect(((await stop.json()) as { stopped: boolean }).stopped).toBe(true)
    // The registry freed the session immediately (a fresh turn may start).
    expect(registry.hasActive(31)).toBe(false)
    // The (aborted) stream closes; the aborted turn never persists.
    await drainText(res).catch(() => '')
    await new Promise((r) => setTimeout(r, 300))
    expect(persisted).toHaveLength(0)
  })

  test('stop with nothing running → { stopped:false }; bad args → 400', async () => {
    const h = await start(
      baseCfg({ model: slowTextModel(['x'], 5), persisted: [], detached: true })
    )
    const stop = await runStop(h.port, 99)
    expect(stop.status).toBe(200)
    expect(((await stop.json()) as { stopped: boolean }).stopped).toBe(false)
    const bad = await fetch(`http://127.0.0.1:${h.port}/api/ai/run/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    })
    expect(bad.status).toBe(400)
  })
})

describe('B1 — same-session concurrency gate (409 E_RUN_ACTIVE)', () => {
  test('a second POST for the SAME session while streaming → 409; a DIFFERENT session streams fine', async () => {
    const persisted: PersistTurnInput[] = []
    const h = await start(
      baseCfg({
        model: slowTextModel(['一', '二', '三', '四', '五'], 80),
        persisted,
        detached: true
      })
    )
    const res1 = await postChat(h.port, 33)
    expect(res1.status).toBe(200)

    const res2 = await postChat(h.port, 33)
    expect(res2.status).toBe(409)
    expect(((await res2.json()) as { error: string }).error).toBe('E_RUN_ACTIVE')

    const res3 = await postChat(h.port, 34)
    expect(res3.status).toBe(200)

    await Promise.all([drainText(res1), drainText(res3)])
    await vi.waitFor(() => expect(persisted).toHaveLength(2), { timeout: 3000 })
    expect(persisted.map((t) => t.sessionId).sort()).toEqual([33, 34])
  })
})

describe('ActiveRunRegistry — unit', () => {
  test('register is the atomic gate: second register for a live session → null', () => {
    const reg = new ActiveRunRegistry()
    const a = reg.register(1, new AbortController())
    expect(a).not.toBeNull()
    expect(reg.register(1, new AbortController())).toBeNull()
    expect(reg.getActive(1)?.runId).toBe(a!.runId)
  })

  test('release is runId-matched: a stale release cannot evict a newer run', () => {
    const reg = new ActiveRunRegistry()
    const a = reg.register(1, new AbortController())!
    reg.stop(1) // explicit stop frees the slot
    const b = reg.register(1, new AbortController())!
    reg.release(1, a.runId) // the OLD run's finally — must be a no-op
    expect(reg.getActive(1)?.runId).toBe(b.runId)
    reg.release(1, b.runId)
    expect(reg.getActive(1)).toBeNull()
  })

  test('stop aborts the controller and frees the session immediately', () => {
    const reg = new ActiveRunRegistry()
    const ctl = new AbortController()
    reg.register(5, ctl)
    const out = reg.stop(5)
    expect(out.stopped).toBe(true)
    expect(ctl.signal.aborted).toBe(true)
    expect(reg.hasActive(5)).toBe(false)
    expect(reg.stop(5).stopped).toBe(false)
  })

  test('a live headless run remains registered past 15m so stop still reaches it', () => {
    let now = 1_000_000
    const reg = new ActiveRunRegistry({ now: () => now })
    const oldCtl = new AbortController()
    const old = reg.register(7, oldCtl)
    now += STALE_RUN_MS + 1
    expect(reg.hasActive(7)).toBe(true)
    expect(reg.register(7, new AbortController())).toBeNull()
    expect(reg.stop(7)).toEqual({ stopped: true, runId: old?.runId })
    expect(oldCtl.signal.aborted).toBe(true)
  })
})
