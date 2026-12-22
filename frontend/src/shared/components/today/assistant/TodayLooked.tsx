// 「看了什么」展开的内容：邮件、Teams、日程各一行，下面是今天的简报（阶段 2 契约 10.4）。
//
// 只在展开时挂载，挂上就把简报标记为看过。「打开」复用页面上已有的那副牌堆（由 TodaySurface
// 传入），这里不另起牌堆、不另读决策队列。

import { useEffect, useRef, type ComponentType, type RefObject } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { getBrief, markBriefSeen, type BriefData, type BriefEntryDto } from '@shared/api/assistant'
import {
  CalendarClockIcon,
  InboxIcon,
  LightbulbIcon,
  type AnimatedIconProps
} from '@shared/components/icons'
import type { ProductDeck } from '@shared/components/matters/decisions/useProductDeck'
import { Button } from '@shared/components/ui/button'
import { matterTitle } from '@shared/lib/matterTitle'
import { qk } from '@shared/lib/queryKeys'
import { toastInfo } from '@shared/state/toast'

import { lookedLine, type TodayLooked as Looked, type TodayMeetings } from '../todayLooked'
import { focusDeck } from './focusDeck'

const BRIEF_STALE_MS = 60_000

const ENTRY_ICONS: Record<BriefEntryDto['type'], ComponentType<AnimatedIconProps>> = {
  suggestion: LightbulbIcon,
  decision: InboxIcon,
  due: CalendarClockIcon
}

interface Props {
  /** null = 没读出来 */
  looked: Looked | null
  meetings: TodayMeetings | null
  deck: ProductDeck
  deckRootRef: RefObject<HTMLDivElement | null>
  onOpenMatter: (publicId: string) => void
}

export function TodayLooked({ looked, meetings, ...brief }: Props): React.ReactElement {
  const { t } = useTranslation()
  const failed = t('today.looked.failed')
  const rows = [
    ['email', looked === null ? failed : lookedLine(looked.email, t)],
    ['teams', looked === null ? failed : lookedLine(looked.teams, t)],
    [
      'calendar',
      meetings === null
        ? failed
        : meetings.total === 0
          ? t('today.looked.noMeetings')
          : t('today.looked.meetingsLeft', {
              ended: meetings.total - meetings.left,
              left: meetings.left
            })
    ]
  ] as const
  return (
    <>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 pt-2.5 text-aux">
        {rows.map(([source, text]) => (
          <div key={source} className="contents">
            <dt className="text-ink-fg-3">{t(`today.looked.source.${source}`)}</dt>
            <dd className="text-ink-fg-2">{text}</dd>
          </div>
        ))}
      </dl>
      <TodayBrief {...brief} />
    </>
  )
}

function TodayBrief({
  deck,
  deckRootRef,
  onOpenMatter
}: Pick<Props, 'deck' | 'deckRootRef' | 'onOpenMatter'>): React.ReactElement | null {
  const { t } = useTranslation()
  const client = useQueryClient()
  // query-optional: 简报是附加信息，读不出来就不显示
  const { data: brief } = useQuery({
    queryKey: qk.assistant.brief(),
    queryFn: () => getBrief(),
    staleTime: BRIEF_STALE_MS,
    refetchOnWindowFocus: true
  })

  const unseen = brief !== undefined && brief.seen_at_ms === null ? brief.run_id : null
  const marked = useRef<number | null>(null)
  useEffect(() => {
    if (unseen === null || marked.current === unseen) return
    marked.current = unseen
    markBriefSeen(unseen).then(
      (data) =>
        client.setQueryData<BriefData>(qk.assistant.brief(), (cur) =>
          cur ? { ...cur, seen_at_ms: cur.seen_at_ms ?? data.seen_at_ms } : cur
        ),
      // 没记上不影响看，下次展开再记。
      () => undefined
    )
  }, [unseen, client])

  if (brief === undefined || brief.counts === null || brief.run_id === null) return null
  const { counts } = brief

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
    <section data-testid="today-brief" className="pt-3 text-aux text-ink-fg-2">
      <h2 className="font-semibold text-ink-fg">{t('today.brief.title')}</h2>
      <p className="mt-0.5">
        {t('today.brief.counts', {
          waiting: counts.decisions_waiting,
          suggestions: counts.suggestions_open,
          due: counts.due_today
        })}
      </p>
      {counts.deferred > 0 && (
        <p className="mt-0.5">{t('today.brief.deferred', { count: counts.deferred })}</p>
      )}
      {brief.top.length > 0 && (
        <ul className="mt-2 flex flex-col gap-1">
          {brief.top.slice(0, 3).map((entry) => (
            <BriefRow key={entry.ref} entry={entry} onOpen={() => openEntry(entry)} />
          ))}
        </ul>
      )}
    </section>
  )
}

function BriefRow({
  entry,
  onOpen
}: {
  entry: BriefEntryDto
  onOpen: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const Icon = ENTRY_ICONS[entry.type]
  return (
    <li
      data-testid="brief-row"
      className="flex items-center gap-2.5 rounded-[var(--r-ctl)] bg-ink-fg/[0.035] px-2.5 py-1.5"
    >
      <span
        role="img"
        aria-label={t(`today.brief.type.${entry.type}`)}
        className="shrink-0 text-ink-fg-3"
      >
        <Icon size={14} strokeWidth={2} active={false} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium text-ink-fg">{entry.title}</span>
        {(entry.next_step !== null || entry.matter_title !== null) && (
          <span className="truncate">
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
        onClick={onOpen}
      >
        {t('today.brief.open')}
      </Button>
    </li>
  )
}
