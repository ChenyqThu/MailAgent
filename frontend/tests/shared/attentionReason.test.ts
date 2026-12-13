import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { TFunction } from 'i18next'
import { describe, expect, test } from 'vitest'

import {
  ATTENTION_REASON_CODES,
  attentionReasonText
} from '@shared/components/matters/attentionReason'

const t = ((key: string, params?: Record<string, unknown>) =>
  `<${key}${params && Object.keys(params).length > 0 ? ` ${JSON.stringify(params)}` : ''}>`) as unknown as TFunction

describe('attentionReasonText', () => {
  test('有原因码时按码组句，参数原样交给文案', () => {
    expect(
      attentionReasonText(
        {
          kind: 'wait_overdue',
          reason: { code: 'wait_overdue', params: { days: 3, title: '等法务回复', item_id: 7 } },
          why: '等待「等法务回复」已 3 天'
        },
        t
      )
    ).toBe('<matters.attention.reason.wait_overdue {"days":3,"title":"等法务回复","item_id":7}>')
    expect(attentionReasonText({ kind: 'needs_review', reason: { code: 'needs_review' } }, t)).toBe(
      '<matters.attention.reason.needs_review>'
    )
  })

  test('老信号没有原因码时回落后端的整句', () => {
    expect(attentionReasonText({ kind: 'deadline', reason: null, why: '事项今天到期' }, t)).toBe(
      '事项今天到期'
    )
    expect(attentionReasonText({ kind: 'deadline', why: '事项今天到期' }, t)).toBe('事项今天到期')
  })

  test('认不出的原因码不拼文案键，回落整句；都没有时返回空串', () => {
    expect(
      attentionReasonText(
        { kind: 'x', reason: { code: 'future_code', params: {} }, why: '旧的原因' },
        t
      )
    ).toBe('旧的原因')
    expect(attentionReasonText({ kind: 'x', reason: { code: 'future_code' } }, t)).toBe('')
    expect(attentionReasonText({ kind: 'x', reason: null, why: null }, t)).toBe('')
  })

  test('原因码与后端 ATTENTION_REASON_CODES 一致', () => {
    const source = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '../../../src/matters/attention.py'),
      'utf-8'
    )
    const block = /^ATTENTION_REASON_CODES = \(([\s\S]*?)\)/m.exec(source)?.[1] ?? ''
    const backend = [...block.matchAll(/"([a-z_]+)"/g)].map((m) => m[1])
    expect(backend.length).toBeGreaterThan(5)
    expect([...ATTENTION_REASON_CODES]).toEqual(backend)
  })
})
