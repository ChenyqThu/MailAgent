// 读模型条目（GET /api/decisions）到牌面视图模型（契约 3.3）。纯函数。
// 阶段 1 只产出 review、reminder、answer、approve 四种卡，不填可选块，links 为空数组，
// 来源入口只有 open 选项。阶段 2 加第五种 start（助手建议，阶段 2 契约 4.4），阶段 6 加第六种
// close（确认关闭，阶段 6 契约 3.4），第七种 send（助手写好的回信，唯一带对外选项和草稿的一种）。
//
// S4：answerable 不是 yes 时，选项里只有 open（no）或 retry 和 open（unknown），
// 没有任何作答类选项，freeText 为假。批准类的卡在阶段 1 不产出批准选项，主选项是打开
// 现有审批卡（Q3 的默认值）。
// S5：标题、问题、选项文字、事项名、工具名都来自不可信内容，这里只当作纯文本搬运。
// 建议的 title、why、next_step、new_matter_title 是模型输出，同样只当纯文本（阶段 2 契约 S7）。
// 确认关闭卡的行动项标题同样只当纯文本（阶段 6 契约 3.7）。

import type { TFunction } from 'i18next'

import { toolTitle } from '@shared/components/chat/tool_steps'
import { attentionReasonText } from '@shared/components/matters/attentionReason'
import { describeError } from '@shared/lib/describeError'
import { matterTitle } from '@shared/lib/matterTitle'

import type {
  DecisionCardModel,
  DecisionDraft,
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

function matterName(dto: DecisionItemDto, t: TFunction): string {
  return dto.matter ? matterTitle(dto.matter.title, dto.matter.builtin, t) : ''
}

function nonEmpty(lines: readonly string[]): string[] {
  return lines.filter((line) => line.length > 0)
}

/**
 * 去来源的选项。事项页上：提醒卡、确认关闭卡、回信卡不出（去的就是当前页面）；提案卡打开的是审阅弹窗，
 * 文案不提事项页。建议卡只在「今天」页、且建议落在已有事项上时出（新事项还不存在，收集箱里
 * 也没有和这条建议有关的内容可看）。
 * 确认关闭卡有多条时叫「逐个看」：去事项页逐条标完成
 */
function openOptions(
  dto: DecisionItemDto,
  t: TFunction,
  surface: DecisionSurface
): DecisionOptionModel[] {
  const onMatter = surface === 'matter'
  if (onMatter && (dto.kind === 'reminder' || dto.kind === 'close' || dto.kind === 'send')) {
    return []
  }
  if (
    dto.kind === 'start' &&
    (onMatter || dto.start?.suggestion_kind !== 'task' || dto.matter?.builtin === 'inbox')
  ) {
    return []
  }
  const key =
    dto.kind === 'approve'
      ? 'decisions.option.openApproval'
      : dto.kind === 'review'
        ? onMatter
          ? 'decisions.option.reviewItems'
          : 'decisions.option.openReview'
        : dto.kind === 'close' && (dto.close?.items.length ?? 0) > 1
          ? 'decisions.option.closeReview'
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
    context: nonEmpty([matterName(dto, t), parts.join(' · ')]),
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
    title: matterName(dto, t) || t('decisions.reminder.fallbackTitle'),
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
    title: answer?.item_title || matterName(dto, t),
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

/** 背景行最多列几条行动项标题，其余合成「还有 {m} 件」 */
const CONTEXT_TITLES = 3

function itemTitleLines(items: readonly { item_title: string }[], t: TFunction): string[] {
  const rest = items.length - CONTEXT_TITLES
  return [
    ...items.slice(0, CONTEXT_TITLES).map((item) => item.item_title),
    ...(rest > 0 ? [t('decisions.close.more', { count: rest })] : [])
  ]
}

/** 整理收集箱的提议：把同一主题的任务归成一个新事项，背景行列出会移过去的任务 */
function organizeFace(start: NonNullable<DecisionItemDto['start']>, t: TFunction): Face {
  return {
    title: t('decisions.start.organizeTitle', {
      title: start.new_matter_title ?? '',
      count: start.organize_items.length
    }),
    context: itemTitleLines(start.organize_items, t),
    options: [
      option('organize', t('decisions.option.organize'), 'commit', 'default', 'accept'),
      option('decline', t('decisions.option.decline'), 'commit', 'quiet', 'decline'),
      option('later', t('decisions.option.later'), 'later', 'default')
    ],
    recommendedId: 'organize'
  }
}

/**
 * 建议卡（阶段 2 契约 4.4）。两个「开始」里 proposed_owner 那一项排第一，并作为推荐项；
 * 没有自由输入，也没有对外选项
 */
function startFace(dto: DecisionItemDto, t: TFunction, surface: DecisionSurface): Face {
  const start = dto.start
  if (start?.suggestion_kind === 'organize') return organizeFace(start, t)
  const me = option('start-me', t('decisions.option.startMe'), 'commit', 'default', 'start')
  const agent = option(
    'start-agent',
    t('decisions.option.startAgent'),
    'commit',
    'default',
    'start'
  )
  const agentFirst = start?.proposed_owner === 'agent'
  // 已有事项的名字在卡头的来源行里，背景行不重复；紧凑牌堆的第一行因此是 why
  const newMatter =
    start?.suggestion_kind === 'matter' && start.new_matter_title
      ? t('decisions.start.newMatter', { title: start.new_matter_title })
      : ''
  return {
    title: start?.title ?? '',
    context: nonEmpty([
      newMatter,
      start?.why ?? '',
      start?.next_step ? t('decisions.start.nextStep', { step: start.next_step }) : ''
    ]),
    options: [
      ...(agentFirst ? [agent, me] : [me, agent]),
      option('decline', t('decisions.option.decline'), 'commit', 'quiet', 'decline'),
      option('later', t('decisions.option.later'), 'later', 'default'),
      ...openOptions(dto, t, surface)
    ],
    recommendedId: agentFirst ? agent.id : me.id
  }
}

/**
 * 确认关闭卡（阶段 6 契约 3.4）。「关闭」发 accept、「不用了」发 decline；没有自由输入，
 * 「放一边」走牌堆现有的本地移走
 */
function closeFace(dto: DecisionItemDto, t: TFunction, surface: DecisionSurface): Face {
  const items = dto.close?.items ?? []
  const one = items.length === 1
  return {
    title: one
      ? t('decisions.close.titleOne', { title: items[0]!.item_title })
      : t('decisions.close.titleMany', { count: items.length }),
    context: one ? [t('decisions.close.seen')] : itemTitleLines(items, t),
    options: [
      option(
        'close',
        t(one ? 'decisions.option.close' : 'decisions.option.closeAll'),
        'commit',
        'default',
        'accept'
      ),
      option('decline', t('decisions.option.closeDecline'), 'commit', 'quiet', 'decline'),
      ...openOptions(dto, t, surface)
    ],
    recommendedId: 'close'
  }
}

/**
 * 助手写好的回信。全文、收件人和主题在草稿块里；「改一下」「放一边」是牌面的通用出口。
 * 「不用这份」只作废回信，任务还在
 */
function sendFace(dto: DecisionItemDto, t: TFunction, surface: DecisionSurface): Face {
  const send = dto.send
  const sender = send?.source_sender || t('decisions.send.unknownSender')
  return {
    title: send?.item_title ?? '',
    context: nonEmpty([
      send?.source_excerpt
        ? t('decisions.send.original', { sender, text: send.source_excerpt })
        : '',
      send?.error_code
        ? t('decisions.send.failed', {
            reason: describeError({ code: send.error_code, message: send.error_message }, t).message
          })
        : ''
    ]),
    options: [
      option('send', t('decisions.option.send'), 'outbound', 'default'),
      option('drop', t('decisions.option.drop'), 'commit', 'quiet', 'decline'),
      ...openOptions(dto, t, surface)
    ],
    recommendedId: 'send'
  }
}

function draftsOf(dto: DecisionItemDto, t: TFunction): DecisionDraft[] {
  const send = dto.send
  if (!send) return []
  const id = String(send.draft_id)
  if (send.channel === 'teams') {
    return [
      {
        id,
        channel: 'teams',
        to: [send.source_sender || t('decisions.send.unknownSender')],
        ...(send.conversation_name ? { conversation: send.conversation_name } : {}),
        body: send.body
      }
    ]
  }
  return [
    {
      id,
      channel: 'email',
      to: send.to,
      cc: send.cc,
      ...(send.subject ? { subject: send.subject } : {}),
      body: send.body,
      attachments: send.attachments.map((file) => ({
        filename: file.filename,
        sizeBytes: file.size_bytes
      }))
    }
  ]
}

/** 建议卡的来源行按信号来源分四种 */
const START_VIA_KEY: Readonly<
  Record<NonNullable<DecisionItemDto['start']>['source_kind'], string>
> = {
  email: 'decisions.via.startEmail',
  teams: 'decisions.via.startTeams',
  quick_add: 'decisions.via.startQuickAdd',
  calendar: 'decisions.via.startCalendar'
}

function viaOf(dto: DecisionItemDto, t: TFunction): string {
  if (dto.start?.suggestion_kind === 'organize') return t('decisions.via.startOrganize')
  if (dto.kind === 'start') return dto.start ? t(START_VIA_KEY[dto.start.source_kind]) : ''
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
          : dto.kind === 'start'
            ? startFace(dto, t, surface)
            : dto.kind === 'close'
              ? closeFace(dto, t, surface)
              : dto.kind === 'send'
                ? sendFace(dto, t, surface)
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
      matterTitle: matterName(dto, t),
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
      freeText: dto.kind === 'answer',
      ...(dto.kind === 'send' ? { drafts: draftsOf(dto, t) } : {})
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
