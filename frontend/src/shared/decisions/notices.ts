// 牌堆通知的参数。通知只带 code 和 params，文字由界面按 t() 组织（契约 3.5）。
// params 的值只能是字符串或数字，名单（收件人）按 NOTICE_LIST_SEPARATOR 拼成一个字符串，
// 界面用 noticeList 拆开后按界面语言的分隔符重新连接。所有值都是纯文本。

import type { DecisionDraft } from './types'

export const NOTICE_LIST_SEPARATOR = '\n'

export type NoticeParams = Record<string, string | number>

/** 把通知参数里的名单拆回数组；没有这个参数时返回空数组 */
export function noticeList(value: string | number | undefined): string[] {
  if (value === undefined || value === '') return []
  return String(value).split(NOTICE_LIST_SEPARATOR)
}

function names(drafts: readonly DecisionDraft[]): string {
  return drafts.flatMap((d) => d.to).join(NOTICE_LIST_SEPARATOR)
}

/**
 * 描述一组草稿要用的参数（对应原型 describeDrafts）：
 * count 封数；channel 全是邮件为 email、全是 Teams 为 teams，否则 mixed；to 收件人名单；
 * conversation 只在单封 Teams 草稿且有会话名时给出。
 */
export function draftParams(drafts: readonly DecisionDraft[]): NoticeParams {
  const channel = drafts.every((d) => d.channel === 'email')
    ? 'email'
    : drafts.every((d) => d.channel === 'teams')
      ? 'teams'
      : 'mixed'
  const params: NoticeParams = { count: drafts.length, channel, to: names(drafts) }
  const only = drafts.length === 1 ? drafts[0] : undefined
  if (only?.channel === 'teams' && only.conversation) params.conversation = only.conversation
  return params
}

/** 停止其余时已发和没发的两组（对应原型 store.ts:556） */
export function stopParams(
  sent: readonly DecisionDraft[],
  unsent: readonly DecisionDraft[]
): NoticeParams {
  return {
    sentCount: sent.length,
    sentTo: names(sent),
    unsentCount: unsent.length,
    unsentTo: names(unsent)
  }
}
