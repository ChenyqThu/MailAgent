// 邮件标记 / 归档 / 置顶「要做什么」的文字。审批卡、恢复出来的待批准面板和执行回执共用。

import type { TFunction } from 'i18next'

import { describeEmailAction } from '../a2ui'

const STATUS_KEYS: Readonly<Record<string, string>> = {
  未处理: 'untouched',
  已同步: 'synced',
  已完成: 'done',
  草稿已创建: 'drafted',
  'AI Reviewed': 'aiReviewed',
  'Reply Draft Created': 'replyDrafted'
}

export function emailActionSummary(
  toolName: string,
  args: Record<string, unknown>,
  t: TFunction
): string {
  return describeEmailAction(toolName, args)
    .map(({ kind, status }) => {
      if (kind !== 'setStatus') return t(`chat.approvalActionCard.summary.${kind}`)
      const key = status === undefined ? undefined : STATUS_KEYS[status]
      return t('chat.approvalActionCard.summary.setStatus', {
        status: key ? t(`chat.approvalActionCard.status.${key}`) : status
      })
    })
    .join(t('chat.approvalActionCard.summary.separator'))
}
