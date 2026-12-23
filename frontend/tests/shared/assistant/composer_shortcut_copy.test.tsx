// 界面在用的文案不写死键位符号：键位表里改了键、或在 Windows 上，写死的符号就是错的。

import { describe, expect, test } from 'vitest'

import zhChat from '@shared/i18n/locales/zh-CN/chat.json'
import enChat from '@shared/i18n/locales/en-US/chat.json'

describe('chat.json 里界面在用的文案不写死键位符号', () => {
  const KEY_GLYPHS = /[⌘⌥⇧⌃↩]|\bEsc\b/
  test.each([
    ['message.save', (c: typeof zhChat) => c.chat.message.save],
    ['message.cancel', (c: typeof zhChat) => c.chat.message.cancel]
  ])('%s', (_key, pick) => {
    expect(pick(zhChat)).not.toMatch(KEY_GLYPHS)
    expect(pick(enChat as typeof zhChat)).not.toMatch(KEY_GLYPHS)
  })
})
