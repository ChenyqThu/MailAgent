// @vitest-environment happy-dom
//
// 撰写恢复槽：往返、精简、数量上限、打开时取哪一份。

import { beforeEach, describe, expect, test, vi } from 'vitest'

import {
  __resetComposeRecovery,
  clearRecoverySlot,
  composePlaceKey,
  createNewSlotKey,
  latestNewSlotKey,
  peekComposeHandoff,
  dropComposeHandoff,
  readRecoverySlot,
  resolveComposeRestore,
  stashComposeHandoff,
  writeRecoverySlot
} from '@shared/state/compose-recovery'
import type { ComposeTabDraft } from '@shared/components/email/compose/composeTabDraft'

function draft(over: Partial<ComposeTabDraft> = {}): ComposeTabDraft {
  return {
    kind: 'compose',
    mode: 'reply',
    to: ['a@x.com'],
    cc: [],
    bcc: [],
    subject: 'Re: 主题',
    importance: 'normal',
    ccVisible: false,
    bccVisible: false,
    lineHeightChoice: '',
    attachments: [],
    fwdHydrated: true,
    dirty: true,
    bodyHtml: '<p>正文</p>',
    savedAtMs: 1000,
    ...over
  }
}

const PLACE = { mode: 'reply' as const, internalId: 42 }

beforeEach(() => {
  localStorage.clear()
  __resetComposeRecovery()
})

describe('恢复槽读写', () => {
  test('写入后能原样读回，清除后没有', () => {
    writeRecoverySlot('reply:42', draft())
    expect(readRecoverySlot('reply:42')).toEqual(draft())
    clearRecoverySlot('reply:42')
    expect(readRecoverySlot('reply:42')).toBeNull()
  })

  test('内容坏了 → 当作没有', () => {
    localStorage.setItem('mailagent.composeRecovery.v1:reply:42', '{oops')
    expect(readRecoverySlot('reply:42')).toBeNull()
  })

  test('内嵌图片不进存储，并标记为精简过；普通图片保留', () => {
    writeRecoverySlot(
      'reply:42',
      draft({
        bodyHtml: '<p>前<img src="data:image/png;base64,AAAA">后<img src="https://x.com/a.png"></p>'
      })
    )
    const slot = readRecoverySlot('reply:42')
    expect(slot?.bodyHtml).toBe('<p>前后<img src="https://x.com/a.png"></p>')
    expect(slot?.trimmed).toBe(true)
  })

  test('正文过长 → 只留文字，分段还在', () => {
    const long = `<p>第一段</p><p><b>${'字'.repeat(200_100)}</b></p>`
    writeRecoverySlot('reply:42', draft({ bodyHtml: long }))
    const slot = readRecoverySlot('reply:42')
    expect(slot?.trimmed).toBe(true)
    expect(slot?.bodyHtml).toContain('第一段')
    expect(slot?.bodyHtml).not.toContain('<b>')
    expect(slot!.bodyHtml!.length).toBeLessThan(201_000)
  })

  test('最多留 20 份，超过时丢最旧的', () => {
    for (let i = 1; i <= 21; i++) writeRecoverySlot(`reply:${i}`, draft({ savedAtMs: i }))
    expect(readRecoverySlot('reply:1')).toBeNull()
    expect(readRecoverySlot('reply:2')).not.toBeNull()
    expect(readRecoverySlot('reply:21')).not.toBeNull()
  })

  test('存储写满 → 不抛错', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    expect(() => writeRecoverySlot('reply:42', draft())).not.toThrow()
    setItem.mockRestore()
    warn.mockRestore()
  })

  test('写新邮件每次一个新键；取最近的一份', () => {
    const [a, b] = [createNewSlotKey(), createNewSlotKey()]
    expect(a).not.toBe(b)
    expect(latestNewSlotKey()).toBeNull()
    writeRecoverySlot(b, draft({ mode: 'new', savedAtMs: 20 }))
    writeRecoverySlot(a, draft({ mode: 'new', savedAtMs: 10 }))
    writeRecoverySlot('reply:42', draft({ savedAtMs: 30 }))
    expect(latestNewSlotKey()).toBe(b)
  })
})

describe('打开时取哪一份', () => {
  const key = composePlaceKey(PLACE)

  test('都没有 → null', () => {
    expect(resolveComposeRestore(PLACE, key, null)).toBeNull()
  })

  test('恢复槽比标签快照新 → 用恢复槽；一样新 → 用标签快照', () => {
    writeRecoverySlot(key, draft({ subject: '槽', savedAtMs: 2000 }))
    const older = draft({ subject: '标签', savedAtMs: 1000 })
    expect(resolveComposeRestore(PLACE, key, older)).toMatchObject({
      from: 'slot',
      draft: { subject: '槽' }
    })
    const same = draft({ subject: '标签', savedAtMs: 2000 })
    expect(resolveComposeRestore(PLACE, key, same)).toMatchObject({ from: 'tab' })
  })

  test('标签快照是另一种撰写方式写的 → 不用', () => {
    expect(resolveComposeRestore(PLACE, key, draft({ mode: 'forward' }))).toBeNull()
  })

  test('交接优先于其他来源，用完丢掉', () => {
    writeRecoverySlot(key, draft({ subject: '槽' }))
    const handoff = { draft: draft({ subject: '交接' }) }
    stashComposeHandoff(PLACE, handoff)
    expect(resolveComposeRestore(PLACE, key, null)).toMatchObject({
      from: 'handoff',
      draft: { subject: '交接' }
    })
    dropComposeHandoff(PLACE, handoff)
    expect(peekComposeHandoff(PLACE)).toBeNull()
  })
})
