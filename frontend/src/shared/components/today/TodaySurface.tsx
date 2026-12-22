// 今日页：助手准备好了什么、需要我决定什么、已经替我做了什么。自上而下是开头、需要我、待回复、
// 正在做、已替你做的、接下来；除了「需要我」，没有内容的节不出现。
//
// 四类待办只在牌堆里作答；牌堆以外没有任何作答入口，批准只在会话页的审批卡上作答。
// 页面上发写请求的只有牌堆的作答、快速添加、待回邮件的「已完成」「无需回复」和「已替你做的」的撤销。

import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { CircleAlert, RefreshCw, X } from 'lucide-react'

import { EmptyState } from '@shared/components/feedback/EmptyState'
import { Button } from '@shared/components/ui/button'
import { useRegisterPaletteCommands } from '@shared/components/command/registerPaletteCommands'
import {
  isOverlayMode,
  readComposeTabDraft
} from '@shared/components/email/compose/composeTabDraft'
import { useAssistantIdentity } from '@shared/assistant/assistantIdentity'
import { openDecisionTarget } from '@shared/components/matters/decisions/openDecisionTarget'
import { useProductDeck } from '@shared/components/matters/decisions/useProductDeck'
import { useMatterNavigation } from '@shared/components/matters/navigation'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { navEntry, navigateToNavEntry, navigateToReport } from '@shared/navigation/registry'
import { requestOpenAgentSession } from '@shared/state/ai-chat-panel'
import { useActiveEmail } from '@shared/state/active-email'
import { useCalendarFocus } from '@shared/state/calendar-focus'
import { openCompose } from '@shared/state/compose'
import { getObjectTab } from '@shared/state/tab-workspace-bridge'
import { useTeamsWorkspace } from '@shared/state/teams'
import { TeamsConversationView } from '@shared/components/teams/TeamsConversationView'
import { TODAY_SECTIONS, useTodaySection, type TodaySectionId } from '@shared/state/today-section'

import { QuickAddButton } from './assistant/QuickAddButton'
import { TodayLooked } from './assistant/TodayLooked'
import { TodayNotices } from './assistant/TodayNotices'
import { TodayDoing } from './TodayDoing'
import { TodayDone } from './TodayDone'
import type { TodayRowHandlers } from './TodayItemRow'
import { TodayHeader } from './TodayHeader'
import { TodayNext } from './TodayNext'
import { TodayReplies } from './TodayReplies'
import { TodaySection } from './TodaySection'
import { TodayListSkeleton } from './TodaySkeleton'
import type { TodayDoneLink } from './todayDoneRows'
import { lookedSentence } from './todayLooked'
import type { TodayNextLink, TodaySectionItem } from './todaySections'
import { useDeckCount } from './useDeckCount'
import { useDoneUndo } from './useDoneUndo'
import { replyThreadIds, useReplyDismiss } from './useReplyDismiss'
import { useReplyDone } from './useReplyDone'
import { handOffRowFocus, useTodayShortcuts } from './useTodayShortcuts'
import { useTodaySections } from './useTodaySections'
import { TodayDeckStatus, TodayNeedsMe } from './workbench/TodayNeedsMe'

/** 牌堆读全部待办：和 `useTodaySections` 里的计数读同一份缓存。 */
const ALL_DECISIONS = {}

export function TodaySurface(): React.ReactElement {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const data = useTodaySections()
  const { reply, doing, next, looked, meetings, isPending, isError, failed, nowMs, reloadFailed } =
    data
  const rootRef = useRef<HTMLDivElement>(null)
  const deckRootRef = useRef<HTMLDivElement>(null)
  const deck = useProductDeck(ALL_DECISIONS, (card) =>
    openDecisionTarget(card, { kind: 'today', navigate: (to) => void navigate({ to }) })
  )
  const cards = useDeckCount(deck)
  const done = useDoneUndo(data.done)
  const counts = { ...data.counts, done: done.rows.length }
  const { name } = useAssistantIdentity()
  const section = useTodaySection((s) => s.section)
  const sectionNonce = useTodaySection((s) => s.nonce)
  const reduceMotion = useReducedMotion()

  // 按数字键或从别处跳来 → 滚到那一节。nonce 让再跳同一节也重滚。
  useEffect(() => {
    if (sectionNonce === 0) return // 初始态不打扰用户的自然滚动位置。
    const root = rootRef.current
    if (!root) return
    const target = root.querySelector(`[data-section="${section}"]`)
    const behavior = reduceMotion ? 'auto' : 'smooth'
    if (target) target.scrollIntoView({ behavior, block: 'start' })
    else root.scrollIntoView({ behavior, block: 'start' })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在跳节时滚，切换减少动效不滚
  }, [sectionNonce, section])

  const [teamsDrawer, setTeamsDrawer] = useState<{
    conversationId: string
    messageId: number
    threadRootId: number | null
  } | null>(null)
  const openMatter = useMatterNavigation((state) => state.open)
  const setActiveEmail = useActiveEmail((s) => s.setActive)

  const onOpenMatter = (publicId: string): void => {
    // 既有 matter deep-link：store intent → 事项工作台挂载时消费（同通知面板的 matter 型）。
    openMatter(publicId)
    void navigate({ to: '/matters' })
  }
  const handlers: TodayRowHandlers = {
    onOpenTask: (itemId) => void navigate({ to: '/tasks', search: { item: itemId } }),
    onOpenRecord: (sessionId) => {
      // 既有 run 记录导航：park sessionId → /sessions 的 AgentViewLayout 消费并 select。
      requestOpenAgentSession(sessionId)
      void navigate({ to: '/sessions' })
    }
  }

  const openReply = (item: TodaySectionItem): void => {
    switch (item.link.kind) {
      case 'mail':
        // 🔴 `{ navTarget: true }`：待回的信按定义大多不在收件箱当前加载窗口里，不豁免
        // 的话 `useEmailListRows` 的 active-reset 会立刻把 active 抢回列表第一封
        // （通讯录那两处证据钮踩过同一个坑）。
        setActiveEmail(item.link.internalId, { navTarget: true })
        void navigate({ to: '/' })
        return
      case 'teams':
        setTeamsDrawer({
          conversationId: item.link.conversationId,
          messageId: item.link.messageId,
          threadRootId: item.link.threadRootId
        })
        return
    }
  }

  const openDone = (link: TodayDoneLink): void => {
    switch (link.kind) {
      case 'task':
        handlers.onOpenTask(link.itemId)
        return
      case 'run':
        handlers.onOpenRecord(link.sessionId)
        return
      case 'report':
        navigateToReport(navigate, link.reportId)
        return
    }
  }

  /** 「去回复」：打开那封信，并直接进入回复。 */
  const replyToItem = (item: TodaySectionItem): void => {
    openReply(item)
    if (item.link.kind !== 'mail') return
    const { internalId } = item.link
    // 这封信的标签上可能有写了一半的内容；换一种方式打开，编辑器会整份放弃它。
    const draft = readComposeTabDraft(getObjectTab('email', internalId)?.draft)
    openCompose(internalId, draft !== null && isOverlayMode(draft.mode) ? draft.mode : 'reply')
  }

  const dateText = new Intl.DateTimeFormat(i18n.language, {
    month: 'long',
    day: 'numeric',
    weekday: 'short'
  }).format(nowMs)

  const replyDone = useReplyDone()
  const markReplyDone = (item: TodaySectionItem): void => {
    handOffRowFocus(rootRef.current, item.id)
    replyDone.mutate(item)
  }
  const replyDismiss = useReplyDismiss()
  const dismissReply = (item: TodaySectionItem): void => {
    handOffRowFocus(rootRef.current, item.id)
    replyDismiss.mutate(replyThreadIds(item))
  }
  const repliesById = useMemo(
    () => new Map(reply.filter((item) => item.reply !== undefined).map((item) => [item.id, item])),
    [reply]
  )

  useTodayShortcuts({
    rootRef,
    isReplyRow: (rowId) => repliesById.has(rowId),
    onReplyDone: (rowId) => {
      const item = repliesById.get(rowId)
      if (item !== undefined) markReplyDone(item)
    }
  })

  const openNext = (link: TodayNextLink): void => {
    if (link.kind === 'matter') {
      onOpenMatter(link.publicId)
      return
    }
    // 能定位到具体一场（有 icalUid）就翻到那一天并打开详情，否则只进日历。
    if (link.icalUid === undefined) {
      // 🔴 路径字面量不出 registry —— 日历的真实路由是 `/admin/calendar?view=week`，
      // 侧栏 `match.exact` 里那个 `/calendar` 只是匹配用的别名，直接 navigate 过去
      // 会落到不存在的路由（typecheck 当场红，这条已经踩过）。
      navigateToNavEntry(navigate, navEntry('calendar'))
      return
    }
    useCalendarFocus.getState().request({
      dateIso: link.dateIso,
      icalUid: link.icalUid,
      recurrenceId: link.recurrenceId,
      openDrawer: true
    })
    void navigate({ to: '/admin/calendar', search: { view: 'today' } })
  }

  const total = Object.values(counts).reduce((n, count) => n + count, 0)
  // 🔴 一条都没有 + 有一路读失败 ≠「今天没有需要你的事」：那句话会让人不回信、错过会。
  const blank = isError && total === 0

  // ⌘K 打开时焦点已经在面板里：行动作作用于打开面板之前拿着焦点的那一行（E 的同一行）。
  const [focusedRowId, setFocusedRowId] = useState<string | null>(null)
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const onFocusIn = (evt: FocusEvent): void => {
      const row = evt.target instanceof Element ? evt.target.closest('[data-today-row]') : null
      if (row !== null) setFocusedRowId(row.getAttribute('data-today-row'))
    }
    root.addEventListener('focusin', onFocusIn)
    return () => root.removeEventListener('focusin', onFocusIn)
  }, [])
  const focusedReply = focusedRowId === null ? undefined : repliesById.get(focusedRowId)
  const visibleSections = TODAY_SECTIONS.filter((id) => counts[id] > 0)
  const nextSection =
    visibleSections[(visibleSections.indexOf(section) + 1) % visibleSections.length]
  useRegisterPaletteCommands(
    'today',
    [
      {
        id: 'replyTo',
        label: t('palette.today.replyTo', { title: focusedReply?.title ?? '' }),
        enabled: focusedReply !== undefined && focusedReply.link.kind === 'mail',
        run: () => {
          if (focusedReply !== undefined) replyToItem(focusedReply)
        }
      },
      {
        id: 'replyDone',
        label: t('palette.today.replyDone', { title: focusedReply?.title ?? '' }),
        shortcut: 'todayResolve',
        enabled: focusedReply !== undefined,
        run: () => {
          if (focusedReply !== undefined) markReplyDone(focusedReply)
        }
      },
      {
        id: 'replyDismiss',
        label: t('palette.today.replyDismiss', { title: focusedReply?.title ?? '' }),
        enabled: focusedReply !== undefined,
        run: () => {
          if (focusedReply !== undefined) dismissReply(focusedReply)
        }
      },
      {
        id: 'nextSection',
        label: t('palette.today.nextSection'),
        enabled: nextSection !== undefined && nextSection !== section,
        run: () => {
          if (nextSection === undefined) return
          useTodaySection.getState().setSection(nextSection)
          rootRef.current
            ?.querySelector<HTMLElement>(`[data-section="${nextSection}"] [data-today-row]`)
            ?.focus({ preventScroll: true })
        }
      },
      {
        id: 'retrySources',
        label: t('palette.today.retrySources'),
        enabled: isError,
        run: reloadFailed
      }
    ],
    { title: t('palette.context.today'), level: 'page' }
  )
  const failedNames = new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(
    failed.map((id) => t(`today.nav.${id}`))
  )

  const loaded = !isPending && !blank
  const waiting = cards.ready + cards.asks
  const working = doing.find((group) => group.id === 'inProgress')?.items.length ?? 0
  const heading = (): string => {
    // 决策队列没读出来时，不能说「没有要你处理的」。
    if (!loaded || failed.includes('decide')) return t('today.title')
    if (waiting === 0) {
      return counts.reply > 0
        ? t('today.header.onlyReplies', { count: counts.reply })
        : t('today.header.none')
    }
    if (cards.asks === 0) return t('today.header.ready', { count: cards.ready })
    if (cards.ready === 0) return t('today.header.asks', { count: cards.asks })
    return t('today.header.both', { ready: cards.ready, asks: cards.asks })
  }
  const subtitle = (): string => {
    if (isPending) return t('today.subtitleLoading')
    if (blank) return t('today.subtitlePartial')
    const seen =
      looked === undefined
        ? t('today.subtitleLoading')
        : looked === null
          ? t('today.looked.unknown')
          : lookedSentence(looked, meetings, data.dayStartMs, t, i18n.language)
    return waiting === 0 && working > 0
      ? t('today.header.working', {
          name: name?.trim() || t('chat.title'),
          count: working,
          rest: seen
        })
      : seen
  }
  const visible = (id: TodaySectionId): boolean => counts[id] > 0 || failed.includes(id)

  return (
    <div ref={rootRef} className="mx-auto w-full max-w-[760px] px-8 pb-12 pt-8">
      <TodayHeader
        dateText={dateText}
        title={heading()}
        subtitle={subtitle()}
        waiting={waiting > 0}
        working={working > 0}
        idle={loaded && waiting + working + counts.reply === 0}
        looked={
          loaded && looked !== undefined ? (
            <TodayLooked
              looked={looked}
              meetings={meetings}
              deck={deck}
              deckRootRef={deckRootRef}
              onOpenMatter={onOpenMatter}
            />
          ) : undefined
        }
      />
      <TodayNotices
        deckRootRef={deckRootRef}
        onOpenSettings={() => void navigate({ to: '/settings', search: { tab: 'matters' } })}
      />

      {isPending ? (
        <TodayListSkeleton />
      ) : blank ? (
        <EmptyState
          fill
          icon={<CircleAlert size={22} strokeWidth={1.75} className="text-warn" />}
          title={t('today.loadFailed.title')}
          hint={t('today.loadFailed.hint')}
          className="min-h-[280px]"
          action={
            <Button variant="secondary" size="sm" onClick={reloadFailed}>
              <RefreshCw strokeWidth={2} />
              {t('common.reload')}
            </Button>
          }
        />
      ) : (
        <>
          {/* 部分读失败不遮盖已经拿到的条目：横幅点名失败的节，其余照常显示。 */}
          {isError && (
            <div
              role="alert"
              className="mt-5 flex items-center gap-2 rounded-[var(--r-ctl)] border border-warn/30 bg-warn/[0.07] py-1.5 pl-3 pr-1.5 text-aux text-ink-fg-2"
            >
              <span className="min-w-0 flex-1">{t('today.error', { sections: failedNames })}</span>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 shrink-0 px-2"
                onClick={reloadFailed}
              >
                <RefreshCw strokeWidth={2} />
                {t('common.reload')}
              </Button>
            </div>
          )}
          {/* 恒在：没有待办时显示牌堆自带的空状态（契约 4.2）。 */}
          <TodaySection
            id="decide"
            show
            failed={failed.includes('decide')}
            status={deck.store && <TodayDeckStatus store={deck.store} />}
            action={<QuickAddButton />}
          >
            <TodayNeedsMe deck={deck} deckRootRef={deckRootRef} nowMs={nowMs} />
          </TodaySection>
          <TodaySection
            id="reply"
            show={visible('reply')}
            failed={failed.includes('reply')}
            note={t('today.replyThreadCount', { count: counts.reply })}
          >
            <TodayReplies
              items={reply}
              onOpen={openReply}
              onReply={replyToItem}
              selectedId={null}
              onDone={markReplyDone}
              onDismiss={dismissReply}
            />
          </TodaySection>
          <TodaySection id="doing" show={visible('doing')} failed={failed.includes('doing')}>
            <TodayDoing groups={doing} nowMs={nowMs} handlers={handlers} />
          </TodaySection>
          <TodaySection id="done" show={visible('done')} failed={failed.includes('done')}>
            {counts.done > 0 && <TodayDone rows={done.rows} onOpen={openDone} onUndo={done.undo} />}
          </TodaySection>
          <TodaySection id="next" show={visible('next')} failed={failed.includes('next')}>
            <TodayNext rows={next} onOpen={openNext} />
          </TodaySection>
        </>
      )}

      {teamsDrawer !== null && (
        <div
          data-testid="today-teams-drawer"
          className="fixed inset-0 z-40"
          onKeyDown={(evt) => {
            if (evt.key === 'Escape') {
              evt.stopPropagation()
              setTeamsDrawer(null)
            }
          }}
        >
          <button
            type="button"
            tabIndex={-1}
            aria-label={t('common.close')}
            onClick={() => setTeamsDrawer(null)}
            className="absolute inset-0 bg-black/35"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('teams.drawer.evidenceTitle')}
            className="absolute inset-y-0 right-0 flex w-[480px] max-w-[92vw] flex-col border-l border-[var(--hairline)] bg-ink-2 [box-shadow:var(--pop-shadow)]"
          >
            <header className="flex items-center justify-between gap-2 border-b border-ink-border-soft px-4 py-3">
              <h2 className="text-body font-semibold text-ink-fg">
                {t('teams.drawer.evidenceTitle')}
              </h2>
              <button
                type="button"
                aria-label={t('common.close')}
                onClick={() => setTeamsDrawer(null)}
                className="rounded-[var(--r-ctl)] p-1.5 hover:bg-ink-3"
              >
                <X size={15} />
              </button>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto p-4 scrollbar-thin">
              <TeamsConversationView
                host="drawer"
                conversationId={teamsDrawer.conversationId}
                focusMessageId={teamsDrawer.messageId}
                focusThreadRootId={teamsDrawer.threadRootId}
                onOpenInTab={(convId, msgId) => {
                  useTeamsWorkspace.getState().selectConversation(convId, {
                    focusMessageId: msgId ?? null
                  })
                  void navigate({ to: '/teams' })
                  setTeamsDrawer(null)
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
