// 「为这封邮件新建日程」的预填：标题取主题，与会者取发件人和收件人（去重、去掉自己、没有邮箱的
// 不要），描述带回到这封邮件的链接。

import { describe, expect, test } from 'vitest'

import i18n from '../../src/shared/i18n'
import { eventPrefillFromEmail } from '../../src/shared/components/calendar/lib/emailEventPrefill'

const email = {
  internal_id: 53675,
  subject: ' 季度复盘 ',
  sender: '"张三" <Zhang@Example.test>',
  to_addr: 'me@example.test, "Li, Si" <li@example.test>; zhang@example.test',
  cc_addr: '王五 <wang@example.test>, 不是邮箱'
}

describe('eventPrefillFromEmail', () => {
  test('中文', async () => {
    await i18n.changeLanguage('zh-CN')
    const p = eventPrefillFromEmail(email, 'ME@example.test', i18n.t)
    expect(p.summary).toBe('季度复盘')
    expect(p.attendees).toEqual([
      { email: 'Zhang@Example.test', name: '张三' },
      { email: 'li@example.test', name: 'Li, Si' },
      { email: 'wang@example.test', name: '王五' }
    ])
    expect(p.description).toBe('相关邮件：「季度复盘」')
  })

  test('英文；不知道自己是谁时不剔除', async () => {
    await i18n.changeLanguage('en-US')
    const p = eventPrefillFromEmail({ ...email, subject: '' }, null, i18n.t)
    expect(p.attendees?.map((a) => a.email)).toContain('me@example.test')
    expect(p.description).toBe('Related email: "Untitled event"')
    await i18n.changeLanguage('zh-CN')
  })
})
