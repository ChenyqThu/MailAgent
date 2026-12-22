// 「今日」域的主区 —— **五节**（task 08-27 P4c），阶段 1B 改成工作台（契约第 4 节）：
// 「需要我」是决策牌堆加「已失效」分组，「助手正在做」「今天的会」「待回邮件」「临期事项」
// 是只读行。
//
// 四类待办只在牌堆里作答；牌堆以外没有任何作答入口，批准只在会话页的审批卡上作答。
// 页面上发写请求的只剩牌堆的作答和待回邮件的「无需回复」。
//
// 定位（owner 拍板 D5，未变）：今日页是**回顾面**，不是审批队列 —— 「agent 做了什么 +
// 我可事后改」。北极星是每天需要 owner 亲自做的决定数单调下降。

import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { CircleAlert, RefreshCw, X } from 'lucide-react'

import { EmptyState } from '@shared/components/feedback/EmptyState'
import { StatusChip } from '@shared/components/feedback/StatusChip'
import { Button } from '@shared/components/ui/button'
import { useRegisterPaletteCommands } from '@shared/components/command/registerPaletteCommands'
import {
  isOverlayMode,
  readComposeTabDraft
} from '@shared/components/email/compose/composeTabDraft'
import { openDecisionTarget } from '@shared/components/matters/decisions/openDecisionTarget'
import { useProductDeck } from '@shared/components/matters/decisions/useProductDeck'
import { useMatterNavigation } from '@shared/components/matters/navigation'
import { navEntry, navigateToNavEntry, navigateToReport } from '@shared/navigation/registry'
import { requestOpenAgentSession } from '@shared/state/ai-chat-panel'
import { useActiveEmail } from '@shared/state/active-email'
import { useCalendarFocus } from '@shared/state/calendar-focus'
import { openCompose } from '@shared/state/compose'
import { getObjectTab } from '@shared/state/tab-workspace-bridge'
import { useTeamsWorkspace } from '@shared/state/teams'
import { TeamsConversationView } from '@shared/components/teams/TeamsConversationView'
import { useTodaySection, type TodaySectionId } from '@shared/state/today-section'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'

import { TodayItemRow, type TodayRowHandlers } from './TodayItemRow'
import { TodayNextHardPoint } from './TodayNextHardPoint'
import { TodaySectionRow } from './TodaySectionRow'
import { TodayReplyThreadRow } from './TodayReplyThreadRow'
import { replyThreadIds, useReplyDismiss } from './useReplyDismiss'
import { TodayListSkeleton, TodayTimelineSkeleton } from './TodaySkeleton'
import { TodayTimeline } from './TodayTimeline'
import { TODAY_GROUP_ICONS, TODAY_GROUP_TONE, TODAY_TONE_CLASS } from './todayVocab'
import {
  calendarLinkOf,
  type TodaySectionCalendarLink,
  type TodaySectionItem
} from './todaySections'
import { handOffRowFocus, useTodayShortcuts } from './useTodayShortcuts'
import { useTodaySections } from './useTodaySections'
import { TodayNeedsMe } from './workbench/TodayNeedsMe'
import { QuickAddButton } from './assistant/QuickAddButton'
import { TodayBriefStrip } from './assistant/TodayBriefStrip'

/** 牌堆读全部待办：和 `useTodaySections` 里的计数读同一份缓存。 */
const ALL_DECISIONS = {}

export function TodaySurface(): React.ReactElement {
  const { t, i18n } = useTranslation()
  const metaCls = useCjkMonoSwap('text-meta')
  const microCls = useCjkMonoSwap('text-micro')
  const navigate = useNavigate()
  const {
    sections,
    nextHardPoint,
    pendingDecisions,
    isPending,
    isError,
    failed,
    nowMs,
    reloadFailed
  } = useTodaySections()
  const rootRef = useRef<HTMLDivElement>(null)
  const deckRootRef = useRef<HTMLDivElement>(null)
  const deck = useProductDeck(ALL_DECISIONS, (card) =>
    openDecisionTarget(card, { kind: 'today', navigate: (to) => void navigate({ to }) })
  )
  const section = useTodaySection((s) => s.section)
  const sectionNonce = useTodaySection((s) => s.nonce)

  // 二级栏点节 → 滚到那一节。nonce 让再点同一节也重滚。
  useEffect(() => {
    if (sectionNonce === 0) return // 初始态不打扰用户的自然滚动位置。
    const root = rootRef.current
    if (!root) return
    const target = root.querySelector(`[data-section="${section}"]`)
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' })
    else root.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [sectionNonce, section])

  const [teamsDrawer, setTeamsDrawer] = useState<{
    conversationId: string
    messageId: number
    threadRootId: number | null
  } | null>(null)
  const openMatter = useMatterNavigation((state) => state.open)
  const setActiveEmail = useActiveEmail((s) => s.setActive)

  const handlers: TodayRowHandlers = {
    onOpenMatter: (publicId) => {
      // 既有 matter deep-link：store intent → 事项工作台挂载时消费（同通知面板的 matter 型）。
      openMatter(publicId)
      void navigate({ to: '/matters' })
    },
    onOpenRecord: (sessionId) => {
      // 既有 run 记录导航：park sessionId → /sessions 的 AgentViewLayout 消费并 select。
      requestOpenAgentSession(sessionId)
      void navigate({ to: '/sessions' })
    }
  }

  /** 简化行的落点。三档各自复用**既有**通道，本页不新造导航。 */
  const openSectionItem = (item: TodaySectionItem): void => {
    switch (item.link.kind) {
      case 'mail':
        // 🔴 `{ navTarget: true }`：待回的信按定义大多不在收件箱当前加载窗口里，不豁免
        // 的话 `useEmailListRows` 的 active-reset 会立刻把 active 抢回列表第一封
        // （通讯录那两处证据钮踩过同一个坑）。
        setActiveEmail(item.link.internalId, { navTarget: true })
        void navigate({ to: '/' })
        return
      case 'calendar':
        openCalendar(item.link)
        return
      case 'report':
        navigateToReport(navigate, item.link.reportId)
        return
      case 'teams':
        setTeamsDrawer({
          conversationId: item.link.conversationId,
          messageId: item.link.messageId,
          threadRootId: item.link.threadRootId
        })
        return
      case 'matter':
        handlers.onOpenMatter(item.link.publicId)
        return
    }
  }

  /** 「去回复」：打开那封信，并直接进入回复。 */
  const replyToItem = (item: TodaySectionItem): void => {
    openSectionItem(item)
    if (item.link.kind !== 'mail') return
    const { internalId } = item.link
    // 这封信的标签上可能有写了一半的内容；换一种方式打开，编辑器会整份放弃它。
    const draft = readComposeTabDraft(getObjectTab('email', internalId)?.draft)
    openCompose(internalId, draft !== null && isOverlayMode(draft.mode) ? draft.mode : 'reply')
  }

  const kickerClass = useCjkMonoSwap('text-micro font-mono uppercase tracking-wider')
  const kickerDate = new Intl.DateTimeFormat(i18n.language, {
    month: 'long',
    day: 'numeric',
    weekday: 'short'
  }).format(nowMs)

  const replyDismiss = useReplyDismiss()
  const dismissReplyThread = (item: TodaySectionItem): void => {
    handOffRowFocus(rootRef.current, item.id)
    replyDismiss.mutate(replyThreadIds(item))
  }
  const repliesById = useMemo(
    () =>
      new Map(
        sections.flatMap((view) =>
          view.rows
            .filter((item) => item.reply !== undefined)
            .map((item) => [item.id, item] as const)
        )
      ),
    [sections]
  )

  useTodayShortcuts({
    rootRef,
    isReplyRow: (rowId) => repliesById.has(rowId),
    onReplyDismiss: (rowId) => {
      const item = repliesById.get(rowId)
      if (item !== undefined) dismissReplyThread(item)
    }
  })

  /** 会议落点：能定位到具体一场（有 icalUid）就翻到那一天并打开详情，否则只进日历。 */
  const openCalendar = (link: TodaySectionCalendarLink): void => {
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

  const total = sections.reduce((n, s) => n + s.count, 0)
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
  const visibleSections = sections.filter((view) => view.count > 0).map((view) => view.id)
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
      // 待回邮件行的「处理完」和 E 键一样是「无需回复」。
      {
        id: 'replyDone',
        label: t('palette.today.replyDone', { title: focusedReply?.title ?? '' }),
        shortcut: 'todayResolve',
        enabled: focusedReply !== undefined,
        run: () => {
          if (focusedReply !== undefined) dismissReplyThread(focusedReply)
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

  return (
    // 宽窗才让出右边那 292 + 22：窄窗下整列隐藏，主区宽度与没有这一列时**一模一样**
    // （880 = 1194 - 292 - 22），所以加这一列不会把已有的主区挤窄。
    <div
      ref={rootRef}
      className="mx-auto w-full max-w-[880px] px-6 py-6 [@media(min-width:1360px)]:max-w-[1194px]"
    >
      <header className="mb-4 flex flex-col gap-[3px]">
        <div data-testid="today-kicker" className={cn(kickerClass, 'text-ink-fg-2')}>
          {t('today.kicker', { date: kickerDate })}
        </div>
        <h1 className="text-subj font-semibold text-ink-fg">{t('today.title')}</h1>
        <p className={cn('text-ink-fg-3', metaCls)}>
          {isPending
            ? t('today.subtitleLoading')
            : blank
              ? t('today.subtitlePartial')
              : t('today.subtitle', { count: total })}
        </p>
      </header>

      <TodayBriefStrip
        deck={deck}
        deckRootRef={deckRootRef}
        onOpenMatter={handlers.onOpenMatter}
        onOpenSettings={() => void navigate({ to: '/settings', search: { tab: 'matters' } })}
      />

      {/* 整页唯一「现在就看」的一行。没有硬时间点就整条不出现 —— 空占一条比没有更糟。 */}
      <TodayNextHardPoint
        entry={nextHardPoint}
        nowMs={nowMs}
        pendingDecisions={pendingDecisions}
        onOpen={() => {
          if (nextHardPoint !== null) openCalendar(calendarLinkOf(nextHardPoint))
        }}
      />

      {/* 原型 `.today2` —— 主区 flex-1 + 右侧时间线列 292，gap 22。 */}
      <div className="flex items-start gap-[22px]">
        {/* 时间线列把同一批条目的标题 / 副行**再渲染一遍**（同一份数据换一根轴）——
            两列的文案天然重名，断言必须说清问的是哪一列。 */}
        <div data-testid="today-main" className="min-w-0 flex-1">
          {isPending ? (
            <TodayListSkeleton />
          ) : (
            <>
              {/* 部分读失败不遮盖已经拿到的条目：横幅点名失败的节，列表照常渲染。 */}
              {isError && !blank && (
                <div
                  role="alert"
                  className="mb-3 flex items-center gap-2 rounded-[var(--r-ctl)] border border-warn/30 bg-warn/[0.07] py-1.5 pl-3 pr-1.5 text-meta text-ink-fg-2"
                >
                  <span className="min-w-0 flex-1">
                    {t('today.error', { sections: failedNames })}
                  </span>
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
              {blank ? (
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
                sections.map((view) =>
                  // 「需要我」恒在：没有待办时显示牌堆自带的空状态（契约 4.2）。
                  view.id !== 'decide' && view.count === 0 && !failed.includes(view.id) ? null : (
                    <section
                      key={view.id}
                      data-testid="today-section"
                      data-section={view.id}
                      className="mb-5"
                    >
                      <SectionHeader
                        id={view.id}
                        count={view.count}
                        selected={section === view.id}
                        failed={failed.includes(view.id)}
                        action={view.id === 'decide' ? <QuickAddButton /> : undefined}
                      />
                      {view.id === 'decide' && (
                        <TodayNeedsMe deck={deck} deckRootRef={deckRootRef} nowMs={nowMs} />
                      )}
                      {/* 简化行在前（会 / 待回的信 / 当天报告 —— 这一节的正题），读态组在后。 */}
                      {view.rows.map((item) =>
                        item.reply ? (
                          <TodayReplyThreadRow
                            key={item.id}
                            item={item}
                            onOpen={openSectionItem}
                            onReply={replyToItem}
                            onDismissThread={dismissReplyThread}
                          />
                        ) : (
                          <TodaySectionRow
                            key={item.id}
                            item={item}
                            onOpen={openSectionItem}
                            onAction={replyToItem}
                          />
                        )
                      )}
                      {view.groups.map((group) => {
                        const Icon = TODAY_GROUP_ICONS[group.id]
                        const toneClass = TODAY_TONE_CLASS[TODAY_GROUP_TONE[group.id]]
                        return (
                          <div
                            key={group.id}
                            data-testid="today-group"
                            data-group={group.id}
                            data-in-section={view.id}
                          >
                            {/* 节内的读态分块头（比节头轻一档）。只有一个组时不出头 ——
                                「进行中」下面再写一遍「进行中」是废话。 */}
                            {view.groups.length > 1 && (
                              <div className="flex items-center gap-2 pb-1 pt-1.5">
                                <span
                                  className={cn(
                                    'grid size-4 shrink-0 place-items-center rounded',
                                    toneClass.icon
                                  )}
                                >
                                  <Icon size={10} strokeWidth={2} />
                                </span>
                                <span className={cn('text-ink-fg-3', microCls)}>
                                  {t(`today.group.${group.id}`)}
                                </span>
                                <span aria-hidden className="h-px flex-1 bg-ink-border-soft" />
                              </div>
                            )}
                            {group.items.map((item) => (
                              <TodayItemRow
                                key={item.id}
                                item={item}
                                groupId={group.id}
                                nowMs={nowMs}
                                handlers={handlers}
                              />
                            ))}
                          </div>
                        )
                      })}
                    </section>
                  )
                )
              )}
            </>
          )}
        </div>
        {/* 骨架期只占位不出内容：那时 `sections` 还是空的，画一列「今天没有带时刻的条目」
            是假话（数据还没到，不是真的没有）；但宽度先占住，数据到时主列不横跳。 */}
        {/* 读失败且一条都没有时同理：「今天没有带时刻的条目」也是假话。 */}
        {isPending ? <TodayTimelineSkeleton /> : !blank && <TodayTimeline sections={sections} />}
      </div>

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

function SectionHeader({
  id,
  count,
  selected,
  failed,
  action
}: {
  id: TodaySectionId
  count: number
  selected: boolean
  /** 这一节的数据没读出来：计数不可信，换成失败标。 */
  failed: boolean
  /** 标题行最右侧的入口（「需要我」的快速添加）。 */
  action?: React.ReactNode
}): React.ReactElement {
  const { t } = useTranslation()
  const metaCls = useCjkMonoSwap('text-meta')
  return (
    <div className="flex items-center gap-2 pb-1.5">
      {/* 二级栏当前节 → 左侧一根 2px accent 竖条（原型的节标题选中态）。 */}
      {selected && (
        <span
          aria-hidden
          className="h-[14px] w-[2px] shrink-0 rounded-full bg-[rgb(var(--c-accent))]"
        />
      )}
      <span className={cn('font-medium text-ink-fg-2', metaCls)}>{t(`today.nav.${id}`)}</span>
      <span aria-hidden className="h-px flex-1 bg-ink-border-soft" />
      {failed ? (
        <StatusChip tone="warn" label={t('today.sectionFailed')} />
      ) : count > 0 ? (
        // 只有「需要我」会在 0 条时出现，下面的空状态已经说清了，不再标「0 条」。
        <span className="text-micro text-ink-fg-3">
          {t(id === 'reply' ? 'today.replyThreadCount' : 'today.groupCount', { count })}
        </span>
      ) : null}
      {action}
    </div>
  )
}
