// 牌堆界面的文案组织。状态机的通知只带 code 和 params（notices.ts），句子在这里按界面语言组出来；
// 草稿的描述、收件人一行、相对时间也在这里。zh-CN 的措辞逐字沿用原型，键在 decisions.json 的 decisions.deck。
// 所有传进来的字符串（标题、人名、会话名、规则、原因）都是不可信内容，只当纯文本拼进句子。

import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'

import { formatFileSize } from '@shared/format'
import { formatList } from '@shared/lib/formatList'
import { shortcutDisplay } from '@shared/lib/formatShortcut'

import { type NoticeParams, draftParams, noticeList } from './notices'
import { DECK_EXIT_IDS } from './store'
import type { DecisionDraft, DeckNotice, DeckState } from './types'

export interface TextCtx {
  t: TFunction
  /** 界面语言，名单的分隔符跟着它走 */
  locale: string
}

export function useTextCtx(): TextCtx {
  const { t, i18n } = useTranslation()
  return { t, locale: i18n.language }
}

const key = (path: string): string => `decisions.deck.${path}`

/** 通知末尾「Z 撤销」里的键，跟随键位表 */
function undoKey(): string {
  return shortcutDisplay('decisionsUndo') ?? ''
}

function list(ctx: TextCtx, items: readonly string[]): string {
  return formatList(items, ctx.locale, 'unit')
}

function listOf(ctx: TextCtx, value: string | number | undefined): string {
  return list(ctx, noticeList(value))
}

function text(params: NoticeParams, name: string): string {
  const value = params[name]
  return value === undefined ? '' : String(value)
}

/** 「发给林若溪的邮件」「在 Teams「季度方案评审」给苏蔓的回复」「3 封邮件（方语桐、乔子默、叶知秋）」 */
export function describeDrafts(ctx: TextCtx, params: NoticeParams): string {
  const { t } = ctx
  const count = Number(params.count ?? 0)
  if (count === 0) return t(key('describe.none'))
  const to = listOf(ctx, params.to)
  if (count > 1) {
    return t(key(params.channel === 'email' ? 'describe.emails' : 'describe.messages'), {
      count,
      to
    })
  }
  if (params.channel === 'teams') {
    return t(key('describe.teams'), {
      conversation: text(params, 'conversation') || t(key('privateChat')),
      to
    })
  }
  return t(key('describe.email'), { to })
}

export function describeDraftList(ctx: TextCtx, drafts: readonly DecisionDraft[]): string {
  return describeDrafts(ctx, draftParams(drafts))
}

function channelName(ctx: TextCtx, draft: DecisionDraft): string {
  return ctx.t(key(draft.channel === 'teams' ? 'channel.teams' : 'channel.email'))
}

/** 紧凑牌面上的收件人和渠道 */
export function recipientLine(ctx: TextCtx, drafts: readonly DecisionDraft[]): string {
  const { t } = ctx
  const first = drafts[0]
  if (!first) return ''
  const to = list(
    ctx,
    drafts.flatMap((d) => d.to)
  )
  if (drafts.length > 1) {
    return t(key('recipient.batch'), { to, channel: channelName(ctx, first), count: drafts.length })
  }
  if (first.channel === 'teams') {
    return t(key('recipient.teams'), {
      conversation: first.conversation || t(key('privateChat')),
      to
    })
  }
  return first.cc?.length
    ? t(key('recipient.emailCc'), { to, cc: list(ctx, first.cc) })
    : t(key('recipient.email'), { to })
}

/** 草稿预览顶上的收件人一行 */
export function draftTarget(ctx: TextCtx, draft: DecisionDraft): string {
  const { t } = ctx
  const to = list(ctx, draft.to)
  if (draft.channel === 'teams') {
    return t(key('draft.teams'), {
      conversation: draft.conversation || t(key('privateChat')),
      to
    })
  }
  return draft.cc?.length
    ? t(key('draft.emailCc'), { to, cc: list(ctx, draft.cc) })
    : t(key('draft.email'), { to })
}

/** 邮件草稿带哪些附件，没有时也写明。Teams 的回信带不了附件，不说 */
export function attachmentLine(ctx: TextCtx, draft: DecisionDraft): string {
  if (!draft.attachments) return ''
  if (draft.attachments.length === 0) return ctx.t(key('draft.noAttachments'))
  const files = draft.attachments.map(({ filename, sizeBytes }) =>
    sizeBytes === null
      ? filename
      : ctx.t(key('draft.file'), { name: filename, size: formatFileSize(sizeBytes, ctx.locale) })
  )
  return ctx.t(key('draft.attachments'), { files: list(ctx, files) })
}

export function namesOf(ctx: TextCtx, items: readonly string[]): string {
  return list(ctx, items)
}

/** 选项的显示名：卡片自己的选项带文字；状态机的通用选项（label 为空）按 id 取文案 */
export function optionLabel(ctx: TextCtx, label: string, optionId: string): string {
  if (label) return label
  if (optionId === DECK_EXIT_IDS.note) return ctx.t(key('option.note'))
  if (optionId === DECK_EXIT_IDS.later) return ctx.t(key('exit.later'))
  return optionId
}

function answeredText(ctx: TextCtx, p: NoticeParams): string {
  const { t } = ctx
  if (p.rule !== undefined) return t(key('notice.answeredRule'), { rule: text(p, 'rule') })
  if (p.note !== undefined)
    return t(key('notice.answeredNote'), { note: text(p, 'note'), key: undoKey() })
  const label =
    p.picked !== undefined
      ? t(key('option.acceptPicked'), { count: Number(p.picked) })
      : optionLabel(ctx, text(p, 'label'), text(p, 'optionId'))
  return t(key('notice.answered'), { label, key: undoKey() })
}

/** 紧凑牌堆撤销入口上的一句：和顶部通知同义，去掉「Z 撤销」（旁边就是撤销按钮） */
export function answerUndoText(ctx: TextCtx, notice: DeckNotice): string {
  const { t } = ctx
  const p = notice.params ?? {}
  if (notice.code === 'set-aside') {
    return p.hint !== undefined
      ? t(key('undo.setAsideHint'), { hint: text(p, 'hint') })
      : t(key('undo.setAside'))
  }
  if (p.rule !== undefined) return t(key('notice.answeredRule'), { rule: text(p, 'rule') })
  if (p.note !== undefined) return t(key('undo.answeredNote'), { note: text(p, 'note') })
  const label =
    p.picked !== undefined
      ? t(key('option.acceptPicked'), { count: Number(p.picked) })
      : optionLabel(ctx, text(p, 'label'), text(p, 'optionId'))
  return t(key('undo.answered'), { label })
}

/** 一条通知的整句文字 */
export function noticeText(ctx: TextCtx, notice: DeckNotice): string {
  const { t } = ctx
  const p = notice.params ?? {}
  switch (notice.code) {
    case 'set-aside':
      return p.hint !== undefined
        ? t(key('notice.setAsideHint'), { hint: text(p, 'hint'), key: undoKey() })
        : t(key('notice.setAside'), { key: undoKey() })
    case 'answered':
      return answeredText(ctx, p)
    case 'queued':
      return t(key(Number(p.count) > 1 ? 'notice.queuedBatch' : 'notice.queued'), {
        what: describeDrafts(ctx, p),
        seconds: Number(p.seconds),
        key: undoKey()
      })
    case 'sent':
      return Number(p.count) > 1
        ? t(key('notice.sentBatch'), { count: Number(p.count) })
        : t(key('notice.sent'), { what: describeDrafts(ctx, p) })
    case 'stopped-rest':
      return t(key('notice.stoppedRest'), {
        sentCount: Number(p.sentCount),
        sentTo: listOf(ctx, p.sentTo),
        unsentCount: Number(p.unsentCount),
        unsentTo: listOf(ctx, p.unsentTo)
      })
    case 'undone':
      return p.what === 'drafts'
        ? t(key('notice.undoneDrafts'), { what: describeDrafts(ctx, p) })
        : t(key('notice.undoneOption'), {
            label: optionLabel(ctx, text(p, 'label'), text(p, 'optionId'))
          })
    case 'undo-refused':
      return p.reason === 'sent'
        ? t(key('notice.refusedSent'), { what: describeDrafts(ctx, p) })
        : t(key('notice.refusedCommitted'))
    case 'nothing-to-undo':
      return t(key('notice.nothingToUndo'))
    case 'rejudging':
      return t(key('notice.rejudging'))
    case 'rejudge-withdrawn':
      return t(key('notice.rejudgeWithdrawn'), { reason: text(p, 'reason') })
    case 'rejudge-updated':
      return t(key('notice.rejudgeUpdated'), { reason: text(p, 'reason') })
    case 'stale':
      return t(key('notice.stale'), { basis: text(p, 'basis') })
    case 'asked':
      return t(key('notice.asked'))
    case 'conflict':
      return t(key(p.message ? 'notice.conflictMessage' : 'notice.conflict'), {
        title: text(p, 'title'),
        message: text(p, 'message')
      })
    case 'failed': {
      const partial = p.sentCount !== undefined
      const name = p.message
        ? partial
          ? 'notice.failedPartialMessage'
          : 'notice.failedMessage'
        : partial
          ? 'notice.failedPartial'
          : 'notice.failed'
      return t(key(name), {
        title: text(p, 'title'),
        message: text(p, 'message'),
        sentCount: Number(p.sentCount),
        unsentCount: Number(p.unsentCount)
      })
    }
    case 'empty':
      return t(key('headline.none'))
  }
}

/** 「5 件事需要我」，作答后「已处理 3 · 还剩 2」，全部答完「没有事情在等」 */
export function deckHeadline(ctx: TextCtx, state: Pick<DeckState, 'queue' | 'handled'>): string {
  const count = state.queue.length
  if (count === 0) return ctx.t(key('headline.none'))
  if (state.handled === 0) return ctx.t(key('headline.waiting'), { count })
  return ctx.t(key('headline.progress'), { handled: state.handled, count })
}

/** 来源行里的「多久以前」 */
export function agoText(ctx: TextCtx, sinceMs: number, nowMs: number): string {
  const minutes = (nowMs - sinceMs) / 60_000
  if (minutes < 1) return ctx.t(key('ago.now'))
  if (minutes < 60) return ctx.t(key('ago.minutes'), { n: Math.round(minutes) })
  if (minutes < 24 * 60) return ctx.t(key('ago.hours'), { n: Math.floor(minutes / 60) })
  return ctx.t(key('ago.days'), { n: Math.floor(minutes / (24 * 60)) })
}
