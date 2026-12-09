import { describe, expect, test } from 'vitest'

import {
  ADAPTIVE_STREAM_FAST_DELAY_MS,
  adaptiveSmoothStream
} from '../../src/ai-gateway/adaptiveSmoothStream'
import { STREAM_CHUNKING_REGEX } from '../../src/ai-gateway/chatRun'

interface RecordedDelay {
  ms: number
}

async function runStream(
  chunks: Array<Record<string, unknown>>,
  opts?: {
    fastThreshold?: number
    instantThreshold?: number
    baseDelayMs?: number
    phraseWindowMs?: number
    batchMaxChars?: number
  }
): Promise<{ emitted: Array<Record<string, unknown>>; delays: RecordedDelay[] }> {
  const delays: RecordedDelay[] = []
  const transform = adaptiveSmoothStream({
    chunking: STREAM_CHUNKING_REGEX,
    baseDelayMs: opts?.baseDelayMs ?? 7,
    fastThreshold: opts?.fastThreshold ?? 40,
    instantThreshold: opts?.instantThreshold ?? 150,
    phraseWindowMs: opts?.phraseWindowMs,
    batchMaxChars: opts?.batchMaxChars,
    _internal: {
      delay: async (ms: number) => {
        delays.push({ ms })
      }
    }
  })({ tools: {}, stopStream: () => {} })

  const emitted: Array<Record<string, unknown>> = []
  const pipe = transform.readable.pipeTo(
    new WritableStream({
      write(chunk) {
        emitted.push(chunk as unknown as Record<string, unknown>)
      }
    })
  )

  const writer = transform.writable.getWriter()
  for (const chunk of chunks) {
    await writer.write(chunk as never)
  }
  await writer.close()
  await pipe
  return { emitted, delays }
}

describe('adaptiveSmoothStream', () => {
  test('passes reasoning-delta and tool parts through with 0ms delay', async () => {
    const { emitted, delays } = await runStream(
      [
        { type: 'reasoning-start', id: 'r1' },
        { type: 'reasoning-delta', id: 'r1', text: '正在检索最近十封邮件并比对日期…' },
        { type: 'reasoning-end', id: 'r1' },
        { type: 'tool-input-start', id: 'tc1', toolName: 'email_search_fulltext' },
        { type: 'tool-call', toolCallId: 'tc1', toolName: 'email_search_fulltext', input: '{}' }
      ],
      { baseDelayMs: 50 }
    )

    expect(delays).toHaveLength(0)
    expect(emitted.map((c) => c.type)).toEqual([
      'reasoning-start',
      'reasoning-delta',
      'reasoning-end',
      'tool-input-start',
      'tool-call'
    ])
  })

  test('flushes buffered trailing text immediately before a non-text chunk', async () => {
    const { emitted } = await runStream([
      { type: 'text-start', id: 't1' },
      { type: 'text-delta', id: 't1', text: 'pending' },
      { type: 'tool-call', toolCallId: 'tc1', toolName: 'email_get', input: '{}' }
    ])

    expect(emitted.map((c) => c.type)).toEqual(['text-start', 'text-delta', 'tool-call'])
    expect(emitted[1]?.text).toBe('pending')
  })

  test('compresses delay at medium backlog and drops to 0ms catch-up above instantThreshold', async () => {
    const longEnglish = Array.from({ length: 45 }, (_, i) => `word${i} `).join('')
    const { emitted, delays } = await runStream(
      [
        { type: 'text-start', id: 't1' },
        { type: 'text-delta', id: 't1', text: longEnglish },
        { type: 'text-end', id: 't1' }
      ],
      { baseDelayMs: 7, fastThreshold: 30, instantThreshold: 80 }
    )

    const reconstructed = emitted
      .filter((c) => c.type === 'text-delta')
      .map((c) => String(c.text))
      .join('')
    expect(reconstructed).toBe(longEnglish)

    // Initial high backlog skips waiting altogether (0ms catch-up), then steps down to fastDelayMs
    // and finally baseDelayMs for the last trailing tokens.
    expect(delays.some((d) => d.ms === ADAPTIVE_STREAM_FAST_DELAY_MS)).toBe(true)
    expect(delays.some((d) => d.ms === 7)).toBe(true)
    expect(delays.length).toBeLessThan(20)
  })

  test('micro-batches contiguous pieces when phraseWindowMs and batchMaxChars are configured', async () => {
    const sample =
      '今天下午我们一起复盘项目进度，确认上线时间表，然后把变更说明同步给前端和后端同学。'
    const input = [
      { type: 'reasoning-start', id: 'r1' },
      { type: 'reasoning-delta', id: 'r1', text: '先整理要点…' },
      { type: 'reasoning-end', id: 'r1' },
      { type: 'text-start', id: 't1' },
      { type: 'text-delta', id: 't1', text: sample },
      { type: 'tool-call', toolCallId: 'tc1', toolName: 'email_get', input: '{}' },
      { type: 'text-end', id: 't1' }
    ]

    const onePiece = await runStream(input, { baseDelayMs: 7 })
    const batched = await runStream(input, {
      baseDelayMs: 7,
      phraseWindowMs: 28,
      batchMaxChars: 10
    })

    const onePieceTextDeltas = onePiece.emitted.filter((c) => c.type === 'text-delta')
    const batchedTextDeltas = batched.emitted.filter((c) => c.type === 'text-delta')

    // Lossless reconstruction matches original text byte-for-byte.
    expect(batchedTextDeltas.map((c) => String(c.text)).join('')).toBe(sample)

    // Micro-batching emits dramatically fewer deltas than 1-char CJK mode.
    expect(batchedTextDeltas.length).toBeLessThan(onePieceTextDeltas.length / 2)

    // Every pacing wait is capped at phraseWindowMs (28ms).
    expect(batched.delays.length).toBeGreaterThan(0)
    expect(batched.delays.every((d) => d.ms > 0 && d.ms <= 28)).toBe(true)

    // Non-text parts (reasoning + tool-call) still pass through with 0ms delay.
    const nonTextOnly = await runStream(
      [
        { type: 'reasoning-delta', id: 'r1', text: '检索邮件中' },
        { type: 'tool-call', toolCallId: 'tc1', toolName: 'email_search', input: '{}' }
      ],
      { baseDelayMs: 7, phraseWindowMs: 28, batchMaxChars: 10 }
    )
    expect(nonTextOnly.delays).toHaveLength(0)
    expect(nonTextOnly.emitted.map((c) => c.type)).toEqual(['reasoning-delta', 'tool-call'])
  })
})
