// 读模型条目（GET /api/decisions）到牌面视图模型（契约 3.3）。纯函数。
// 阶段 1 只产出 review、reminder、answer、approve 四种卡，不填可选块，links 为空数组，
// 来源入口只有 open 选项。
//
// S4：answerable 不是 yes 时，选项里只有 open（no）或 retry 和 open（unknown），
// 没有任何作答类选项，freeText 为假。批准类的卡在阶段 1 不产出批准选项，主选项是打开
// 现有审批卡（Q3 的默认值）。
// S5：标题、问题、选项文字、事项名、工具名都来自不可信内容，这里只当作纯文本搬运。

import type { TFunction } from 'i18next'

import { toolTitle } from '@shared/components/chat/tool_steps'
import { attentionReasonText } from '@shared/components/matters/attentionReason'

import type {
  DecisionCardModel,
  DecisionItemDto,
  DecisionOptionModel,
  DecisionOptionRole,
  DecisionOptionTone,
  DecisionSurface,
  DecisionVerb
} from './types'

/** 已知触发方式的文案键；认不出的用 other（同 todayGroups.ts 的 TRIGGER_LABEL_KEY） */
const TRIGGER_KEY: Readonly<Record<string, string>> = {
  manual: 'decisions.trigger.manual',
  cron: 'decisions.trigger.cron',
  schedule: 'decisions.trigger.schedule',
  email_filter: 'decisions.trigger.emailFilter',
  calendar_event_change: 'decisions.trigger.calendarChange',
  calendar_before_start: 'decisions.trigger.calendarBefore'
}

export interface ToDecisionCardOptions {
  /** ISO 时刻转成界面语言的本地时间；不给时只写触发方式，不写时刻 */
  formatDateTime?: (iso: string) => string
  /** 牌堆所在的页面，缺省是「今天」页 */
  surface?: DecisionSurface
}

function option(
  id: string,
  label: string,
  role: DecisionOptionRole,
  tone: DecisionOptionTone,
  verb?: DecisionVerb
): DecisionOptionModel {
  return verb ? { id, label, tone, role, verb } : { id, label, tone, role }
}

function nonEmpty(lines: readonly string[]): string[] {
  return lines.filter((line) => line.length > 0)
}

/**
 * 去来源的选项。事项页上：提醒卡不出（去的就是当前页面）；提案卡打开的是审阅弹窗，
 * 文案不提事项页
 */
function openOptions(
  dto: DecisionItemDto,
  t: TFunction,
  surface: DecisionSurface
): DecisionOptionModel[] {
  const onMatter = surface === 'matter'
  if (onMatter && dto.kind === 'reminder') return []
  const key =
    dto.kind === 'approve'
      ? 'decisions.option.openApproval'
      : dto.kind === 'review'
        ? onMatter
          ? 'decisions.option.reviewItems'
          : 'decisions.option.openReview'
        : 'decisions.option.openMatter'
  return [option('open', t(key), 'open', 'quiet')]
}

interface Face {
  title: string
  context: string[]
  options: DecisionOptionModel[]
  recommendedId: string | null
}

function reviewFace(dto: DecisionItemDto, t: TFunction, surface: DecisionSurface): Face {
  const review = dto.review
  const parts = review ? [t('decisions.review.changes', { count: review.change_count })] : []
  if (review?.confidence != null) {
    parts.push(t('decisions.review.confidence', { percent: Math.round(review.confidence * 100) }))
  }
  return {
    title: review?.summary || t('decisions.review.fallbackTitle'),
    context: nonEmpty([dto.matter?.title ?? '', parts.join(' · ')]),
    options: [
      option('accept', t('decisions.option.accept'), 'commit', 'default', 'accept'),
      option('reject', t('decisions.option.reject'), 'commit', 'quiet', 'reject'),
      ...openOptions(dto, t, surface)
    ],
    recommendedId: 'accept'
  }
}

function reminderFace(dto: DecisionItemDto, t: TFunction, surface: DecisionSurface): Face {
  const reminder = dto.reminder
  const reason = reminder
    ? attentionReasonText({ kind: reminder.attention_kind, reason: reminder.reason }, t) ||
      t(`matters.attention.kind.${reminder.attention_kind}`)
    : ''
  return {
    title: dto.matter?.title || t('decisions.reminder.fallbackTitle'),
    context: nonEmpty([reason]),
    options: [
      option('resolve', t('decisions.option.resolve'), 'commit', 'default', 'resolve'),
      option('snooze', t('decisions.option.snooze'), 'later', 'default', 'snooze'),
      option('dismiss', t('decisions.option.dismiss'), 'commit', 'quiet', 'dismiss'),
      ...openOptions(dto, t, surface)
    ],
    recommendedId: null
  }
}

function answerFace(dto: DecisionItemDto, t: TFunction): Face {
  const answer = dto.answer
  return {
    title: answer?.item_title || dto.matter?.title || '',
    context: [answer?.question || t('decisions.answer.fallbackQuestion')],
    options: (answer?.options ?? []).map((label, index) => ({
      ...option(`reply-${index}`, label, 'commit', 'default', 'reply'),
      pickIndex: index
    })),
    recommendedId: null
  }
}

function approveFace(dto: DecisionItemDto, t: TFunction, opts: ToDecisionCardOptions): Face {
  const approve = dto.approve
  const lines: string[] = []
  if (approve?.tool_name) {
    lines.push(t('decisions.approve.tool', { tool: toolTitle(approve.tool_name, t).text }))
  }
  if (approve?.destructive) lines.push(t('decisions.approve.destructive'))
  if (approve?.trigger_kind) {
    const trigger = t(TRIGGER_KEY[approve.trigger_kind] ?? 'decisions.trigger.other')
    const iso = approve.trigger_fired_at_iso
    const at = iso && opts.formatDateTime ? opts.formatDateTime(iso) : ''
    lines.push(
      at
        ? t('decisions.approve.triggerAt', { trigger, at })
        : t('decisions.approve.trigger', { trigger })
    )
  }
  return {
    title: approve?.agent_title || approve?.session_title || t('decisions.approve.fallbackTitle'),
    context: lines,
    options: openOptions(dto, t, opts.surface ?? 'today'),
    // Enter 打开审批卡，批准在审批卡上完成（契约 3.3）；不可作答时由 toDecisionCard 置回 null
    recommendedId: 'open'
  }
}

function viaOf(dto: DecisionItemDto, t: TFunction): string {
  if (dto.kind !== 'approve') return t(`decisions.via.${dto.kind}`)
  return dto.approve?.approval_source === 'chat_session'
    ? t('decisions.via.chatSession')
    : t('decisions.via.agentRun')
}

export function toDecisionCard(
  dto: DecisionItemDto,
  t: TFunction,
  opts: ToDecisionCardOptions = {}
): DecisionCardModel {
  const surface = opts.surface ?? 'today'
  const face =
    dto.kind === 'review'
      ? reviewFace(dto, t, surface)
      : dto.kind === 'reminder'
        ? reminderFace(dto, t, surface)
        : dto.kind === 'answer'
          ? answerFace(dto, t)
          : approveFace(dto, t, opts)
  const answerable = dto.answerable === 'yes'
  const reason = dto.answerable_reason
  const base = {
    id: dto.id,
    kind: dto.kind,
    bucket: dto.bucket,
    urgency: dto.urgency,
    answerable: dto.answerable,
    answerableReason: reason,
    source: {
      matterTitle: dto.matter?.title ?? '',
      via: viaOf(dto, t),
      sinceMs: dto.waiting_since_ms
    },
    matterId: dto.matter?.public_id ?? null,
    title: face.title,
    links: [],
    dto
  }
  if (answerable) {
    return {
      ...base,
      context: face.context,
      recommendedId: face.recommendedId,
      options: face.options,
      freeText: dto.kind === 'answer'
    }
  }
  const reasonLine = reason ? [t(`decisions.reason.${reason}`)] : []
  return {
    ...base,
    context: [...reasonLine, ...face.context],
    recommendedId: null,
    options:
      dto.answerable === 'unknown'
        ? [
            option('retry', t('decisions.option.retry'), 'retry', 'default'),
            ...openOptions(dto, t, surface)
          ]
        : openOptions(dto, t, surface),
    freeText: false
  }
}
