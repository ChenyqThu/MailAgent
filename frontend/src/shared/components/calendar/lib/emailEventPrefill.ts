// 「为这封邮件新建日程」的预填：标题取主题，与会者取发件人和收件人（不含自己），描述写明来自哪封邮件。
// 描述会随邀请发给全部与会者，所以不放应用内部链接（对方点不开）。

import type { TFunction } from 'i18next'

import type { EmailDetail, EventAttendeeInput } from '@shared/api/types'
import { parseAddressList, parseSender } from '@shared/lib/mail_parse'
import type { NewEventPrefill } from '@shared/state/new-event'

type EmailFields = Pick<EmailDetail, 'subject' | 'sender' | 'to_addr' | 'cc_addr'>

export function eventPrefillFromEmail(
  email: EmailFields,
  userEmail: string | null,
  t: TFunction
): NewEventPrefill {
  const me = userEmail?.trim().toLowerCase() ?? ''
  const seen = new Set<string>()
  const attendees: EventAttendeeInput[] = []
  for (const person of [
    parseSender(email.sender),
    ...parseAddressList(email.to_addr),
    ...parseAddressList(email.cc_addr)
  ]) {
    const key = person.email.trim().toLowerCase()
    if (!key.includes('@') || key === me || seen.has(key)) continue
    seen.add(key)
    attendees.push({ email: person.email.trim(), ...(person.name ? { name: person.name } : {}) })
  }
  const subject = email.subject.trim()
  return {
    summary: subject,
    attendees,
    description: t('calendar.fromEmail.description', '相关邮件：「{subject}」', {
      subject: subject || t('calendar.shared.untitled', '未命名日程')
    })
  }
}
