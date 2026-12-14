import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowDown,
  Calendar,
  CheckCircle2,
  ChevronRight,
  CircleHelp,
  Clock3,
  Quote,
  Sparkles,
  TriangleAlert,
  type LucideIcon
} from 'lucide-react'

import type { Matter, MatterAttentionSignal, MatterUpdate } from '@shared/api/types/matter'
import { useRegisterPaletteCommands } from '@shared/components/command/registerPaletteCommands'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useViewMemory } from '@shared/hooks/useViewMemory'
import {
  boardAttentionSignals,
  deriveFocusStats,
  formatMatterAgo,
  formatMatterDate,
  formatMatterDueRelative,
  isLiveMatter,
  isMatterDueSoon
} from '@shared/lib/matterDerive'
import { cn } from '@shared/lib/cn'

import { AttentionActions } from './attention'
import { ATTENTION_META, attentionTone } from './attentionMeta'
import { attentionReasonText } from './attentionReason'
import { MATTER_TAB_ICONS } from './matterListQuery'
import type { MatterQuickFilter } from './matterListQuery'
import type { MatterListPartial } from './useMatterListRows'
import { MatterPip } from './MatterPip'
import { BOARD_SIGNAL_ATTR, useBoardSignalKeys, type SignalAction } from './useMatterShortcuts'
import {
  MATTER_STATUS_ICONS,
  MATTER_STATUS_TONES,
  MATTER_TONE_TEXT_CLASS,
  matterDueTone
} from './matterVocab'

interface MatterFocusProps {
  matters: readonly Matter[]
  signals: readonly MatterAttentionSignal[]
  updates: ReadonlyMap<string, readonly MatterUpdate[]>
  /** 「此刻」：与清单同一份、按分钟走时（见 useMatterListRows）。 */
  now: number
  onSelect(matter: Matter): void
  onReview(matter: Matter, updateId: number): void
  onSignal(matterId: string, signalId: number, action: SignalAction): void
  /** V3-13 —— 看板定位改成分诊台：每个 tile 都是带筛选预设的列表入口（切到「事项」tab
   *  并套用对应快捷筛选），不再落到已退役的左轨 view。 */
  onJump(filter: MatterQuickFilter): void
  /** 需关注信号没加载出来：计数显示「—」，关注区出「加载失败 + 重试」，不说「没有待关注信号」。 */
  onRetryAttention?: () => void
  /** 更新提案没加载出来：计数显示「—」而不是 0。 */
  reviewUnavailable?: boolean
  /** 需关注信号 / 待审提案第一次还在读：计数显示「…」，关注区不说「全部处理完了」。 */
  attentionPending?: boolean
  reviewPending?: boolean
  /** 一个事项都没有时传：四个 0 换成「事项是什么、怎么建」。 */
  onCreateFirst?: () => void
  /** 没有活跃事项、但有已归档的：换成「都已归档」的说法，并给出查看入口。 */
  onOpenArchived?: () => void
  /** 没有活跃事项、查已归档又失败：说没能确认，给重新加载，不说「还没有事项」。 */
  onRetryArchived?: () => void
  /** 活跃事项还没全部加载：计数和各列表只覆盖已加载的部分，要说明。 */
  partial?: MatterListPartial | null
}

export function MatterFocus({
  matters,
  signals,
  updates,
  now,
  onSelect,
  onReview,
  onSignal,
  onJump,
  onRetryAttention,
  reviewUnavailable = false,
  attentionPending = false,
  reviewPending = false,
  onCreateFirst,
  onOpenArchived,
  onRetryArchived,
  partial = null
}: MatterFocusProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const locale = i18n.language || 'zh-CN'
  const live = matters.filter(isLiveMatter)
  const stats = deriveFocusStats(live, signals, updates, now)
  const attentionValue = onRetryAttention ? '—' : attentionPending ? '…' : stats.attentionCount
  const reviewValue = reviewUnavailable ? '—' : reviewPending ? '…' : stats.reviewCount
  const matterById = new Map(live.map((matter) => [matter.public_id, matter]))
  const attentionItems = boardAttentionSignals(signals, live).sort(
    (left, right) =>
      Number(attentionTone(right) === 'critical') - Number(attentionTone(left) === 'critical')
  )
  useBoardSignalKeys(attentionItems.length > 0, onSignal)
  // 去清单处理完再回来，滚动位置和 J/K 走到的信号行都还在。
  const boardRef = useRef<HTMLElement>(null)
  const { onScroll } = useViewMemory('matters:board', 'board', {
    scrollRef: boardRef,
    ready: !onCreateFirst,
    focusAttr: BOARD_SIGNAL_ATTR
  })
  // ⌘K 里的信号命令作用于焦点所在（或最近聚焦过）的信号行，没有就作用于第一行。
  const [focusedSignal, setFocusedSignal] = useState<string | null>(null)
  const signalKey = (signal: MatterAttentionSignal): string | null =>
    signal.id != null && signal.matter?.public_id ? `${signal.matter.public_id}#${signal.id}` : null
  const listed = attentionItems.filter((signal) => matterById.has(signal.matter?.public_id ?? ''))
  const paletteSignal =
    listed.find((signal) => signalKey(signal) === focusedSignal) ??
    listed.find((signal) => signal.id != null)
  const paletteMatter = matterById.get(paletteSignal?.matter?.public_id ?? '')
  const paletteReason = paletteSignal ? attentionReasonText(paletteSignal, t) : ''
  useRegisterPaletteCommands(
    'matters-board',
    paletteSignal && paletteMatter
      ? (
          [
            { action: 'resolved', shortcut: 'mattersSignalResolve' },
            { action: 'snoozed', shortcut: 'mattersSignalSnooze' },
            { action: 'dismissed', shortcut: 'mattersSignalDismiss' }
          ] as const
        ).map(({ action, shortcut }) => ({
          id: `signal-${action}`,
          label: t(`palette.commands.${shortcut}`, {
            reason: paletteReason || t(`matters.attention.kind.${paletteSignal.kind}`)
          }),
          keywords: [t(`matters.attention.${ATTENTION_VERB[action]}`)],
          shortcut,
          run: () => onSignal(paletteMatter.public_id, paletteSignal.id as number, action)
        }))
      : [],
    {
      title: t('palette.context.matter', { title: paletteMatter?.title ?? '' }),
      enabled: !onCreateFirst && paletteSignal !== undefined,
      root: boardRef
    }
  )
  const reviewItems = [...updates.entries()]
    .flatMap(([matterId, items]) =>
      items
        .filter((item) => item.review_status === 'pending')
        .map((update) => ({ matter: matterById.get(matterId), update }))
    )
    .filter((item): item is { matter: Matter; update: MatterUpdate } => item.matter != null)
  // V3-15 —— 与 tile 计数（deriveFocusStats.dueSoonCount）、清单 `due` 快捷条件共用同一个
  // 判据（`isMatterDueSoon`：7 天内到期、含已逾期），不再各自算一遍窗口。
  const dueSoon = live
    .filter(
      (matter) =>
        matter.status !== 'done' && matter.status !== 'canceled' && isMatterDueSoon(matter, now)
    )
    .sort((a, b) => (a.due_at ?? 0) - (b.due_at ?? 0))

  if (onCreateFirst) {
    const FirstRunIcon = MATTER_TAB_ICONS.list
    return (
      <section className="flex h-full flex-col overflow-y-auto p-5 scrollbar-thin">
        <EmptyState
          fill
          icon={<FirstRunIcon size={22} />}
          title={t(onOpenArchived ? 'matters.focus.allArchivedTitle' : 'matters.focus.firstRunTitle')}
          hint={t(
            onRetryArchived
              ? 'matters.focus.archivedUnknownHint'
              : onOpenArchived
                ? 'matters.focus.allArchivedHint'
                : 'matters.focus.firstRunHint'
          )}
          action={
            <div className="flex justify-center gap-2">
              {onRetryArchived ? (
                <button
                  type="button"
                  onClick={onRetryArchived}
                  className="rounded-[var(--r-ctl)] border border-ink-border px-3 py-2 text-body hover:bg-ink-3"
                >
                  {t('common.reload')}
                </button>
              ) : null}
              {onOpenArchived ? (
                <button
                  type="button"
                  onClick={onOpenArchived}
                  className="rounded-[var(--r-ctl)] border border-ink-border px-3 py-2 text-body hover:bg-ink-3"
                >
                  {t('matters.focus.openArchived')}
                </button>
              ) : null}
              {onRetryArchived ? null : (
                <button
                  type="button"
                  onClick={onCreateFirst}
                  className="rounded-[var(--r-ctl)] bg-coral/100 px-3 py-2 text-body font-medium text-accent-fg"
                >
                  {t('matters.create.submit')}
                </button>
              )}
            </div>
          }
        />
      </section>
    )
  }

  return (
    <section
      ref={boardRef}
      onScroll={(event) => onScroll(event.currentTarget.scrollTop)}
      onFocus={(event) => {
        const row = (event.target as Element).closest(`[${BOARD_SIGNAL_ATTR}]`)
        if (row) setFocusedSignal(row.getAttribute(BOARD_SIGNAL_ATTR))
      }}
      className="h-full overflow-y-auto p-5 scrollbar-thin"
    >
      <div className="mx-auto max-w-[880px] space-y-5">
        <header>
          <h1 className="text-subj font-semibold text-ink-fg">{t('matters.focus.title')}</h1>
          <p className="mt-1 text-body text-ink-fg-2">
            {t('matters.focus.summary', {
              ...stats,
              attentionCount: attentionValue,
              reviewCount: reviewValue
            })}
          </p>
          {partial ? (
            <p
              role={partial.failedReason !== undefined ? 'alert' : undefined}
              className={cn(
                'mt-1 text-aux',
                partial.failedReason !== undefined ? 'text-fail' : 'text-ink-fg-2'
              )}
            >
              {partial.failedReason !== undefined
                ? t('matters.list.autoLoadFailed', {
                    n: partial.count,
                    reason: partial.failedReason
                  })
                : t('matters.focus.partial', { count: partial.count })}{' '}
              <button
                type="button"
                aria-disabled={partial.loadingMore || undefined}
                aria-busy={partial.loadingMore || undefined}
                onClick={partial.loadingMore ? undefined : partial.onLoadMore}
                className="text-coral hover:underline aria-disabled:opacity-50"
              >
                {t(partial.failedReason !== undefined ? 'common.reload' : 'matters.focus.loadMore')}
              </button>
            </p>
          ) : null}
        </header>
        <div className="grid grid-cols-4 gap-3 max-[1000px]:grid-cols-2">
          {/* 需关注、待审阅数的是事项，与点进去的清单同一单位；信号和提案的条数放在副文案。 */}
          <StatTile
            label={t('matters.focus.attention')}
            value={onRetryAttention ? '—' : attentionPending ? '…' : stats.attentionMatterCount}
            detail={
              onRetryAttention || attentionPending || stats.attentionCount === 0
                ? undefined
                : t('matters.focus.signalCount', { count: stats.attentionCount })
            }
            hint={t('matters.focus.tileHint.attn')}
            icon={TriangleAlert}
            tone="critical"
            onClick={() => onJump('attn')}
          />
          <StatTile
            label={t('matters.focus.review')}
            value={reviewUnavailable ? '—' : reviewPending ? '…' : stats.reviewMatterCount}
            detail={
              reviewUnavailable || reviewPending || stats.reviewCount === 0
                ? undefined
                : t('matters.focus.proposalCount', { count: stats.reviewCount })
            }
            hint={t('matters.focus.tileHint.proposal')}
            icon={Sparkles}
            tone="info"
            onClick={() => onJump('proposal')}
          />
          <StatTile
            // V3-15 —— 与「临近到期」区、清单 `due` 快捷条件三处同一口径（7 天内到期含逾期，
            // `matterDerive.isMatterDueSoon` 单源），不再各自算一遍窗口。
            label={t('matters.focus.dueSoon')}
            value={stats.dueSoonCount}
            hint={t('matters.focus.tileHint.due')}
            icon={Clock3}
            tone="warn"
            onClick={() => onJump('due')}
          />
          <StatTile
            // V3-13 —— 第四 tile 从「健康活跃率」（看了不产生动作）换成「缺少下一步」计数：
            // 四个 tile 的预设钉死为 attn / proposal / due / nonext。判据 = nextAction().kind
            // === 'missing'（deriveFocusStats.missingNextCount，按 kind 不按文案）。
            label={t('matters.focus.nonext')}
            value={stats.missingNextCount}
            hint={t('matters.focus.tileHint.nonext')}
            icon={CircleHelp}
            tone="warn"
            onClick={() => onJump('nonext')}
          />
        </div>

        {reviewItems.length > 0 ? (
          <section>
            <SectionTitle>{t('matters.focus.reviewSection')}</SectionTitle>
            <div className="space-y-2">
              {reviewItems.map(({ matter, update }) => {
                const sources = update.changes.reduce(
                  (count, change) => count + (change.sources?.length ?? 0),
                  0
                )
                const hasField = update.changes.some((change) => change.kind === 'field')
                return (
                  <button
                    key={update.id}
                    type="button"
                    onClick={() => onReview(matter, update.id)}
                    className="w-full rounded-[var(--r-card)] border border-ai/25 bg-ai/[0.06] p-4 text-left hover:bg-ai/10"
                  >
                    <div className="flex items-center gap-3">
                      <span className="grid size-8 place-items-center rounded-lg bg-ai/15 text-ai">
                        <Sparkles size={16} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <strong className="block truncate text-body">{matter.title}</strong>
                        <span className="text-meta text-ink-fg-2">
                          <span className="font-mono">{matter.public_id}</span> ·{' '}
                          {formatMatterAgo(update.created_at, now, locale)}
                        </span>
                      </span>
                      <ChevronRight size={16} className="text-ai" />
                    </div>
                    <p className="mt-3 line-clamp-2 text-body text-ink-fg-1">{update.summary}</p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Chip tone="info">
                        {t('matters.focus.changeCount', { count: update.change_count })}
                      </Chip>
                      {hasField ? (
                        <Chip tone="warn">
                          <ArrowDown size={10} />
                          {t('matters.focus.hasField')}
                        </Chip>
                      ) : null}
                      {sources > 0 ? (
                        <Chip tone="neutral">
                          <Quote size={10} />
                          {t('matters.focus.sourceCount', { count: sources })}
                        </Chip>
                      ) : null}
                    </div>
                  </button>
                )
              })}
            </div>
          </section>
        ) : null}

        <section>
          <SectionTitle aside={t('matters.focus.attentionHint')}>
            {t('matters.focus.attentionSection')}
          </SectionTitle>
          {attentionItems.length > 0 ? (
            <div className="divide-y divide-ink-border rounded-[var(--r-card)] border border-ink-border bg-ink-1/75">
              {attentionItems.map((signal, index) => {
                const matter = matterById.get(signal.matter?.public_id ?? '')
                if (!matter) return null
                const tone = attentionTone(signal)
                const Icon = ATTENTION_META[signal.kind].icon
                return (
                  <div
                    key={signal.id ?? `${signal.kind}-${index}`}
                    data-board-signal={signalKey(signal) ?? undefined}
                    // 回到看板时焦点要能落回这一行（行本身不在 Tab 序列里）。
                    tabIndex={-1}
                    className="flex items-center gap-3 px-3 py-3 outline-none focus-visible:bg-ink-3"
                  >
                    <span
                      className={cn(
                        'grid size-[22px] shrink-0 place-items-center rounded',
                        tone === 'critical'
                          ? 'bg-fail/12 text-fail'
                          : tone === 'warn'
                            ? 'bg-warn/12 text-warn'
                            : 'bg-ai/12 text-ai'
                      )}
                    >
                      <Icon size={13} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-body">{attentionReasonText(signal, t)}</span>
                      <span className="mt-0.5 flex items-center gap-1.5 text-meta text-ink-fg-2">
                        <button
                          type="button"
                          onClick={() => onSelect(matter)}
                          className="truncate text-ai hover:underline"
                        >
                          {matter.title}
                        </button>
                        <span className="font-mono">{matter.public_id}</span>
                        <span>
                          ·{' '}
                          {formatMatterAgo(
                            signal.last_observed_at ?? signal.first_opened_at ?? now,
                            now,
                            locale
                          )}
                        </span>
                      </span>
                    </span>
                    <span>
                      <AttentionActions
                        matterId={matter.public_id}
                        signal={signal}
                        onAction={onSignal}
                        compact
                        withShortcuts
                      />
                    </span>
                  </div>
                )
              })}
            </div>
          ) : onRetryAttention ? (
            <QueryErrorState
              title={t('matters.error.attentionTitle')}
              hint={t('matters.error.attentionHint')}
              onRetry={onRetryAttention}
            />
          ) : attentionPending ? (
            <div
              aria-busy="true"
              className="h-24 animate-pulse rounded-[var(--r-card)] border border-ink-border bg-ink-2/60"
            />
          ) : (
            <EmptyState
              icon={<CheckCircle2 size={22} className="text-ok" />}
              title={t('matters.focus.attentionEmpty')}
              hint={t('matters.focus.attentionEmptyDetail')}
            />
          )}
        </section>

        <section>
          <SectionTitle>{t('matters.focus.dueSection')}</SectionTitle>
          {dueSoon.length > 0 ? (
            <div className="divide-y divide-ink-border rounded-[var(--r-card)] border border-ink-border bg-ink-1/75">
              {dueSoon.map((matter) => {
                // 设计 §2.5：52px 的 mono **短**文案（相对天数，不带「到期」二字 —— 整段
                // 标题已经写着「临近到期」了），tone 走与清单行同一支 `matterDueTone`，
                // neutral 档染 info（这一段里“还早”不是灰噪音，是可以先放一放的信息）。
                const tone = matterDueTone(matter.due_at, now)
                const StatusIcon = MATTER_STATUS_ICONS[matter.status]
                return (
                  <button
                    key={matter.public_id}
                    type="button"
                    onClick={() => onSelect(matter)}
                    className="flex w-full items-center gap-3 px-3 py-3 text-left hover:bg-ink-3"
                  >
                    <span
                      title={formatMatterDate(matter.due_at as number, locale)}
                      className={cn(
                        'w-[52px] shrink-0 font-mono text-meta tabular-nums',
                        tone === null || tone === 'neutral'
                          ? 'text-ai'
                          : MATTER_TONE_TEXT_CLASS[tone]
                      )}
                    >
                      {formatMatterDueRelative(matter.due_at as number, now, locale)}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-body">{matter.title}</span>
                    <MatterPip tone={MATTER_STATUS_TONES[matter.status]} icon={StatusIcon}>
                      {t(`matters.status.${matter.status}`)}
                    </MatterPip>
                    <span className="font-mono text-meta text-ink-fg-2">{matter.public_id}</span>
                  </button>
                )
              })}
            </div>
          ) : (
            <EmptyState icon={<Calendar size={22} className="text-ok" />} title={t('matters.focus.dueEmpty')} />
          )}
        </section>
      </div>
    </section>
  )
}

const ATTENTION_VERB = { resolved: 'resolve', snoozed: 'snooze', dismissed: 'dismiss' } as const

function StatTile({
  label,
  value,
  detail,
  hint,
  icon: Icon,
  tone,
  onClick
}: {
  label: string
  value: number | string
  /** 数值下面的补充说明（如信号条数）。 */
  detail?: string
  /** 点了会去哪：悬停提示和读屏名称都用它。 */
  hint: string
  icon: LucideIcon
  tone: 'critical' | 'info' | 'warn' | 'success'
  onClick?: () => void
}): React.ReactElement {
  const colors =
    tone === 'critical'
      ? 'text-fail'
      : tone === 'warn'
        ? 'text-warn'
        : tone === 'success'
          ? 'text-ok'
          : 'text-ai'
  const Tag = onClick ? 'button' : 'div'
  return (
    <HoverTip text={hint} className="flex">
      <Tag
        {...(onClick ? { type: 'button' as const, onClick } : {})}
        aria-label={[`${value} ${label}`, detail, hint].filter(Boolean).join(' · ')}
        className="w-full rounded-[var(--r-card)] border border-ink-border bg-ink-1/75 p-4 text-left hover:bg-ink-2"
      >
        {/* 设计 §7.2：语义色从图标扩到数值 —— 数字才是一眼要读的东西，
          只给图标上色等于把语义放在了视线的次要位置。 */}
        <div className="flex items-center justify-between">
          <strong className={cn('text-[24px] leading-none', colors)}>{value}</strong>
          <Icon size={17} className={colors} />
        </div>
        <p className="mt-2 text-meta text-ink-fg-2">{label}</p>
        {detail ? <p className="mt-0.5 text-micro text-ink-fg-3">{detail}</p> : null}
      </Tag>
    </HoverTip>
  )
}
function SectionTitle({
  children,
  aside
}: {
  children: React.ReactNode
  aside?: string
}): React.ReactElement {
  return (
    <h2 className="mb-2 flex items-center justify-between text-meta font-semibold uppercase tracking-[0.08em] text-ink-fg-2">
      <span>{children}</span>
      {aside ? (
        <span className="font-normal normal-case tracking-normal text-ink-fg-3">{aside}</span>
      ) : null}
    </h2>
  )
}
function Chip({
  children,
  tone
}: {
  children: React.ReactNode
  tone: 'info' | 'warn' | 'neutral'
}): React.ReactElement {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-2 py-1 text-meta',
        tone === 'info'
          ? 'bg-ai/10 text-ai'
          : tone === 'warn'
            ? 'bg-warn/10 text-warn'
            : 'bg-ink-3 text-ink-fg-2'
      )}
    >
      {children}
    </span>
  )
}
