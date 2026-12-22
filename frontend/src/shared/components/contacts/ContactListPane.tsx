// 通讯录的列表栏：标题和 Agent 入口、来往 / 全部切换和三个工具钮、搜索框，下面是虚拟滚动的联系人。

import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { List, type ListImperativeAPI } from 'react-window'
import type { ContactBackfillProgress, ContactSort, ContactView } from '@shared/api/types/contact'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { useNowTick } from '@shared/hooks/useNowTick'
import { cn } from '@shared/lib/cn'
import {
  ArrowUpDownIcon,
  LayersIcon,
  Rows3,
  SearchIcon,
  SparklesIcon,
  ContactRoundIcon,
  X
} from '@shared/components/icons'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { StaleDataNotice } from '@shared/components/feedback/StaleDataNotice'
import { Button } from '@shared/components/ui/button'
import { Chip } from '@shared/components/ui/Chip'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { Kbd } from '@shared/components/ui/Kbd'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { SegmentedControl } from '@shared/components/ui/segmented'

import { BackfillBar } from './BackfillBar'
import { ContactListSkeleton } from './ContactSkeleton'
import { ContactVirtualRow, type ContactRowActions, type ContactRowsProps } from './ContactRow'
import {
  CONTACT_GROUP_BYS,
  CONTACT_SORTS,
  rowHeightFor,
  shouldFetchNextContactPage,
  type ContactDensity,
  type ContactGroupBy,
  type ContactKindBucket,
  type ContactListRow
} from './contactListModel'
import { contactKeysYield } from './useContactKeyboardNav'

const KIND_BUCKETS: readonly ContactKindBucket[] = ['person', 'robot', 'list', 'hidden']

/** 搜索防抖（主 session 裁决项 6：搜索走服务端 LIKE，即输即搜）。 */
const SEARCH_DEBOUNCE_MS = 250

/** 列表头的工具钮：选了非默认项时用强调色。 */
function toolButtonClass(open: boolean, active: boolean): string {
  return cn(
    'w-7 shrink-0 px-0',
    active ? 'text-coral hover:text-coral' : 'text-ink-fg-2',
    open && 'bg-ink-3'
  )
}

export interface ContactListPaneProps {
  view: ContactView
  onViewChange(view: ContactView): void
  /** 防抖后的搜索词（已 trim）。🔴 输入框自身的状态**在本组件内部**（task 08-20 P1-6）：
   *  它原先住在 `ContactsWorkspace`，于是每敲一个字符整个工作台（列表可见行 + 千行详情树）
   *  重渲染一次 —— 防抖只挡住了网络请求，挡不住渲染。
   *  🔴 传进来的回调必须是稳定引用（否则下面那条防抖 effect 每次父层重渲染都会重开计时器）。 */
  onSearchChange(q: string): void
  sort: ContactSort
  onSortChange(sort: ContactSort): void
  groupBy: ContactGroupBy
  onGroupByChange(groupBy: ContactGroupBy): void
  density: ContactDensity
  onDensityChange(density: ContactDensity): void
  kindFilter: ReadonlySet<ContactKindBucket>
  onKindFilterToggle(bucket: ContactKindBucket): void
  rows: ContactListRow[]
  /** 当前视图（含搜索与 chips 过滤）实际列出的联系人数 —— 头部计数。 */
  total: number
  loading: boolean
  /** 列表没读出来的原因；null = 没出错。 */
  error: unknown
  /** 手里还有旧数据时，那份数据的取得时刻；没有数据就是 null。 */
  staleSince: number | null
  onRetry(): void
  /** 「全部」视图的类型筛选恢复成全选。 */
  onResetKinds(): void
  /** 滚到接近底部时续拉下一页（keyset 分页）。 */
  onLoadMore(): void
  /** 还有没有下一页 —— 没有就不必挂滚动回调。 */
  hasMore: boolean
  progress: ContactBackfillProgress | undefined
  selectedId: number | null
  onToggleGroup(groupKey: string): void
  actions: ContactRowActions
  /** WP7 治理台入口。2026-08-19 cutover 后总闸已退役，唯一调用方（Workspace）恒传 true；
   *  胶囊显隐只由本 prop 门控。 */
  agentEnabled: boolean
  /** 待审建议数；`0` 只去掉徽标，胶囊照常在（原型 `sugCount>0 &&` 只门徽标）。 */
  pendingCount: number
  onOpenAgent(): void
}

export function ContactListPane(props: ContactListPaneProps): React.ReactElement {
  const { t } = useTranslation()
  const [sortMenuOpen, setSortMenuOpen] = useState(false)
  const [groupMenuOpen, setGroupMenuOpen] = useState(false)
  const [qInput, setQInput] = useState('')
  /** 已经交给上层的搜索词；和输入框不一致时，列表里还是上一次搜索的结果。 */
  const sentQRef = useRef('')
  const sortTriggerRef = useRef<HTMLButtonElement>(null)
  const groupTriggerRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<ListImperativeAPI | null>(null)

  const { hasMore, onLoadMore, onSearchChange, rows, selectedId } = props

  // 虚拟列表里视口外的行不在 DOM 中：j/k 换人后要把选中行滚进视口，否则选中项在视觉上丢失。
  // 每个选中值只滚一次，翻页续拉或刷新不会把用户手动滚走的位置拽回来；行还没出现
  // （分页未到）就等 rows 变了再试。
  const scrolledIdRef = useRef<number | null>(null)
  useEffect(() => {
    if (selectedId === null) {
      scrolledIdRef.current = null
      return
    }
    if (scrolledIdRef.current === selectedId) return
    const index = rows.findIndex((row) => row.type === 'contact' && row.item.id === selectedId)
    if (index < 0) return
    scrolledIdRef.current = selectedId
    listRef.current?.scrollToRow({ index, align: 'auto' })
  }, [rows, selectedId])

  const focusSearch = useCallback((evt: KeyboardEvent): boolean => {
    if (contactKeysYield(evt.target)) return false
    evt.preventDefault()
    searchRef.current?.focus()
    return true
  }, [])
  useKeymapShortcut('contactsSearch', focusSearch)

  /** 列表里某一行（虚拟列表只渲染视口附近的行；滚动由上面的选中 effect 负责，所以等一帧）。 */
  const focusRow = (id: number): void => {
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`[data-contact-id="${id}"]`)?.focus()
    })
  }
  // 搜索框的键盘出口：Esc 先清空、再离开；↓ / Enter 离开并选中第一条结果，接着用 j/k 换人。
  const onSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      if (qInput !== '') {
        setQInput('')
        return
      }
      event.currentTarget.blur()
      if (selectedId !== null) focusRow(selectedId)
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'Enter') return
    const typed = qInput.trim()
    if (typed !== sentQRef.current || props.loading) {
      // 列表还是上一次搜索的结果，选第一条会选错人：把这次的词立刻发出去，等结果出来再按。
      event.preventDefault()
      if (typed !== sentQRef.current) {
        sentQRef.current = typed
        onSearchChange(typed)
      }
      return
    }
    const first = rows.find((row) => row.type === 'contact')
    if (first?.type !== 'contact') return
    event.preventDefault()
    event.currentTarget.blur()
    props.actions.onOpen(first.item)
    focusRow(first.item.id)
  }

  // 搜索防抖 → 上行给 workspace 当查询条件（主 session 裁决项 6：搜索走服务端 LIKE，即输即搜）。
  useEffect(() => {
    const timer = window.setTimeout(() => {
      sentQRef.current = qInput.trim()
      onSearchChange(qInput.trim())
    }, SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [onSearchChange, qInput])

  // 续拉阈值走 `shouldFetchNextContactPage`（纯函数，见那里的注释）。react-query 的
  // infinite query 对重复 fetchNextPage 幂等（in-flight 时是 no-op），这里只再挡一道 hasMore。
  const handleRowsRendered = useCallback(
    (range: { stopIndex: number }): void => {
      if (!hasMore) return
      if (shouldFetchNextContactPage(range.stopIndex, rows.length)) onLoadMore()
    },
    [hasMore, onLoadMore, rows.length]
  )

  // 按类型筛选只在已加载的行里做：当前几页里一个都没有时继续往后拉，拉完了才能说「没有」。
  // 失败时停手，不然会一直重试。
  const { error } = props
  const filtersAllOff = props.view === 'all' && props.kindFilter.size === 0
  const stillLooking = rows.length === 0 && hasMore && !filtersAllOff && error == null
  useEffect(() => {
    if (stillLooking) onLoadMore()
  }, [stillLooking, onLoadMore])

  // manager 档的菜单 label 是特例映射（裁决 7：不动 §5 key 表，
  // `contacts.group.byManager` 已在两 locale），其余保持 groupBy 模板。
  const groupByLabel = (groupBy: ContactGroupBy): string =>
    groupBy === 'manager' ? t('contacts.group.byManager') : t(`contacts.groupBy.${groupBy}`)

  const sortItems: PopmenuItem[] = [
    { kind: 'label', id: 'sort-label', label: t('contacts.sort.label') },
    ...CONTACT_SORTS.map(
      (sort): PopmenuItem => ({
        kind: 'radio',
        id: `sort-${sort}`,
        label: t(`contacts.sort.${sort}`),
        checked: props.sort === sort,
        onSelect: () => props.onSortChange(sort)
      })
    )
  ]
  const groupItems: PopmenuItem[] = [
    { kind: 'label', id: 'group-label', label: t('contacts.groupBy.label') },
    ...CONTACT_GROUP_BYS.map(
      (groupBy): PopmenuItem => ({
        kind: 'radio',
        id: `group-${groupBy}`,
        label: groupByLabel(groupBy),
        checked: props.groupBy === groupBy,
        onSelect: () => props.onGroupByChange(groupBy)
      })
    )
  ]

  // 一份数据都没有，或者后面的页没读到、眼下一行也列不出来：都还不能说「没有」。
  const loadFailed =
    error != null && (props.staleSince === null || (rows.length === 0 && hasMore && !filtersAllOff))
  const empty = !props.loading && !stillLooking && props.rows.length === 0
  const searchEmpty = empty && qInput.trim() !== ''
  const bucketEmpty = empty && props.view === 'all' && props.kindFilter.size < KIND_BUCKETS.length
  const scanning = props.progress !== undefined && !props.progress.drained

  const now = useNowTick()
  const rowProps: ContactRowsProps = {
    rows: props.rows,
    density: props.density,
    selectedId: props.selectedId,
    now,
    onToggleGroup: props.onToggleGroup,
    ...props.actions
  }

  return (
    <section aria-label={t('contacts.nav.title')} className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b border-[var(--hairline)] px-3 pb-2 pt-2.5">
        <div className="flex h-7 items-center gap-2">
          <h1 className="min-w-0 truncate text-body font-semibold text-ink-fg">
            {t('contacts.nav.title')}
          </h1>
          <span className="flex-1" />
          {props.agentEnabled ? (
            <HoverTip asChild side="bottom" text={t('contacts.agent.pillTitle')}>
              <Button type="button" variant="ghost" size="sm" onClick={props.onOpenAgent}>
                <SparklesIcon />
                {t('contacts.agent.pill')}
                {props.pendingCount > 0 ? (
                  <span
                    aria-label={t('contacts.agent.pendingBadge', { count: props.pendingCount })}
                    className="font-semibold tabular-nums text-coral"
                  >
                    {props.pendingCount}
                  </span>
                ) : null}
              </Button>
            </HoverTip>
          ) : null}
        </div>

        <div className="mt-2 flex items-center gap-2">
          <SegmentedControl
            ariaLabel={t('contacts.nav.title')}
            value={props.view}
            onChange={props.onViewChange}
            options={[
              { value: 'known', label: t('contacts.view.known') },
              { value: 'all', label: t('contacts.view.all') }
            ]}
          />
          <span className="min-w-0 truncate text-aux tabular-nums text-ink-fg-2">
            {t('contacts.list.count', { count: props.total })}
          </span>
          <span className="flex-1" />

          <div className="relative -mr-2">
            <HoverTip
              asChild
              side="bottom"
              text={t('contacts.groupBy.current', { value: groupByLabel(props.groupBy) })}
            >
              <Button
                ref={groupTriggerRef}
                type="button"
                variant="ghost"
                size="sm"
                aria-haspopup="menu"
                aria-expanded={groupMenuOpen}
                aria-label={t('contacts.groupBy.label')}
                onClick={() => setGroupMenuOpen((open) => !open)}
                className={toolButtonClass(groupMenuOpen, props.groupBy !== 'none')}
              >
                <LayersIcon />
              </Button>
            </HoverTip>
            <Popmenu
              open={groupMenuOpen}
              onClose={() => setGroupMenuOpen(false)}
              ariaLabel={t('contacts.groupBy.label')}
              items={groupItems}
              triggerRef={groupTriggerRef}
              align="end"
              width={200}
            />
          </div>

          <div className="relative -mr-2">
            <HoverTip
              asChild
              side="bottom"
              text={t('contacts.sort.current', { value: t(`contacts.sort.${props.sort}`) })}
            >
              <Button
                ref={sortTriggerRef}
                type="button"
                variant="ghost"
                size="sm"
                aria-haspopup="menu"
                aria-expanded={sortMenuOpen}
                aria-label={t('contacts.sort.label')}
                onClick={() => setSortMenuOpen((open) => !open)}
                className={toolButtonClass(sortMenuOpen, false)}
              >
                <ArrowUpDownIcon />
              </Button>
            </HoverTip>
            <Popmenu
              open={sortMenuOpen}
              onClose={() => setSortMenuOpen(false)}
              ariaLabel={t('contacts.sort.label')}
              items={sortItems}
              triggerRef={sortTriggerRef}
              align="end"
              width={200}
            />
          </div>

          {/* aria-pressed 报当前是不是宽松；提示写点了会怎样。 */}
          <HoverTip
            asChild
            side="bottom"
            text={t(
              props.density === 'compact'
                ? 'contacts.density.switchToComfortable'
                : 'contacts.density.switchToCompact'
            )}
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={t('contacts.density.comfortableToggle')}
              aria-pressed={props.density === 'comfortable'}
              onClick={() =>
                props.onDensityChange(props.density === 'compact' ? 'comfortable' : 'compact')
              }
              className={toolButtonClass(false, props.density === 'comfortable')}
            >
              <Rows3 />
            </Button>
          </HoverTip>
        </div>

        <div className="relative mt-2">
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-ink-fg-3"
          >
            <SearchIcon size={14} active={false} />
          </span>
          <Input
            ref={searchRef}
            value={qInput}
            onChange={(event) => setQInput(event.target.value)}
            onKeyDown={onSearchKeyDown}
            placeholder={t('contacts.search.placeholder')}
            aria-label={t('contacts.search.placeholder')}
            className="pl-8 pr-9"
          />
          {qInput !== '' ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={t('contacts.search.clear')}
              onClick={() => setQInput('')}
              className="absolute right-1 top-1/2 size-6 -translate-y-1/2 px-0 text-ink-fg-2 [&_svg]:size-3.5"
            >
              <X />
            </Button>
          ) : (
            <Kbd
              shortcut="contactsSearch"
              className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2"
            />
          )}
        </div>

        {props.view === 'all' ? (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {KIND_BUCKETS.map((bucket) => (
              <Chip
                key={bucket}
                pressed={props.kindFilter.has(bucket)}
                onClick={() => props.onKindFilterToggle(bucket)}
              >
                {t(`contacts.group.${bucket}`)}
              </Chip>
            ))}
          </div>
        ) : null}
      </div>

      <BackfillBar progress={props.progress} />
      {error != null && !loadFailed && props.staleSince !== null ? (
        <StaleDataNotice
          updatedAt={props.staleSince}
          onRetry={props.onRetry}
          className="mx-3 mt-2 shrink-0"
        />
      ) : null}

      {/* 列表主体 */}
      <div className="min-h-0 flex-1">
        {loadFailed ? (
          <QueryErrorState
            fill
            title={t('contacts.empty.loadFailed')}
            error={error}
            onRetry={props.onRetry}
          />
        ) : filtersAllOff ? (
          <EmptyState
            fill
            icon={<ContactRoundIcon size={20} />}
            title={t('contacts.empty.filters')}
            hint={t('contacts.empty.filtersHint')}
          />
        ) : searchEmpty ? (
          <EmptyState
            fill
            icon={<SearchIcon size={20} />}
            title={t('contacts.empty.search', { q: qInput.trim() })}
            hint={t(
              props.view === 'all' ? 'contacts.empty.searchHintAll' : 'contacts.empty.searchHint'
            )}
            action={
              <div className="flex items-center gap-2">
                {/* 「来往」视图只含有往来的人；换到「全部」，搜索词保留。 */}
                {props.view !== 'all' ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => props.onViewChange('all')}
                  >
                    {t('contacts.empty.searchInAll')}
                  </Button>
                ) : null}
                <Button type="button" variant="secondary" size="sm" onClick={() => setQInput('')}>
                  {t('contacts.search.clear')}
                </Button>
              </div>
            }
          />
        ) : bucketEmpty ? (
          <EmptyState
            fill
            icon={<ContactRoundIcon size={20} />}
            title={t('contacts.empty.bucket')}
            action={
              <Button type="button" variant="secondary" size="sm" onClick={props.onResetKinds}>
                {t('contacts.empty.showAllKinds')}
              </Button>
            }
          />
        ) : empty ? (
          <EmptyState
            fill
            icon={<ContactRoundIcon size={20} />}
            title={t(scanning ? 'contacts.empty.library' : 'contacts.empty.libraryDone')}
            hint={t(scanning ? 'contacts.empty.libraryHint' : 'contacts.empty.libraryDoneHint')}
          />
        ) : props.rows.length === 0 ? (
          // 冷启动骨架。🔴 只在**没有任何行**时出：`useContactList` 带
          // `placeholderData:(prev)=>prev`，切视图 / 改搜索时上一份数据还在，那时候把列表
          // 换成骨架等于把已经能看的内容藏起来（比留旧数据更糟）。
          <ContactListSkeleton density={props.density} />
        ) : (
          <List<ContactRowsProps>
            listRef={listRef}
            rowComponent={ContactVirtualRow}
            rowCount={props.rows.length}
            rowHeight={(index: number) => rowHeightFor(props.rows[index], props.density)}
            rowProps={rowProps}
            onRowsRendered={handleRowsRendered}
            className="scrollbar-none"
            style={{ height: '100%' }}
          />
        )}
      </div>
    </section>
  )
}
