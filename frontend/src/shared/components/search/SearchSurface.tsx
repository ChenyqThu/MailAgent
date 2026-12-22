// 统一搜索。⌘K 面板和 /search 标签页是同一个组件，只有外面的容器不同。
//
// 主列表是一次搜索合并好的时间线，前端不重新排序。时间线可能上万行，只渲染看得见的部分：
// 行位置由每月条数算出来（searchLayout），未加载的行先占位，滚动位置不跳。

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useNavigate } from '@tanstack/react-router'
import { AppWindow, Briefcase, MessagesSquare, Search, Sparkles, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import type { SearchItem, SearchKind } from '@shared/api/types/search'
import { ListChecksIcon } from '@shared/components/icons'
import {
  AI_TAB_ANCHOR_IDS,
  scrollToAnchorWhenReady
} from '@shared/components/settings/aiTabAnchors'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Kbd } from '@shared/components/ui/Kbd'
import { useDebouncedValue } from '@shared/hooks/useDebouncedValue'
import { matchesKeymap, useKeymapPresence } from '@shared/hooks/useKeymapShortcut'
import { caps } from '@shared/lib/caps'
import { cn } from '@shared/lib/cn'
import { shortcutDisplay } from '@shared/lib/formatShortcut'
import { useSearchHistory } from '@shared/state/search-history'
import {
  isCommandQuery,
  rememberSearch,
  type SearchSession,
  type SearchView
} from '@shared/state/search-session'
import { openObjectTab } from '@shared/state/tab-workspace-bridge'

import {
  blockOf,
  monthAt,
  railTicks,
  ROW_HEIGHT,
  rowTop,
  THREAD_ROW_HEIGHT,
  timelineBlocks,
  visibleRows
} from './searchLayout'
import { SearchPreview } from './SearchPreview'
import { SearchRow, type SearchRowActions } from './SearchRow'
import {
  conditionLabel,
  currentMonth,
  dayInMonth,
  fullDay,
  monthLabel,
  plainText,
  removeCondition
} from './searchText'
import { SearchAnswer } from './SearchAnswer'
import { formatSearchWarning } from './searchWarnings'
import { SearchRail } from './SearchRail'
import { useOpenSearchItem } from './useOpenSearchItem'
import { useRecentRows, type RecentRow } from './useRecentRows'
import { mailItemOf, useSearchAi } from './useSearchAi'
import { useSearchCommands, type SearchCommand } from './useSearchCommands'
import {
  PAGE_SIZE,
  useSearchHead,
  useSearchKinds,
  useSearchPages,
  useSimilarSearch
} from './useUnifiedSearch'

const DEBOUNCE_MS = 150
/** 窄于这个宽度不显示右栏。 */
const COMPACT_WIDTH = 852
/** 看得见的范围上下各多渲染几行，方向键和滚动时不露白。 */
const OVERSCAN = 12 * ROW_HEIGHT
/** 渲染范围按这个步长更新，不是每滚一个像素都重新渲染。 */
const SCROLL_STEP = 4 * ROW_HEIGHT
const DEFAULT_LIST_HEIGHT = 700
const SIMILAR_ASIDE_COUNT = 3
/** 选中行不藏到吸顶的月份标题下面。 */
const REVEAL_TOP = 40
const REVEAL_BOTTOM = 8
const NO_IDS: readonly number[] = []
const NO_TERMS: readonly string[] = []

const KINDS: readonly SearchKind[] = ['mail', 'teams', 'matter', 'file', 'person']
const isKind = (view: SearchView): view is SearchKind => (KINDS as readonly string[]).includes(view)

export interface SearchSurfaceProps {
  session: SearchSession
  /** 面板正在关闭时为 false：不再抢焦点。 */
  active?: boolean
  /** 打开一条结果之前调用。 */
  onLeave?(): void
  /** 执行一条命令之前调用。 */
  onRun(): void
  onClose?(): void
  /** 「在标签页中打开」，只有面板有。 */
  onPin?(): void
}

/** 时间线以外的行：最佳匹配、意思相近、AI 依据、最近打开。 */
interface FixedRow {
  key: string
  item: SearchItem
  date?: string
}

/** 没有预览的「最近打开」只有这三种：对话、任务，以及还不知道编号的事项。 */
function plainKind({ entry: { kind } }: RecentRow): 'chat' | 'task' | 'matter' {
  return kind === 'chat' || kind === 'task' ? kind : 'matter'
}

export function SearchSurface({
  session,
  active: focused = true,
  onLeave,
  onRun,
  onClose,
  onPin
}: SearchSurfaceProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const lang = i18n.language
  const navigate = useNavigate()
  const listId = useId()
  const query = session((s) => s.query)
  const lastSearch = session((s) => s.lastSearch)
  const view = session((s) => s.view)
  const ai = session((s) => s.ai)
  const { setQuery, setView } = session.getState()

  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const timelineRef = useRef<HTMLDivElement>(null)

  /** 输入法选词时输入框里还没确认的内容，null 表示没在选词。选完才写进 query，这期间结果、
   *  命令和选中都停在选词前。 */
  const [composing, setComposing] = useState<string | null>(null)
  const commitComposition = (value: string): void => {
    setComposing(null)
    if (value !== query) setQuery(value)
  }

  const [picked, setPicked] = useState<string | null>(null)
  const [showWeak, setShowWeak] = useState(false)
  /** 展开的会话：行 → 多出来的高度。 */
  const [expanded, setExpanded] = useState<ReadonlyMap<string, number>>(new Map())
  const [now, setNow] = useState<string | null>(null)
  const [landed, setLanded] = useState<{ month: string; n: number } | null>(null)
  const [compact, setCompact] = useState(false)
  const [scrollTop, setScrollTop] = useState(0)
  const [listHeight, setListHeight] = useState(DEFAULT_LIST_HEIGHT)

  // 换了输入或类型，列表是另一份：选中、展开、滚动位置都从头来。
  const scopeKey = `${view}\n${query}`
  const [prevScope, setPrevScope] = useState(scopeKey)
  if (prevScope !== scopeKey) {
    setPrevScope(scopeKey)
    setPicked(null)
    setExpanded(new Map())
    setNow(null)
    setLanded(null)
    if (!prevScope.endsWith(`\n${query}`)) setShowWeak(false)
  }
  useLayoutEffect(() => {
    listRef.current?.scrollTo?.(0, 0)
  }, [scopeKey])

  const focusInput = useCallback((): void => inputRef.current?.focus(), [])
  useEffect(() => {
    // 标签页可能在 ⌘K 面板打开之后才加载出来，不能抢走面板的焦点。
    const modal = document.activeElement?.closest('[aria-modal="true"]')
    if (!focused || (modal && !modal.contains(inputRef.current))) return
    inputRef.current?.focus()
    // 全选：直接输入就覆盖上一次的查询。
    inputRef.current?.select()
  }, [focused])

  useEffect(() => {
    const root = rootRef.current
    if (!root || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      setCompact(entry.contentRect.width < COMPACT_WIDTH)
      setListHeight(listRef.current?.clientHeight || DEFAULT_LIST_HEIGHT)
    })
    observer.observe(root)
    return () => observer.disconnect()
  }, [])

  // ── 取数 ─────────────────────────────────────────
  const commandMode = isCommandQuery(query)
  // 命令模式里保留上一次搜索，「对上次搜索的结果做什么」要用它的结果。
  const text = commandMode ? lastSearch : query.trim()
  const debounced = useDebouncedValue(text, DEBOUNCE_MS)
  // 清空输入立刻回到初始页，不等防抖。
  const q = text === '' ? '' : debounced
  const kinds = useSearchKinds()
  const kind: SearchKind | 'all' = isKind(view) ? view : 'all'
  const params = useMemo(
    () =>
      q === ''
        ? null
        : {
            q,
            kinds,
            kind,
            includeWeak: showWeak,
            tz: Intl.DateTimeFormat().resolvedOptions().timeZone
          },
    [q, kinds, kind, showWeak]
  )
  const main = useSearchHead(params)
  const similarParams = useMemo(
    () => params && { q: params.q, kinds: params.kinds, tz: params.tz },
    [params]
  )
  const similarQuery = useSimilarSearch(commandMode ? null : similarParams)

  const empty = query.trim() === ''
  const searching = !empty && !commandMode
  const head = q === '' ? null : (main.data ?? null)
  const settled = head !== null && !main.isPlaceholderData && q === text
  const exact = head !== null && head.counts.all + head.counts.weak > 0
  const similar = useMemo(
    () => (q === '' ? [] : (similarQuery.data?.items ?? [])),
    [q, similarQuery.data]
  )
  const similarPending = q !== text || (similarQuery.isFetching && similarQuery.data == null)

  // ── 当前视图有哪些行 ─────────────────────────────
  const recents = useRecentRows()
  const showTimeline = searching && exact && view !== 'ai' && view !== 'similar'
  const showSimilar =
    searching && view !== 'ai' && (view === 'similar' || (head !== null && !exact))

  const best = showTimeline && head.params.kind === 'all' ? head.best : []
  const bestIds = new Set(best.map((item) => item.id))
  const hits = searching && view === 'ai' && ai.status === 'done' ? ai.hits : null
  const cited = useMemo(() => (hits ?? []).map(mailItemOf), [hits])
  const fixed: FixedRow[] = [
    ...best.map((item) => ({ key: `b:${item.id}`, item })),
    ...(showSimilar ? similar.map((item) => ({ key: `s:${item.id}`, item })) : []),
    ...cited.map((item) => ({ key: `a:${item.ref.internal_id}`, item }))
  ].map((row) => ({ ...row, date: row.item.date ? fullDay(row.item.date, lang) : undefined }))

  // ── 时间线 ───────────────────────────────────────
  const total = showTimeline ? head.total : 0
  const headMonths = showTimeline ? head.months : null
  const extra = useMemo(
    () =>
      new Map(
        [...expanded]
          .filter(([key]) => key.startsWith('t:'))
          .map(([key, height]) => [Number(key.slice(2)), height])
      ),
    [expanded]
  )
  const blocks = useMemo(
    () => timelineBlocks(headMonths ?? [], total, extra),
    [headMonths, total, extra]
  )
  const windowTop = scrollTop - OVERSCAN
  const windowBottom = scrollTop + listHeight + SCROLL_STEP + OVERSCAN
  const pages = useMemo(() => {
    // 滚动起来后前后各多取一页，滚得快也少见到占位行；停在开头时不多发请求。
    const ahead = scrollTop > 0 ? PAGE_SIZE * ROW_HEIGHT : 0
    const wanted = new Set<number>()
    for (const block of blocks) {
      const { from, to } = visibleRows(block, extra, windowTop - ahead, windowBottom + ahead)
      if (from === to) continue
      for (let p = Math.floor(from / PAGE_SIZE); p <= Math.floor((to - 1) / PAGE_SIZE); p++) {
        wanted.add(p)
      }
    }
    return [...wanted]
  }, [blocks, extra, scrollTop, windowTop, windowBottom])
  const timeline = useSearchPages(showTimeline ? head : null, pages, !main.isPlaceholderData)

  const measure = useCallback((): number => {
    const list = listRef.current
    if (!list) return 0
    const top = list.scrollTop - (timelineRef.current?.offsetTop ?? 0)
    setScrollTop(Math.floor(top / SCROLL_STEP) * SCROLL_STEP)
    return top
  }, [])
  // 时间线上方的内容（最佳匹配、提示）高度会变，每次提交后校准一次。
  useLayoutEffect(() => {
    measure()
  })

  // ── 命令 ─────────────────────────────────────────
  const lastMailIds = useMemo((): readonly number[] => {
    if (!head || !settled || q !== lastSearch) return NO_IDS
    const mails = [...head.best, ...head.items].filter((item) => item.kind === 'mail')
    return [
      ...new Set(
        mails.flatMap((mail) => [
          mail.ref.internal_id,
          ...(mail.thread ?? []).map((one) => one.internal_id)
        ])
      )
    ]
  }, [head, settled, q, lastSearch])
  const commands = useSearchCommands({
    filter: commandMode ? query.slice(1).trim() : '',
    lastSearch,
    lastMailIds,
    onSearch: setQuery
  })
  const inline =
    searching && view === 'all' && query.trim().length >= 2
      ? commands.startingWith(query)
      : undefined
  const listed: SearchCommand[] = commandMode
    ? commands.groups.flatMap((group) => group.commands)
    : inline
      ? [inline]
      : []

  // ── 选中 ─────────────────────────────────────────
  // 可以用方向键走到的行，按显示顺序：命令、最近打开、各分段、时间线。时间线的行按序号记，
  // 没加载到的也能走到。
  const recentRows = empty ? recents : []
  const leading = [
    ...listed.map((command) => command.key),
    ...recentRows.map((row) => row.key),
    ...fixed.map((row) => row.key)
  ]
  const count = leading.length + total
  const keyAt = (position: number): string | null =>
    position < leading.length
      ? (leading[position] ?? null)
      : position < count
        ? `t:${position - leading.length}`
        : null
  const positionOf = (key: string): number => {
    if (!key.startsWith('t:')) return leading.indexOf(key)
    const index = Number(key.slice(2))
    return index < total ? leading.length + index : -1
  }
  const aside =
    searching && exact && !compact && view !== 'ai' && view !== 'similar'
      ? similar.slice(0, SIMILAR_ASIDE_COUNT)
      : []
  const activeKey =
    picked !== null && (positionOf(picked) >= 0 || aside.some((item) => `s:${item.id}` === picked))
      ? picked
      : keyAt(0)
  const activeCommand = listed.find((command) => command.key === activeKey)
  const activeRecent = recentRows.find((row) => row.key === activeKey)
  const activeItem: SearchItem | undefined =
    fixed.find((row) => row.key === activeKey)?.item ??
    activeRecent?.item ??
    (activeKey?.startsWith('t:')
      ? timeline.itemAt(Number(activeKey.slice(2)))
      : aside.find((item) => `s:${item.id}` === activeKey))
  const optionId = (key: string): string => `${listId}-${key}`

  const remember = useCallback((): void => rememberSearch(session), [session])
  const actions = useOpenSearchItem(remember, onLeave)
  const runAi = useSearchAi(session)
  const canAskAi = searching && caps.localSearchAgent

  const openRecent = ({ entry }: RecentRow): void => {
    onLeave?.()
    openObjectTab(entry.kind, entry.targetId, entry.title)
  }
  const runCommand = (command: SearchCommand): void => {
    if (!command.stay) onRun()
    void command.run()
    if (command.stay) focusInput()
  }
  const openActive = (): void => {
    if (activeCommand) runCommand(activeCommand)
    else if (activeRecent) openRecent(activeRecent)
    else if (activeItem) actions.open(activeItem)
  }

  // 输入后马上回车时，当前查询的结果可能还没到。先记下这次回车，等结果到了再打开第一条；
  // 期间改了输入、动了方向键就作废。
  const [pendingEnter, setPendingEnter] = useState<string | null>(null)
  const awaiting =
    searching &&
    picked === null &&
    !activeCommand &&
    !main.isError &&
    view !== 'ai' &&
    (!settled || (!exact && similarPending))
  const openActiveRef = useRef(openActive)
  useEffect(() => {
    openActiveRef.current = openActive
  })
  useEffect(() => {
    if (pendingEnter === null) return
    const valid = focused && pendingEnter === query && picked === null
    if (valid && awaiting) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 这次回车已经兑现或作废
    setPendingEnter(null)
    if (valid) openActiveRef.current()
  }, [pendingEnter, focused, query, picked, awaiting])

  /** 把一行滚进可见范围。时间线的行可能还没渲染，按算出来的位置滚。 */
  const reveal = (key: string): void => {
    const list = listRef.current
    if (!list) return
    if (!key.startsWith('t:')) {
      document.getElementById(optionId(key))?.scrollIntoView?.({ block: 'nearest' })
      return
    }
    const index = Number(key.slice(2))
    const block = blockOf(blocks, index)
    if (!block) return
    const top = (timelineRef.current?.offsetTop ?? 0) + rowTop(block, index, extra)
    if (top - REVEAL_TOP < list.scrollTop) list.scrollTop = top - REVEAL_TOP
    else if (top + ROW_HEIGHT + REVEAL_BOTTOM > list.scrollTop + list.clientHeight) {
      list.scrollTop = top + ROW_HEIGHT + REVEAL_BOTTOM - list.clientHeight
    }
  }

  const jumped = useRef(false)
  const onScroll = (): void => {
    // 当场渲染新位置的行：一次滚过整个渲染范围时，等下一帧会先画出一片空白。
    const top = flushSync(measure)
    // 末尾几个月滚不到顶部，跳转引起的滚动以点的月份为准。
    if (jumped.current) {
      jumped.current = false
      return
    }
    setNow(monthAt(blocks, top + ROW_HEIGHT))
  }
  const jump = useCallback(
    (month: string): void => {
      const list = listRef.current
      const block = blocks.find((b) => b.month === month)
      if (!list || !block) return
      const before = list.scrollTop
      list.scrollTop = (timelineRef.current?.offsetTop ?? 0) + block.top
      jumped.current = list.scrollTop !== before
      // 不等滚动事件：目标月份的行这一次就渲染、就去加载。
      measure()
      setNow(month)
      setLanded((prev) => ({ month, n: (prev?.n ?? 0) + 1 }))
      setPicked(`t:${block.start}`)
      focusInput()
    },
    [blocks, measure, focusInput]
  )

  // ── 类型标签 ─────────────────────────────────────
  const counts = head?.counts
  const views: Array<{ id: SearchView; label: string; count: number | null }> = [
    exact
      ? { id: 'all', label: t('search.view.all'), count: counts?.all ?? null }
      : { id: 'all', label: t('search.view.similar'), count: similar.length },
    ...kinds
      .map((id) => ({ id, label: t(`search.kind.${id}`), count: counts?.[id] ?? 0 }))
      .filter(({ id, count: n }) => n > 0 || id === view),
    ...(exact && similar.length > 0
      ? [{ id: 'similar' as const, label: t('search.view.similar'), count: similar.length }]
      : []),
    ...(ai.status !== 'idle'
      ? [{ id: 'ai' as const, label: t('search.view.ai'), count: null }]
      : [])
  ]
  const showTabs = searching && (exact || ai.status !== 'idle')
  const switchView = (next: SearchView): void => {
    setView(next)
    focusInput()
  }

  useKeymapPresence(
    [
      'paletteNavigate',
      'paletteNextGroup',
      'paletteRun',
      'paletteAiSearch',
      'paletteCommands',
      'paletteRemoveRecent',
      'paletteDismiss'
    ],
    focused
  )
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    // 输入法选词时的回车和方向键归输入法。
    if (e.nativeEvent.isComposing) return
    setPendingEnter(null)
    if (matchesKeymap(e, 'paletteAiSearch')) {
      e.preventDefault()
      if (canAskAi && ai.status !== 'running') void runAi()
      return
    }
    if (matchesKeymap(e, 'paletteRun') && e.target === inputRef.current) {
      e.preventDefault()
      if (awaiting) setPendingEnter(query)
      else openActive()
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const from = activeKey === null ? -1 : positionOf(activeKey)
      const next = keyAt(Math.max(0, Math.min(count - 1, from + (e.key === 'ArrowDown' ? 1 : -1))))
      if (next === null) return
      setPicked(next)
      reveal(next)
      return
    }
    if (e.key === 'Tab' && showTabs) {
      e.preventDefault()
      const at = views.findIndex(({ id }) => id === view)
      switchView(views[(at + (e.shiftKey ? -1 : 1) + views.length) % views.length].id)
      return
    }
    if (activeCommand?.remove && matchesKeymap(e, 'paletteRemoveRecent')) {
      e.preventDefault()
      activeCommand.remove()
      return
    }
    if (e.key === 'Escape' && (query !== '' || onClose)) {
      e.preventDefault()
      if (query !== '') setQuery('')
      else onClose?.()
    }
  }

  const history = useSearchHistory((s) => s.history)
  const removeHistory = useSearchHistory((s) => s.removeHistory)

  // 类型切换的底色在各项之间移动，要量当前项的位置。
  const tabsRef = useRef<HTMLDivElement>(null)
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null)
  const tabsKey = showTabs ? views.map((v) => `${v.id}${v.count}`).join() : ''
  useLayoutEffect(() => {
    const el = tabsRef.current?.querySelector<HTMLElement>('[aria-selected=true]')
    setPill(el ? { x: el.offsetLeft, w: el.offsetWidth } : null)
  }, [view, tabsKey])

  // ── 渲染 ─────────────────────────────────────────
  const heading = (title: string, month?: string): React.ReactElement => {
    const hit = month !== undefined && landed?.month === month
    return (
      <h2 className="sticky top-0 z-10 flex h-9 items-end bg-[var(--sx-bg)] px-3 pb-1.5 sx-note text-ink-fg-2">
        <span key={hit ? landed.n : 0} className={hit ? 'sx-landed' : undefined}>
          {title}
        </span>
      </h2>
    )
  }

  const rowActions = useMemo(
    (): SearchRowActions => ({
      select(key) {
        setPicked(key)
        focusInput()
      },
      open: actions.open,
      toggleThread(key, item) {
        const rows = item.kind === 'mail' ? (item.thread?.length ?? 0) : 0
        setExpanded((prev) => {
          const next = new Map(prev)
          if (!next.delete(key)) next.set(key, rows * THREAD_ROW_HEIGHT)
          return next
        })
      },
      openMail: actions.openMail
    }),
    [actions, focusInput]
  )

  const resultRow = (
    key: string,
    item: SearchItem,
    date: string | undefined,
    repeat = false
  ): React.ReactElement => (
    <SearchRow
      key={key}
      id={optionId(key)}
      rowKey={key}
      item={item}
      date={date}
      repeat={repeat}
      selected={activeKey === key}
      expanded={expanded.has(key)}
      position={positionOf(key) + 1}
      total={count}
      actions={rowActions}
    />
  )

  const timelineRow = (index: number): React.ReactElement => {
    const key = `t:${index}`
    const item = timeline.itemAt(index)
    if (item) {
      return resultRow(
        key,
        item,
        item.date ? dayInMonth(item.date, lang) : undefined,
        bestIds.has(item.id)
      )
    }
    return timeline.failedAt(index) ? (
      <div key={key} className="sx-row">
        <span />
        <button
          type="button"
          tabIndex={-1}
          onClick={timeline.retry}
          className="col-span-2 text-left hover:text-ink-fg"
        >
          {t('search.pageFailed')}
        </button>
      </div>
    ) : (
      <div
        key={key}
        id={optionId(key)}
        role="option"
        aria-selected={activeKey === key}
        aria-busy
        aria-label={t('search.loadingRow')}
        className="sx-row"
      >
        <span className="sx-blank" />
        <span className="sx-blank" />
        <span className="sx-blank" style={{ width: `${40 + ((index * 17) % 35)}%` }} />
      </div>
    )
  }

  const commandRow = (command: SearchCommand, note = command.note): React.ReactElement => {
    const shortcut = command.shortcut && shortcutDisplay(command.shortcut)
    return (
      <div
        key={command.key}
        id={optionId(command.key)}
        role="option"
        aria-selected={activeKey === command.key}
        className="sx-row !grid-cols-[minmax(0,1fr)_auto]"
        onClick={() => runCommand(command)}
      >
        <span className="truncate">
          <span className="t">{command.label}</span>
          {note && <span className="ml-3">{note}</span>}
        </span>
        {shortcut && <kbd className="sx-key">{shortcut}</kbd>}
      </div>
    )
  }

  const recentRow = (row: RecentRow): React.ReactElement => {
    const { item } = row
    const kind = plainKind(row)
    const Icon = kind === 'chat' ? MessagesSquare : Briefcase
    const selected = activeKey === row.key
    return item ? (
      <SearchRow
        key={row.key}
        id={optionId(row.key)}
        rowKey={row.key}
        item={item}
        date={item.date ? fullDay(item.date, lang) : undefined}
        selected={selected}
        expanded={false}
        actions={{ ...rowActions, open: () => openRecent(row) }}
      />
    ) : (
      <div
        key={row.key}
        id={optionId(row.key)}
        role="option"
        aria-selected={selected}
        className="sx-row"
        onClick={() => (selected ? openRecent(row) : rowActions.select(row.key))}
      >
        {kind === 'task' ? (
          <ListChecksIcon size={15} active={false} />
        ) : (
          <Icon size={15} strokeWidth={1.7} aria-hidden />
        )}
        <span className="truncate">{t(`search.kind.${kind}`)}</span>
        <span className="t truncate">{row.entry.title}</span>
      </div>
    )
  }

  const failed = searching && head && view !== 'ai' ? head.failed : []
  const warnings = searching && head && settled && view !== 'ai' ? head.query.warnings : []
  const ticks = useMemo(() => railTicks(headMonths ?? [], currentMonth()), [headMonths])
  const fixedTitle =
    view === 'ai'
      ? t('search.section.cited')
      : showSimilar
        ? t(exact ? 'search.section.similar' : 'search.section.similarOnly')
        : t('search.section.best')
  // 有命中时「意思相近」没查成不用说；没有命中时要靠它，得说清楚。
  const similarFailed = searching && settled && !exact && view !== 'ai' && similarQuery.isError
  const stateMessage = (): string | null => {
    if (!searching || view === 'ai' || view === 'similar' || main.isError) return null
    if (exact) return total === 0 && best.length === 0 ? t('search.state.noneInKind') : null
    if (!settled) return t('search.state.searching')
    if (similar.length > 0 || similarFailed) return null
    return similarPending ? t('search.state.searchingSimilar') : t('search.state.none')
  }
  const message = stateMessage()

  const enterLabel = activeCommand
    ? t('search.footer.run')
    : activeItem
      ? t(`search.open.${activeItem.kind}`)
      : activeRecent
        ? t(`search.open.${plainKind(activeRecent)}`)
        : null

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col" onKeyDown={onKeyDown}>
      <div className="flex h-14 shrink-0 items-center gap-3 px-5">
        <Search size={18} strokeWidth={1.8} className="shrink-0 text-ink-fg-2" aria-hidden />
        <input
          ref={inputRef}
          data-autofocus
          type="text"
          value={composing ?? query}
          onChange={(e) => {
            const { value } = e.target
            if ((e.nativeEvent as InputEvent).isComposing) setComposing(value)
            else commitComposition(value)
          }}
          onCompositionEnd={(e) => commitComposition(e.currentTarget.value)}
          // 有的情况下失焦收不到 compositionend。
          onBlur={(e) => {
            if (composing !== null) commitComposition(e.currentTarget.value)
          }}
          // 接口只收 500 个字符以内的查询。
          maxLength={500}
          autoComplete="off"
          spellCheck={false}
          role="combobox"
          aria-expanded
          aria-autocomplete="list"
          aria-controls={listId}
          aria-activedescendant={activeKey === null ? undefined : optionId(activeKey)}
          aria-label={t('search.title')}
          placeholder={t('search.placeholder', { key: shortcutDisplay('paletteCommands') ?? '' })}
          // 打开动画开始时容器是 visibility: hidden，不单独设成可见就聚焦不了，头几个字会丢。
          className="visible min-w-0 flex-1 bg-transparent text-[17px] leading-6 text-ink-fg outline-none placeholder:text-ink-fg-2"
        />
        {searching &&
          head?.query.conditions
            .filter(({ raw }) => query.includes(raw))
            .map((condition) => {
              const label = conditionLabel(condition, t, lang)
              return (
                <button
                  key={`${condition.field}:${condition.raw}`}
                  type="button"
                  aria-label={t('search.condition.remove', { label })}
                  onClick={() => {
                    setQuery(removeCondition(query, condition.raw))
                    focusInput()
                  }}
                  className="group inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-ink-fg/[0.08] px-2 sx-note text-ink-fg-1 hover:text-ink-fg"
                >
                  <span className="max-w-[240px] truncate">{label}</span>
                  <X
                    size={12}
                    strokeWidth={2}
                    className="text-ink-fg-2 group-hover:text-ink-fg"
                    aria-hidden
                  />
                </button>
              )
            })}
        {onPin && searching && (
          <HoverTip asChild side="bottom" text={t('search.pin')}>
            <button
              type="button"
              onClick={onPin}
              aria-label={t('search.pin')}
              className="grid h-7 w-7 place-items-center rounded-md text-ink-fg-2 hover:bg-ink-fg/[0.08] hover:text-ink-fg"
            >
              <AppWindow size={15} strokeWidth={1.7} />
            </button>
          </HoverTip>
        )}
      </div>

      {empty && history.length > 0 && (
        <div className="flex shrink-0 items-center gap-1 overflow-hidden px-2 pb-2">
          {history.map((past) => (
            <button
              key={past}
              type="button"
              onClick={() => {
                setQuery(past)
                focusInput()
              }}
              onKeyDown={(e) => {
                if (!matchesKeymap(e, 'paletteRemoveRecent')) return
                e.preventDefault()
                removeHistory(past)
                focusInput()
              }}
              className="h-7 max-w-[240px] shrink-0 truncate rounded-md px-2.5 text-aux text-ink-fg-2 hover:bg-ink-fg/[0.07] hover:text-ink-fg"
            >
              {past}
            </button>
          ))}
        </div>
      )}
      {showTabs && (
        <div className="shrink-0 px-2 pb-2">
          <div ref={tabsRef} role="tablist" aria-label={t('search.view.label')} className="sx-tabs">
            {pill && (
              <span
                className="sx-tab-bg"
                style={{ width: pill.w, transform: `translateX(${pill.x}px)` }}
              />
            )}
            {views.map(({ id, label, count: n }) => (
              <button
                key={id}
                type="button"
                role="tab"
                tabIndex={-1}
                aria-selected={view === id}
                aria-controls={listId}
                onClick={() => switchView(id)}
                className="sx-tab"
              >
                {label}
                {n !== null && <span className="sx-tab-n">{n}</span>}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex min-h-0 flex-1 border-t border-ink-border-soft">
        <div className="flex min-w-0 flex-1">
          <div
            ref={listRef}
            onScroll={onScroll}
            className="relative min-w-0 flex-1 overflow-y-auto px-2 pb-6 scrollbar-none"
          >
            {warnings.map((code) => (
              <p key={code} className="px-3 pt-3 sx-note text-ink-fg-2">
                {formatSearchWarning(code, t)}
              </p>
            ))}
            {failed.length > 0 && (
              <Notice
                text={t('search.state.partial', {
                  kinds: failed.map((id) => t(`search.kind.${id}`)).join(t('search.listSeparator'))
                })}
                onRetry={() => void main.refetch()}
              />
            )}
            {searching && view !== 'ai' && main.isError && (
              <Notice text={t('search.state.failed')} onRetry={() => void main.refetch()} />
            )}
            {similarFailed && (
              <Notice
                text={t('search.state.similarFailed')}
                onRetry={() => void similarQuery.refetch()}
              />
            )}
            {searching && view === 'ai' && (
              <SearchAnswer
                ai={ai}
                onRetry={() => void runAi()}
                onOpenSettings={() => {
                  onLeave?.()
                  void navigate({
                    to: '/settings',
                    search: { tab: 'ai', anchor: AI_TAB_ANCHOR_IDS.modelServices }
                  })
                  scrollToAnchorWhenReady(
                    AI_TAB_ANCHOR_IDS.modelServices,
                    AI_TAB_ANCHOR_IDS.gateway
                  )
                }}
              />
            )}
            <div
              id={listId}
              role="listbox"
              aria-label={t(commandMode ? 'search.command.list' : 'search.results')}
              className={cn(commandMode && 'pt-2')}
            >
              {commandMode &&
                commands.groups.map((group) => (
                  <section key={group.id} role="group" aria-label={group.title}>
                    <h2 className="flex h-8 items-end truncate px-3 pb-1.5 sx-note text-ink-fg-2">
                      {group.title}
                    </h2>
                    {group.commands.map((command) => commandRow(command))}
                  </section>
                ))}
              {inline && <div className="pt-2">{commandRow(inline, t('search.command.note'))}</div>}
              {showSimilar && !exact && canAskAi && settled && (
                <button
                  type="button"
                  onClick={() => void runAi()}
                  className="mt-2 flex h-10 w-full items-center gap-2.5 rounded-lg px-3 text-left text-body text-ink-fg hover:bg-ink-fg/[0.05]"
                >
                  <Sparkles size={15} strokeWidth={1.8} className="text-coral" aria-hidden />
                  {t('search.askAiInstead')}
                  <Kbd shortcut="paletteAiSearch" className="sx-key ml-auto" />
                </button>
              )}
              {recentRows.length > 0 && (
                <section role="group" aria-label={t('search.recents')}>
                  {heading(t('search.recents'))}
                  {recentRows.map(recentRow)}
                </section>
              )}
              {fixed.length > 0 && (
                <section role="group" aria-label={fixedTitle}>
                  {heading(fixedTitle)}
                  {fixed.map((row) => resultRow(row.key, row.item, row.date))}
                </section>
              )}
              <div ref={timelineRef}>
                {blocks.map((block) => {
                  const { from, to } = visibleRows(block, extra, windowTop, windowBottom)
                  const end = block.start + block.count
                  const title = block.month && monthLabel(block.month, lang)
                  return (
                    <section
                      key={block.month ?? 'all'}
                      role="group"
                      data-month={block.month ?? undefined}
                      aria-label={title ?? t(`search.kind.${kind === 'all' ? 'person' : kind}`)}
                    >
                      {title ? heading(title, block.month ?? undefined) : <div className="h-2" />}
                      <div
                        style={{ height: rowTop(block, from, extra) - block.top - block.heading }}
                      />
                      {Array.from({ length: to - from }, (_, i) => timelineRow(from + i))}
                      <div
                        style={{ height: rowTop(block, end, extra) - rowTop(block, to, extra) }}
                      />
                    </section>
                  )
                })}
              </div>
            </div>
            {commandMode && commands.groups.length === 0 && (
              <p className="px-3 py-3 text-body text-ink-fg-2">{t('search.command.none')}</p>
            )}
            {empty && (
              <section aria-label={t('palette.commands.title')}>
                <h2 className="flex h-9 items-end px-3 pb-1.5 sx-note text-ink-fg-2">
                  {t('palette.commands.title')}
                </h2>
                <p className="px-3 pb-2 pt-1 text-aux text-ink-fg-1">
                  {t('search.command.hintBefore')}{' '}
                  <Kbd shortcut="paletteCommands" className="sx-key mx-0.5" />{' '}
                  {t('search.command.hintAfter')}
                </p>
                <div className="flex flex-wrap gap-1.5 px-3">
                  {commands.examples.map((name) => (
                    <button
                      key={name}
                      type="button"
                      tabIndex={-1}
                      onClick={() => {
                        setQuery(`/${name}`)
                        focusInput()
                      }}
                      className="sx-hint"
                    >
                      <span className="text-ink-fg-2">/</span>
                      {name}
                    </button>
                  ))}
                </div>
              </section>
            )}
            {showTimeline && view === 'all' && head.counts.weak > 0 && (
              <WeakToggle
                shown={showWeak}
                n={head.counts.weak}
                onToggle={() => {
                  setPicked(null)
                  setExpanded(new Map())
                  setShowWeak(!showWeak)
                }}
              />
            )}
            <p role="status" className={message ? 'px-3 py-3 text-body text-ink-fg-2' : 'sr-only'}>
              {message ?? (settled && exact ? t('search.resultCount', { n: head.counts.all }) : '')}
            </p>
          </div>
          {ticks.length > 1 && (
            <SearchRail ticks={ticks} now={now ?? headMonths?.[0]?.month ?? null} onJump={jump} />
          )}
        </div>

        {!compact && !commandMode && (
          <aside className="flex w-[38%] min-w-[340px] max-w-[440px] shrink-0 flex-col border-l border-ink-border-soft">
            {activeItem ? (
              <SearchPreview
                key={activeItem.id}
                item={activeItem}
                terms={head?.query.terms ?? NO_TERMS}
                actions={actions}
              />
            ) : (
              <div className="flex-1" />
            )}
            {aside.length > 0 && (
              <section
                aria-label={t('search.view.similar')}
                className="sx-late shrink-0 border-t border-ink-border-soft px-3 pb-3 pt-3"
              >
                <h2 className="px-3 pb-1 sx-note text-ink-fg-2">{t('search.view.similar')}</h2>
                <div role="listbox" aria-label={t('search.view.similar')}>
                  {aside.map((item) => {
                    const key = `s:${item.id}`
                    return (
                      <div
                        key={key}
                        id={optionId(key)}
                        role="option"
                        aria-selected={activeKey === key}
                        onClick={() => {
                          if (activeKey === key) actions.open(item)
                          else {
                            setPicked(key)
                            focusInput()
                          }
                        }}
                        className="sx-row !h-8 !grid-cols-[52px_minmax(0,1fr)_auto]"
                      >
                        <span className="truncate">{item.who}</span>
                        <span className="truncate text-ink-fg-1">{plainText(item.title)}</span>
                        <span className="d">{item.date && fullDay(item.date, lang)}</span>
                      </div>
                    )
                  })}
                </div>
              </section>
            )}
          </aside>
        )}
      </div>

      <footer className="flex h-10 shrink-0 items-center gap-5 border-t border-ink-border-soft px-5 sx-note text-ink-fg-2">
        {enterLabel && (
          <span>
            <Kbd shortcut="paletteRun" className="sx-key mr-1.5" />
            {enterLabel}
          </span>
        )}
        {showTabs && !compact && (
          <span>
            <Kbd shortcut="paletteNextGroup" className="sx-key mr-1.5" />
            {t('search.footer.switchKind')}
          </span>
        )}
        <span className="ml-auto flex gap-5">
          {canAskAi && ai.status === 'idle' && (
            <button type="button" onClick={() => void runAi()} className="hover:text-ink-fg">
              {t('search.footer.askAi')}
              <Kbd shortcut="paletteAiSearch" className="sx-key ml-1.5" />
            </button>
          )}
          {ai.status === 'running' && (
            <button
              type="button"
              onClick={() => {
                session.getState().stopAi()
                focusInput()
              }}
              className="hover:text-ink-fg"
            >
              {t('search.footer.stopAi')}
            </button>
          )}
          {empty && (
            <button
              type="button"
              onClick={() => {
                setQuery('/')
                focusInput()
              }}
              className="hover:text-ink-fg"
            >
              {t('palette.commands.title')}
              <Kbd shortcut="paletteCommands" className="sx-key ml-1.5" />
            </button>
          )}
        </span>
      </footer>
    </div>
  )
}

function Notice({ text, onRetry }: { text: string; onRetry(): void }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <p role="alert" className="px-3 pt-3 text-body text-ink-fg-2">
      {text}
      <button type="button" onClick={onRetry} className="ml-3 text-ink-fg hover:underline">
        {t('common.reload')}
      </button>
    </p>
  )
}

function WeakToggle({
  shown,
  n,
  onToggle
}: {
  shown: boolean
  n: number
  onToggle(): void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <button
      type="button"
      onClick={onToggle}
      className="mt-3 h-9 w-full rounded-lg px-3 text-left sx-note text-ink-fg-2 hover:bg-ink-fg/[0.05] hover:text-ink-fg"
    >
      {shown ? t('search.weak.hide') : t('search.weak.show', { n })}
    </button>
  )
}
