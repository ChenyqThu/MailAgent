// 刚打开面板时的「最近打开」：开着和刚关掉的邮件、事项、任务、文件、对话标签。

import { useQueries } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type { SearchItem } from '@shared/api/types/search'
import { matterPublicIdOf } from '@shared/components/matters/matterTabIdentity'
import { useMailApi } from '@shared/hooks/useMailApi'
import { parseSender } from '@shared/lib/mail_parse'
import { qk } from '@shared/lib/queryKeys'

import { useRecentOpens, type RecentEntry } from './useRecentOpens'

export interface RecentRow {
  key: string
  entry: RecentEntry
  /** 预览用。对话、任务，以及还不知道编号的事项没有预览。 */
  item: SearchItem | null
}

export function useRecentRows(): RecentRow[] {
  const { t } = useTranslation()
  const api = useMailApi()
  const { open, closed } = useRecentOpens()
  const entries = [...open, ...closed]
  const mails = entries.filter((entry) => entry.kind === 'email')
  // query-optional: 发件人和日期只是补充，没读到时标题照样显示
  const details = useQueries({
    queries: mails.map(({ targetId }) => ({
      queryKey: qk.email.detail(targetId),
      queryFn: () => api.email.get(targetId)
    }))
  })

  const itemOf = (entry: RecentEntry): SearchItem | null => {
    const base = {
      who_hit: false,
      title: [{ t: entry.title }],
      snippet: [],
      matched: 'title'
    } as const
    if (entry.kind === 'email') {
      const mail = details[mails.indexOf(entry)]?.data
      const sender = parseSender(mail?.sender)
      return {
        ...base,
        title: [...base.title],
        snippet: [],
        id: `mail:${entry.targetId}`,
        kind: 'mail',
        who: mail?.sender_name || sender.name || sender.email,
        date: mail?.date_received ?? null,
        ref: { internal_id: entry.targetId, mailbox: mail?.mailbox ?? null }
      }
    }
    if (entry.kind === 'file') {
      return {
        ...base,
        title: [...base.title],
        snippet: [],
        id: `file:${entry.targetId}`,
        kind: 'file',
        who: t('search.kind.file'),
        date: null,
        ref: { file_id: entry.targetId }
      }
    }
    const publicId = entry.kind === 'matter' ? matterPublicIdOf(entry.targetId) : null
    return publicId === null
      ? null
      : {
          ...base,
          title: [...base.title],
          snippet: [],
          id: `matter:${publicId}`,
          kind: 'matter',
          who: t('search.kind.matter'),
          date: null,
          ref: { public_id: publicId }
        }
  }
  return entries.map((entry) => ({
    key: `r:${entry.kind}:${entry.targetId}`,
    entry,
    item: itemOf(entry)
  }))
}
