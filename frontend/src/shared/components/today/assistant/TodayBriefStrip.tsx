// 「今天」页主区最上方的简报条（阶段 2 契约 10.4）。
//
// 数据是简报和主动状态两路读取，都不是页面的必需内容：读不出来就不显示，不占位报错。
// 「打开」复用页面上已有的那副牌堆（由 TodaySurface 传入），本组件不另起牌堆、不另读决策队列。
// 数据到达时不移动焦点、不滚动页面；只有用户点「打开」才把焦点移进牌堆。

import { useEffect, useState, type RefObject } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AnimatePresence, motion } from 'motion/react'
import { useTranslation } from 'react-i18next'
import { CalendarClock, Inbox, Lightbulb, type LucideIcon } from 'lucide-react'

import {
  getBrief,
  getProactiveStatus,
  markBriefSeen,
  type BriefData,
  type BriefEntryDto,
  type ProactiveStatusData
} from '@shared/api/assistant'
import type { ProductDeck } from '@shared/components/matters/decisions/useProductDeck'
import { Button } from '@shared/components/ui/button'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { matterTitle } from '@shared/lib/matterTitle'
import { EASE_OUT, MOTION_TOKENS } from '@shared/lib/motion-tokens'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastInfo } from '@shared/state/toast'

import { CatchUpNote } from './CatchUpNote'

const PANEL_SPRING = { type: 'spring', ...MOTION_TOKENS.panel } as const
const STATUS_STALE_MS = 30_000
const STATUS_POLL_MS = 60_000
const BRIEF_STALE_MS = 60_000

const ENTRY_ICONS: Record<BriefEntryDto['type'], LucideIcon> = {
  suggestion: Lightbulb,
  decision: Inbox,
  due: CalendarClock
}

/** 已经播过依次显现的本地日：同一天只播一次，收起再展开、页面重进都不再播 */
const revealedDays = new Set<string>()

function BriefStripBody({
  deck,
  deckRootRef,
  onOpenMatter,
  onOpenSettings
}: {
  deck: ProductDeck
  deckRootRef: RefObject<HTMLDivElement | null>
  onOpenMatter: (publicId: string) => void
  onOpenSettings: () => void
}): React.ReactElement | null {
  const { t } = useTranslation()
  const client = useQueryClient()
  const reduceMotion = useReducedMotion()
  // query-optional: 简报条是附加信息，读不出来就不显示
  const statusQuery = useQuery({
    queryKey: qk.assistant.status(),
    queryFn: getProactiveStatus,
    staleTime: STATUS_STALE_MS,
    refetchInterval: STATUS_POLL_MS,
    refetchOnWindowFocus: true
  })
  // query-optional: 简报条是附加信息，读不出来就不显示
  const briefQuery = useQuery({
    queryKey: qk.assistant.brief(),
    queryFn: () => getBrief(),
    staleTime: BRIEF_STALE_MS,
    refetchOnWindowFocus: true
  })
  // null：跟随服务端的「已收起」；点摘要展开只改这个本地状态，不发请求
  const [expandedOverride, setExpandedOverride] = useState<boolean | null>(null)

  const seen = useMutation({
    mutationFn: (runId: number) => markBriefSeen(runId),
    onSuccess: (data) => {
      client.setQueryData<BriefData>(qk.assistant.brief(), (cur) =>
        cur ? { ...cur, seen_at_ms: cur.seen_at_ms ?? data.seen_at_ms } : cur
      )
      setExpandedOverride(null)
    },
    onError: (error) => toastFailure({ title: t('today.brief.seenFailed'), error, t })
  })

  const status = statusQuery.data
  const brief = briefQuery.data

  if (status?.paused === true) {
    return (
      <StripFrame>
        <div className="flex items-center gap-2">
          <p className="min-w-0 flex-1 text-aux text-ink-fg-2">{t('today.brief.paused')}</p>
          <SettingsButton onClick={onOpenSettings} />
        </div>
      </StripFrame>
    )
  }
  if (brief === undefined) return null

  const counts = brief.counts
  const runId = brief.run_id
  const issues = status === undefined ? null : <StatusIssues status={status} />
  const hasIssues = status !== undefined && statusHasIssues(status)

  if (counts === null || runId === null) {
    if (!hasIssues) return null
    return (
      <StripFrame>
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">{issues}</div>
          <SettingsButton onClick={onOpenSettings} />
        </div>
      </StripFrame>
    )
  }

  const expanded = expandedOverride ?? brief.seen_at_ms === null
  const countsText = t('today.brief.counts', {
    waiting: counts.decisions_waiting,
    suggestions: counts.suggestions_open,
    due: counts.due_today
  })

  const openEntry = (entry: BriefEntryDto): void => {
    if (entry.type === 'due') {
      if (entry.matter_public_id !== null) onOpenMatter(entry.matter_public_id)
      return
    }
    const card = deck.queue.cards.find((c) => c.id === entry.ref)
    if (deck.store === null || card === undefined) {
      toastInfo(t('today.brief.gone'))
      return
    }
    deck.store.promote(entry.ref, card)
    if (!deck.store.getState().queue.some((e) => e.card.id === entry.ref)) {
      toastInfo(t('today.brief.gone'))
      return
    }
    focusDeck(deckRootRef.current)
  }

  return (
    <StripFrame>
      {/* 不写 initial={false}：它会连带关掉里面重点行的依次显现 */}
      <AnimatePresence mode="wait">
        {expanded ? (
          <StripPanel key="expanded">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <h2 className="text-aux font-semibold text-ink-fg">{t('today.brief.title')}</h2>
                <p className="mt-0.5 text-aux text-ink-fg-2">{countsText}</p>
                {counts.deferred > 0 && (
                  <p className="mt-0.5 text-aux text-ink-fg-2">
                    {t('today.brief.deferred', { count: counts.deferred })}
                  </p>
                )}
                {hasIssues && <div className="mt-1">{issues}</div>}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 shrink-0 px-2"
                pending={seen.isPending}
                onClick={() => seen.mutate(runId)}
              >
                {t('today.brief.collapse')}
              </Button>
            </div>
            <BriefRows
              day={brief.local_day}
              entries={brief.top.slice(0, 3)}
              onOpen={openEntry}
              reduceMotion={reduceMotion}
            />
          </StripPanel>
        ) : (
          <StripPanel key="collapsed">
            <button
              type="button"
              aria-expanded={false}
              onClick={() => setExpandedOverride(true)}
              className="flex w-full items-center gap-2 text-left text-aux text-ink-fg-2 hover:text-ink-fg"
            >
              <span className="min-w-0 flex-1 truncate">
                {t('today.brief.summary', { counts: countsText })}
              </span>
              <span className="shrink-0 text-ink-fg-3">{t('today.brief.expand')}</span>
            </button>
          </StripPanel>
        )}
      </AnimatePresence>
    </StripFrame>
  )
}

/** 补课一行放在简报条最上面；简报条自己没有内容时它也照样出现 */
export function TodayBriefStrip(props: React.ComponentProps<typeof BriefStripBody>): React.ReactElement {
  return (
    <>
      <CatchUpNote className="mb-2" onReview={() => focusDeck(props.deckRootRef.current)} />
      <BriefStripBody {...props} />
    </>
  )
}

function StripFrame({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <section
      data-testid="today-brief-strip"
      className="mb-4 rounded-[var(--r-ctl)] border border-ink-border bg-ink-1 px-3 py-2.5"
    >
      {children}
    </section>
  )
}

/** 展开和收起共用的进出场：只动 transform 和 opacity，减少动效时没有位移 */
function StripPanel({ children }: { children: React.ReactNode }): React.ReactElement {
  const reduceMotion = useReducedMotion()
  return (
    <motion.div
      initial={reduceMotion ? false : { opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={reduceMotion ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, y: -4 }}
      transition={reduceMotion ? { duration: 0 } : PANEL_SPRING}
    >
      {children}
    </motion.div>
  )
}

function SettingsButton({ onClick }: { onClick: () => void }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <Button type="button" variant="ghost" size="sm" className="h-6 shrink-0 px-2" onClick={onClick}>
      {t('today.brief.openSettings')}
    </Button>
  )
}

function BriefRows({
  day,
  entries,
  onOpen,
  reduceMotion
}: {
  day: string
  entries: readonly BriefEntryDto[]
  onOpen: (entry: BriefEntryDto) => void
  reduceMotion: boolean
}): React.ReactElement | null {
  const { t } = useTranslation()
  // 挂载时决定播不播：之后同一天的再次展开读到的是「已播过」
  const [reveal] = useState(() => !reduceMotion && !revealedDays.has(day))
  useEffect(() => {
    revealedDays.add(day)
  }, [day])
  if (entries.length === 0) return null
  return (
    <ul className="mt-2 flex flex-col gap-1">
      {entries.map((entry, index) => {
        const Icon = ENTRY_ICONS[entry.type]
        return (
          <motion.li
            key={entry.ref}
            data-testid="brief-row"
            initial={reveal ? { opacity: 0, y: MOTION_TOKENS.reveal.rise } : false}
            animate={{ opacity: 1, y: 0 }}
            transition={
              reveal
                ? {
                    duration: MOTION_TOKENS.reveal.segment / 1000,
                    ease: EASE_OUT,
                    delay: (index * MOTION_TOKENS.reveal.gap) / 1000
                  }
                : { duration: 0 }
            }
            className="flex items-center gap-2.5 rounded-[var(--r-ctl)] bg-ink-fg/[0.035] px-2.5 py-1.5"
          >
            <Icon
              size={14}
              strokeWidth={2}
              className="shrink-0 text-ink-fg-3"
              aria-label={t(`today.brief.type.${entry.type}`)}
              role="img"
            />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-aux font-medium text-ink-fg">{entry.title}</span>
              {(entry.next_step !== null || entry.matter_title !== null) && (
                <span className="truncate text-aux text-ink-fg-2">
                  {entry.matter_title !== null &&
                    matterTitle(entry.matter_title, entry.matter_builtin, t)}
                  {entry.matter_title !== null && entry.next_step !== null && ' · '}
                  {entry.next_step !== null && t('today.brief.nextStep', { step: entry.next_step })}
                </span>
              )}
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-6 shrink-0 px-2"
              onClick={() => onOpen(entry)}
            >
              {t('today.brief.open')}
            </Button>
          </motion.li>
        )
      })}
    </ul>
  )
}

function statusHasIssues(status: ProactiveStatusData): boolean {
  return status.budget.blocked || status.triage.failed_today > 0
}

/** 状态问题的说明，文字按契约 6.7；错误码按纯文本、等宽小字 */
function StatusIssues({ status }: { status: ProactiveStatusData }): React.ReactElement {
  const { t } = useTranslation()
  const code = status.triage.last_status === 'failed' ? status.triage.last_error_code : null
  return (
    <div data-testid="brief-issues" className="flex flex-col gap-0.5 text-aux text-ink-fg-2">
      {status.budget.blocked && (
        <p>
          {t('today.brief.issue.budget', {
            limit: `$${status.budget.limit_usd.toFixed(2)}`,
            count: status.triage.queued
          })}
        </p>
      )}
      {status.triage.failed_today > 0 && (
        <p>
          {t('today.brief.issue.failed', { count: status.triage.failed_today })}
          {code !== null && (
            <>
              {' '}
              <code className="font-mono text-micro text-ink-fg-3">{code}</code>
            </>
          )}
        </p>
      )}
    </div>
  )
}

/** 把焦点移进牌堆；牌堆这一帧还没渲染出来（刚从空变成有卡）时等下一帧再试一次 */
function focusDeck(root: HTMLElement | null): void {
  const focus = (): boolean => {
    const el = root?.querySelector<HTMLElement>('[data-deck]')
    if (!el) return false
    el.focus({ preventScroll: true })
    root?.scrollIntoView?.({ block: 'nearest' })
    return true
  }
  if (!focus()) requestAnimationFrame(() => void focus())
}
