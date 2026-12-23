// Sprint 20 — 报告页：master 列表（cadence 过滤）+ 详情（BlockRenderer
// + generating/failed/empty 态）。窄屏单栏 + 返回栈。移植自 ~/Downloads/agents/reports.jsx。
//
// 08-27 P3：从 `/agents?tab=reports` 拆成一级域 `/reports`。清单列即报告域的二级栏
// （宽读 `--app-second-w`：09-01 侧栏批起是报告域自己的记忆值，默认 336），选中项由 URL 的 `$reportId` 决定 ——
// 原来的组件内 `picked` state 与 reportNavigation store-intent 一并退役。
//
// 窄屏（<780，只在 web 构件里够得着）的单栏切换同样看 URL：有 `$reportId` 就是详情、
// 没有就是清单，「返回列表」= 导航回 `/reports`。原来那个 `mobileDetail` state 一并
// 退役 —— 留着它的话，通知深链直接落详情路由时它还是 false，会停在清单上。
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { TFunction } from 'i18next'
import { useNavigate, useParams } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { RefreshCw, Trash2 } from 'lucide-react'

import type {
  AgentAvatarConfig,
  ReportAgentConfig,
  ReportBlock,
  ReportCadence,
  ReportHeaderBlock,
  ReportListItem
} from '@shared/api/types'
import { MANUAL_CHAT_REPORT_AGENT_ID, REPORT_CADENCES } from '@shared/api/reportBlocks'
import { cn } from '@shared/lib/cn'
import { useMailApi } from '@shared/hooks/useMailApi'
import { canOpenDetachedWindow, useDetachedMode } from '@shared/state/detached-mode'
import { useTeamsWorkspace } from '@shared/state/teams'
import { navEntry, navigateToNavEntry, navigateToReport } from '@shared/navigation/registry'
import { resolveStaticNavGate } from '@shared/navigation/useNavGates'
import { useHistoryPage } from '@shared/navigation/useNavHistory'
import { useDomainCollapsed } from '@shared/state/nav-shell'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { useNowTick } from '@shared/hooks/useNowTick'
import { useExitingRows } from '@shared/hooks/useExitingRows'
import { pickNeighbor } from '@shared/hooks/useListContinuity'
import { aiErrorReason, type AiErrorReason } from '@shared/lib/aiErrorReason'
import { useDeferredHidden } from '@shared/lib/deferredCommit'
import { useRegisterPaletteCommands } from '@shared/components/command/paletteCommands'
import { contactKeysYield } from '@shared/components/contacts/useContactKeyboardNav'
import { useCursorMenu } from '@shared/components/library/cursorMenu'
import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  ExternalLink,
  Loader2,
  RefreshCwIcon,
  SettingsIcon,
  TriangleAlert
} from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { ListRow, type ListRowProps } from '@shared/components/ui/ListRow'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { StatusText } from '@shared/components/ui/StatusText'
import { Surface } from '@shared/components/ui/Surface'
import { ShimmerText } from '@shared/components/ShimmerText'
import { ErrorBoundary } from '@shared/components/ErrorBoundary'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { StaleDataNotice } from '@shared/components/feedback/StaleDataNotice'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { LeavingRow } from '@shared/components/ui/LeavingRow'
import { BlockRenderer } from './BlockRenderer'
import { EmailSourcePanel } from './EmailSourcePanel'
import { ReportExportButton } from './ReportExportButton'
import { GenerateNow, ReportsEmpty } from './ReportsEmpty'
import { AgentAvatar } from './AgentAvatar'
import { TechnicalDetails } from './TechnicalDetails'
import { BLOCK_TITLE, REPORT_ROW } from './blocks/reportRow'
import { FIXED_RENDER, scrollToEmail, type RenderCtx, type ReportEmailItemForPanel } from './lib'
import { useNarrow, useReport, useReportConfig, useReportList } from './hooks'
import { REPORT_HIDE_SCOPE } from './hideScope'
import { navigateToAgentSettings } from './navigation'
import { isReportGenerating } from './reportRuns'
import { useListRowNav, type ListRowNav } from './useListRowNav'
import { useDeferredDeleteReport } from './useDeferredDeleteReport'
import { reportFullTime, reportNameOf, reportTimeText } from './reportName'
import { useReportRun, type ReportRun } from './useReportRun'

const CADENCE_LABELS: Record<ReportCadence, string> = {
  daily: '日报',
  weekly: '周报',
  monthly: '月报',
  custom: '自定义'
}
const CADENCE_FILTERS: Array<[string, string]> = [
  ['all', '全部'],
  ...REPORT_CADENCES.map((cadence) => [cadence, CADENCE_LABELS[cadence]] as [string, string])
]

/** agent_id → 显示名。 */
function useReportAgentNames(agents: ReportAgentConfig[]): Record<string, string> {
  const { t } = useTranslation()
  return useMemo(
    () => ({
      // manual chat 写的报告归属于哨兵作者（它不是 report_agent 行，故不在 agents 里）。没有这一
      // 条时分组标题会显示裸 id 'custom_ai'。真 agent 排在后面 → 同名 id 以真配置为准。
      [MANUAL_CHAT_REPORT_AGENT_ID]: t('agents.reports.assistantAuthor'),
      ...Object.fromEntries(agents.map((agent) => [agent.id, agent.title || agent.id]))
    }),
    [agents, t]
  )
}

// ─── master 列表行 ───────────────────────────────────────────────────────────
function ReportListRow({
  rowProps,
  item,
  agentNames,
  selected,
  onClick,
  onMenu,
  onDelete
}: {
  rowProps: ReturnType<ListRowNav<string>['rowProps']>
  item: ReportListItem
  agentNames: Record<string, string>
  selected: boolean
  onClick: () => void
  onMenu?: ListRowProps['onMenu']
  /** 不传 = 这一处不提供删除（导航速览），行上不出垃圾桶。 */
  onDelete?: () => void
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const seconds = item.generated_at ?? item.created_at
  const counts = item.cadence === 'custom' ? null : item.counts
  const countLine = counts
    ? [
        t('agents.reports.count.total', { count: counts.total ?? 0 }),
        (counts.urgent ?? 0) > 0 && t('agents.reports.count.urgent', { count: counts.urgent }),
        (counts.replied ?? 0) > 0 && t('agents.reports.count.replied', { count: counts.replied })
      ]
        .filter(Boolean)
        .join(' · ')
    : null
  return (
    <ListRow
      title={reportNameOf(item, agentNames, t)}
      selected={selected}
      onOpen={onClick}
      onMenu={onMenu}
      buttonProps={rowProps}
      description={
        <span
          className="tabular-nums"
          title={seconds == null ? undefined : reportFullTime(seconds * 1000, i18n.language)}
        >
          {[
            seconds != null && reportTimeText(seconds * 1000, t),
            t(`agents.cadence.${item.cadence}`),
            // 按周期生成的旧报告，写它的 Agent 可能已经没了，这种不写「未知」。
            agentNames[item.agent_id] ?? (item.cadence === 'custom' && t('common.unknownAgent'))
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      }
      actions={
        onDelete && (
          <HoverTip
            asChild
            text={t('agents.reports.delete')}
            shortcut="reportsDelete"
            side="left"
            portal
          >
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tabIndex={rowProps.tabIndex}
              aria-label={t('agents.reports.delete')}
              onClick={onDelete}
              className="size-5 text-ink-fg-2 hover:bg-fail/10 hover:text-fail [&_svg]:size-3.5"
            >
              <Trash2 aria-hidden />
            </Button>
          </HoverTip>
        )
      }
    >
      {item.status === 'ready' ? (
        countLine === null ? undefined : (
          <span className="block truncate text-aux tabular-nums text-ink-fg-2">{countLine}</span>
        )
      ) : (
        <StatusText
          tone={item.status === 'failed' ? 'fail' : 'neutral'}
          icon={item.status === 'generating' ? <Loader2 className="animate-spin" /> : undefined}
        >
          {t(`agents.status.${item.status}`)}
        </StatusText>
      )}
    </ListRow>
  )
}

/** 列表行的右键菜单。只在打开时挂载，「再跑一次」按这一份来判断。 */
function ReportRowMenu({
  item,
  title,
  triggerRef,
  onClose,
  onSelect,
  onOpenSettings,
  onDelete
}: {
  item: ReportListItem
  title: string
  triggerRef: React.RefObject<HTMLElement | null>
  onClose: () => void
  onSelect: (id: string) => void
  onOpenSettings?: () => void
  onDelete: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const run = useReportRun(item, onSelect)
  const items = [
    ...(run ? [runMenuItem(run, t)] : []),
    ...reportMenuItems({
      item,
      t,
      onOpenWindow:
        item.status === 'ready' && canOpenDetachedWindow()
          ? () => mailApi.report.openDetached(item.id)
          : undefined,
      onOpenSettings,
      onDelete
    })
  ]
  return (
    <Popmenu
      open
      onClose={onClose}
      ariaLabel={t('agents.reports.menuAria', { title })}
      title={title}
      portal
      align="start"
      width={240}
      triggerRef={triggerRef}
      items={items}
    />
  )
}

// 距底多少 px 触发预取下一页（EmailList 70%/8 行阈值同款思路，这里数据量小，固定距离足够）。
const PREFETCH_THRESHOLD_PX = 200

/** 清单的显示顺序：按周期生成的在前，自定义 Agent 写的按 Agent 分组在后。 */
function groupReports<T extends { item: ReportListItem }>(
  rows: readonly T[]
): {
  scheduled: T[]
  customGroups: Array<[agentId: string, reports: T[]]>
} {
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    if (row.item.cadence !== 'custom') continue
    const group = groups.get(row.item.agent_id) ?? []
    group.push(row)
    groups.set(row.item.agent_id, group)
  }
  return {
    scheduled: rows.filter((row) => row.item.cadence !== 'custom'),
    customGroups: [...groups.entries()]
  }
}

function reportIdOf(item: ReportListItem): string {
  return item.id
}

/** 报告页上这张列表的单键（导航与删除）。只在报告页挂，导航速览里不挂。
 *  重新生成的 R 挂在 ReportDetailView 上：轻窗、列表收起、窄屏只有详情时也要能用。 */
function ReportListKeys({
  nav,
  onDelete
}: {
  nav: ListRowNav<string>
  onDelete: (id: string) => void
}): null {
  const remove = (id: string): void => {
    nav.keepFocus(id)
    onDelete(id)
  }
  useKeymapShortcut('reportsNavDown', nav.moveDown)
  useKeymapShortcut('reportsNavUp', nav.moveUp)
  useKeymapShortcut('reportsDelete', (evt) => nav.actOnRow(evt, remove))
  return null
}

/** 报告域二级栏（页面自管列）。宽读 `--app-second-w`（报告域自己的记忆，nav-shell store）；
 *  导出给侧栏 peek 复用同一组件（layout/peek/ReportsPeekList，`fluid` 档）。 */
export function ReportList({
  items,
  total,
  selectedId,
  onSelect,
  onDelete,
  onOpenSettings,
  filter,
  onFilter,
  fluid,
  loading,
  isError = false,
  error,
  staleSince = null,
  onReload,
  hasMore,
  isFetchingMore,
  onFetchMore,
  agentNames,
  agentAvatars,
  keys
}: {
  items: ReportListItem[]
  /** 同 cadence filter 下的总数（task 07-21，后端 meta.total）；未知先显 items.length。 */
  total: number
  selectedId: string | null
  onSelect: (id: string) => void
  /** 不传 = 不提供删除（导航速览只看一眼再切）。 */
  onDelete?: (id: string) => void
  /** 打开写这份报告的 Agent 的设置。 */
  onOpenSettings?: (agentId: string) => void
  filter: string
  onFilter: (f: string) => void
  fluid?: boolean
  loading: boolean
  /** 清单没读出来，手上也没有旧数据。 */
  isError?: boolean
  error?: unknown
  /** 刷新失败时，正显示的这份数据的取得时刻。 */
  staleSince?: number | null
  onReload: () => void
  hasMore: boolean
  isFetchingMore: boolean
  onFetchMore: () => void
  agentNames: Record<string, string>
  agentAvatars: Record<string, AgentAvatarConfig | null | undefined>
  /** 传了才响应单键快捷键。 */
  keys?: { enabled: boolean }
}): React.ReactElement {
  const { t } = useTranslation()
  const { agents } = useReportConfig()
  const runnable = agents.filter((agent) => agent.type === 'report' && agent.enabled)
  const onScroll = (e: React.UIEvent<HTMLDivElement>): void => {
    if (!hasMore || isFetchingMore) return
    const el = e.currentTarget
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - PREFETCH_THRESHOLD_PX) {
      onFetchMore()
    }
  }
  // 删除（含按 ⌫、⌘K）后行先收起再离开，下面的行不会突然跳上来；换筛选时整批替换，不做动画。
  const [shownFilter, setShownFilter] = useState(filter)
  const filterChanged = shownFilter !== filter
  if (filterChanged) setShownFilter(filter)
  const rows = useExitingRows(items, reportIdOf, !filterChanged && !loading)
  const { scheduled, customGroups } = useMemo(() => groupReports(rows), [rows])
  const listRef = useRef<HTMLDivElement>(null)
  const rowMenu = useCursorMenu<ReportListItem>()
  const nav = useListRowNav({
    listRef,
    ids: [...scheduled, ...customGroups.flatMap(([, group]) => group)]
      .filter((row) => !row.leaving)
      .map((row) => row.item.id),
    currentId: selectedId
  })
  // 没有方向键的地方（导航速览）每一行都要能用 Tab 走到。
  const rowProps = (id: string): ReturnType<typeof nav.rowProps> =>
    keys ? nav.rowProps(id) : { ...nav.rowProps(id), tabIndex: 0 }
  const renderRow = ({ key, item: it, leaving }: (typeof rows)[number]): React.ReactElement => {
    const row = (
      <ReportListRow
        rowProps={rowProps(it.id)}
        item={it}
        agentNames={agentNames}
        selected={it.id === selectedId}
        onClick={() => onSelect(it.id)}
        onMenu={onDelete && ((event) => rowMenu.openAt(event, it))}
        onDelete={onDelete && (() => onDelete(it.id))}
      />
    )
    return leaving ? (
      <LeavingRow key={`leaving-${key}`}>{row}</LeavingRow>
    ) : (
      <Fragment key={key}>{row}</Fragment>
    )
  }
  return (
    <div
      className="flex h-full shrink-0 flex-col"
      style={{
        width: fluid ? '100%' : 'var(--app-second-w, 336px)',
        borderRight: fluid ? 'none' : '1px solid var(--hairline)'
      }}
    >
      <div className="flex h-11 shrink-0 items-center gap-2 pl-5 pr-2">
        <h2 className="text-body font-semibold text-ink-fg">{t('agents.reports.history')}</h2>
        <span className="text-meta tabular-nums text-ink-fg-2">
          {isError ? '—' : total || items.length}
        </span>
        <span className="flex-1" />
        {onDelete && runnable.length > 0 && <GenerateNow agents={runnable} compact />}
      </div>
      <div
        role="tablist"
        aria-label={t('agents.reports.history')}
        className="flex shrink-0 items-center gap-0.5 border-b border-[var(--hairline)] px-3.5 pb-1.5"
      >
        {CADENCE_FILTERS.map(([key]) => (
          <Button
            key={key}
            type="button"
            variant="ghost"
            size="sm"
            role="tab"
            aria-selected={filter === key}
            onClick={() => onFilter(key)}
            className={cn(
              'px-1.5',
              filter === key ? 'bg-ink-fg/[0.08] text-ink-fg' : 'font-normal text-ink-fg-2'
            )}
          >
            {t(`agents.cadence.${key}`)}
          </Button>
        ))}
      </div>
      <div
        ref={listRef}
        onFocus={nav.onFocus}
        onKeyDown={nav.onKeyDown}
        className="scrollbar-thin flex-1 overflow-y-auto px-1 py-1"
        onScroll={onScroll}
      >
        {keys?.enabled && onDelete && <ReportListKeys nav={nav} onDelete={onDelete} />}
        {staleSince !== null && (
          <StaleDataNotice updatedAt={staleSince} onRetry={onReload} className="mx-2 mb-2" />
        )}
        {isError ? (
          <QueryErrorState
            title={t('agents.reports.listLoadFailed')}
            error={error}
            onRetry={onReload}
          />
        ) : loading && items.length === 0 ? (
          <div role="status" aria-label={t('agents.reports.loading')}>
            {Array.from({ length: 4 }, (_, i) => (
              // 和报告行同样的内边距和三行，加载完不跳。
              <div key={`report-skeleton-${i}`} className="px-4 py-2.5">
                <Skeleton rows={3} />
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <ReportsEmpty filter={filter} onFilter={onFilter} readOnly={onDelete === undefined} />
        ) : (
          <div className="flex flex-col">
            {scheduled.map((row) => renderRow(row))}
            {customGroups.map(([agentId, group]) => (
              <section key={agentId}>
                <div className="flex items-center gap-2 px-4 pb-1 pt-3 text-aux text-ink-fg-2">
                  <AgentAvatar agentId={agentId} config={agentAvatars[agentId]} size={20} />
                  <span
                    className="min-w-0 flex-1 truncate font-semibold"
                    title={agentNames[agentId] ? undefined : agentId}
                  >
                    {agentNames[agentId] || t('common.unknownAgent')}
                  </span>
                  <span className="tabular-nums">{group.filter((row) => !row.leaving).length}</span>
                </div>
                {group.map((row) => renderRow(row))}
              </section>
            ))}
            {isFetchingMore && (
              <div className="px-4 py-2.5 text-center text-aux text-ink-fg-2">
                {t('agents.reports.loadingMore')}
              </div>
            )}
          </div>
        )}
      </div>
      <span {...rowMenu.anchorProps} />
      {rowMenu.payload && onDelete && (
        <ReportRowMenu
          item={rowMenu.payload}
          title={reportNameOf(rowMenu.payload, agentNames, t)}
          triggerRef={rowMenu.anchorRef}
          onClose={rowMenu.close}
          onSelect={onSelect}
          onOpenSettings={settingsOf(rowMenu.payload, agents, onOpenSettings)}
          onDelete={() => {
            const id = rowMenu.payload!.id
            nav.keepFocus(id)
            onDelete(id)
          }}
        />
      )}
    </div>
  )
}

// ─── 详情态 ─────────────────────────────────────────────────────────────────
function GeneratingState({ title }: { title: string }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2 text-body font-semibold">
        <Loader2 size={16} aria-hidden className="animate-spin text-ink-fg-2" />
        <ShimmerText text={title} neutral />
      </div>
      <p className="text-aux text-ink-fg-2">{t('agents.reports.generatingHint')}</p>
      <div className="flex flex-col gap-3">
        {[40, 92, 76, 84].map((width) => (
          <div
            key={width}
            className="shimmer h-3.5 rounded-[var(--r-small)]"
            style={{ width: `${width}%` }}
          />
        ))}
      </div>
    </div>
  )
}

/** 正文还在读取：版式和正文一致，不说「正在生成」。 */
function LoadingState(): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div role="status" aria-label={t('agents.reports.loading')} className="flex flex-col gap-5">
      <Skeleton rows={1} width="1/2" />
      <Skeleton rows={3} />
      <Skeleton rows={4} />
    </div>
  )
}

/** 「再跑一次」按钮的文字，按会发生什么来写。 */
function runLabels(run: ReportRun, t: TFunction): { label: string; hint: string } {
  switch (run.kind) {
    case 'regenerate':
      return {
        label: t(run.busy ? 'agents.reports.regenerating' : 'agents.reports.regenerate'),
        hint: t('agents.reports.regenerateHint')
      }
    case 'latest':
      return {
        label: t(run.busy ? 'agents.reports.generating' : 'agents.reports.generateLatest'),
        hint: t('agents.reports.generateLatestHint')
      }
    case 'rerun':
      return {
        label: t(run.busy ? 'agentSettings.header.starting' : 'agents.reports.runAgain'),
        hint: t('agents.reports.runAgainHint')
      }
  }
}

function runMenuItem(run: ReportRun, t: TFunction): PopmenuItem {
  const labels = runLabels(run, t)
  return {
    kind: 'action',
    id: 'run',
    label: labels.label,
    description: labels.hint,
    icon: <RefreshCwIcon size={14} />,
    disabled: run.busy,
    onSelect: run.start
  }
}

/** 详情的「更多」和列表行的右键菜单共用的几项。 */
function reportMenuItems({
  item,
  t,
  onOpenWindow,
  onOpenSettings,
  onDelete
}: {
  item: ReportListItem
  t: TFunction
  onOpenWindow?: () => void
  onOpenSettings?: () => void
  onDelete?: () => void
}): PopmenuItem[] {
  const items: PopmenuItem[] = []
  if (onOpenWindow) {
    items.push({
      kind: 'action',
      id: 'open-window',
      label: t('detached.openInWindow'),
      icon: <ExternalLink size={14} aria-hidden />,
      onSelect: onOpenWindow
    })
  }
  if (onOpenSettings) {
    items.push({
      kind: 'action',
      id: 'settings',
      label: t(
        `agents.reports.${item.cadence === 'custom' ? 'openAgentSettings' : 'openSettings'}`
      ),
      icon: <SettingsIcon size={14} />,
      onSelect: onOpenSettings
    })
  }
  if (onDelete) {
    items.push({
      kind: 'action',
      id: 'delete',
      label: t('agents.reports.delete'),
      icon: <Trash2 size={14} aria-hidden />,
      shortcutId: 'reportsDelete',
      tone: 'danger',
      onSelect: onDelete
    })
  }
  return items
}

/** 写这份报告的 Agent 还在，才有设置可去。 */
function settingsOf(
  item: ReportListItem,
  agents: readonly ReportAgentConfig[],
  open: ((agentId: string) => void) | undefined
): (() => void) | undefined {
  if (!open || !agents.some((agent) => agent.id === item.agent_id)) return undefined
  return () => open(item.agent_id)
}

/** 出错说明：发生了什么、下一步做什么。`warn` = 没有全失败，下面还有内容。 */
function FailureNote({
  title,
  hint,
  tone = 'fail',
  className,
  children
}: {
  title: string
  hint?: string
  tone?: 'fail' | 'warn'
  className?: string
  children?: React.ReactNode
}): React.ReactElement {
  const Icon = tone === 'warn' ? TriangleAlert : CircleAlert
  return (
    <Surface className={cn('flex gap-2.5', className)}>
      <Icon
        size={15}
        aria-hidden
        className={cn('mt-[4.5px] shrink-0', tone === 'warn' ? 'text-warn' : 'text-fail')}
      />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-2">
        <div>
          <h3 className="text-body font-semibold leading-6 text-ink-fg">{title}</h3>
          {hint && <p className="text-aux text-ink-fg-1">{hint}</p>}
        </div>
        {children}
      </div>
    </Surface>
  )
}

function FailedState({
  error,
  run
}: {
  error: string | null
  run: ReportRun | null
}): React.ReactElement {
  const { t } = useTranslation()
  const labels = run && runLabels(run, t)
  return (
    <FailureNote title={t('agents.reports.failed')} hint={t('agents.reports.failedHint')}>
      {run && labels && (
        <HoverTip
          asChild
          text={labels.hint}
          shortcut={run.kind === 'regenerate' ? 'reportsRegenerate' : undefined}
          side="bottom"
          portal
        >
          <Button type="button" size="sm" onClick={run.start} disabled={run.busy}>
            {run.busy ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCwIcon />}
            {labels.label}
          </Button>
        </HoverTip>
      )}
      {error && <TechnicalDetails raw={error} />}
    </FailureNote>
  )
}

/** 报告出来了，但 AI 没写成，正文只有按规则分组的统计。说明原因和下一步。 */
function DegradedNote({
  error,
  canRetry
}: {
  error: string
  canRetry: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  // 周报、月报只记了「没写成」这个标记，没有报错原文可看。
  const raw = error === 'aggregate_fallback' ? null : error
  const reason = t(`agents.reports.degradedReason.${degradedReason(raw)}`)
  return (
    <FailureNote
      tone="warn"
      className="mb-5"
      title={t('agents.reports.degraded')}
      hint={canRetry ? t('agents.reports.degradedRetry', { reason }) : reason}
    >
      {raw && <TechnicalDetails raw={raw} />}
    </FailureNote>
  )
}

function degradedReason(raw: string | null): Exclude<AiErrorReason, 'notion'> {
  const reason = raw === null ? 'other' : aiErrorReason(raw)
  return reason === 'notion' ? 'other' : reason
}

// P2-9 — render-crash fallback for BlockRenderer (visual sibling of
// FailedState, but retry = re-render the boundary, not regenerate).
function RenderErrorState({ onRetry }: { onRetry: () => void }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <FailureNote title={t('agents.reports.renderError')}>
      <Button type="button" variant="secondary" size="sm" onClick={onRetry}>
        <RefreshCwIcon />
        {t('agents.reports.renderErrorRetry')}
      </Button>
    </FailureNote>
  )
}

function EmptyState({ item }: { item: ReportListItem }): React.ReactElement {
  const { t } = useTranslation()
  // 周报、月报汇总的是日报，「空」说的是没有日报，不是没有邮件。
  const key = item.cadence === 'daily' ? 'empty' : 'emptySummary'
  return (
    <div>
      <p className="text-body text-ink-fg">{t(`agents.reports.${key}`)}</p>
      <p className="text-aux text-ink-fg-2">{t(`agents.reports.${key}Hint`)}</p>
    </div>
  )
}

export interface TeamsReportNavTarget {
  conversationId: string
  title?: string
  focusMessageId?: number | null
}

interface TeamsReportBlockItem {
  kind: 'attention' | 'digest' | 'meeting' | 'conversation'
  conversation_id: string
  title: string
  trigger_message_id?: number | null
  message_id?: number | null
  sender_name?: string
  preview?: string
  summary?: string
  message_count?: number
  transcript_id?: number | null
  entry_count?: number
}

interface ExtractedTeamsSection {
  title: string
  intro?: string
  attentionTitle?: string
  attentionItems: TeamsReportBlockItem[]
  highlightItems: TeamsReportBlockItem[]
}

function parseTeamsItems(raw: unknown): TeamsReportBlockItem[] {
  if (!Array.isArray(raw)) return []
  const out: TeamsReportBlockItem[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const convId = typeof rec.conversation_id === 'string' ? rec.conversation_id.trim() : ''
    if (!convId) continue
    const kindRaw = typeof rec.kind === 'string' ? rec.kind : 'conversation'
    const kind: TeamsReportBlockItem['kind'] =
      kindRaw === 'attention' ||
      kindRaw === 'digest' ||
      kindRaw === 'meeting' ||
      kindRaw === 'conversation'
        ? kindRaw
        : 'conversation'
    out.push({
      kind,
      conversation_id: convId,
      title: typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : 'Teams',
      trigger_message_id:
        typeof rec.trigger_message_id === 'number' ? rec.trigger_message_id : null,
      message_id: typeof rec.message_id === 'number' ? rec.message_id : null,
      sender_name: typeof rec.sender_name === 'string' ? rec.sender_name : undefined,
      preview: typeof rec.preview === 'string' ? rec.preview : undefined,
      summary: typeof rec.summary === 'string' ? rec.summary : undefined,
      message_count: typeof rec.message_count === 'number' ? rec.message_count : undefined,
      transcript_id: typeof rec.transcript_id === 'number' ? rec.transcript_id : null,
      entry_count: typeof rec.entry_count === 'number' ? rec.entry_count : undefined
    })
  }
  return out
}

function splitTeamsSectionBlocks(blocks: ReportBlock[]): {
  before: ReportBlock[]
  teams: ExtractedTeamsSection | null
  after: ReportBlock[]
} {
  const secIdx = blocks.findIndex(
    (b) => b.type === 'section' && (b as Record<string, unknown>).id === 'teams'
  )
  if (secIdx < 0) {
    return { before: blocks, teams: null, after: [] }
  }
  const secRec = blocks[secIdx] as Record<string, unknown>
  let endIdx = secIdx + 1
  let attentionTitle: string | undefined
  let attentionItems: TeamsReportBlockItem[] = []
  let highlightItems: TeamsReportBlockItem[] = []

  while (endIdx < blocks.length) {
    const cur = blocks[endIdx] as Record<string, unknown>
    if (cur.type === 'callout') {
      const curItems = parseTeamsItems(cur.items)
      const isTeamsCallout =
        curItems.length > 0 || (typeof cur.title === 'string' && cur.title.startsWith('Teams'))
      if (!isTeamsCallout) break
      attentionTitle = typeof cur.title === 'string' ? cur.title : undefined
      attentionItems = curItems
      endIdx++
      continue
    }
    if (cur.type === 'key_points') {
      const curItems = parseTeamsItems(cur.teams_items)
      const isTeamsPoints =
        curItems.length > 0 || (typeof cur.title === 'string' && cur.title.startsWith('Teams'))
      if (!isTeamsPoints) break
      highlightItems = curItems
      endIdx++
      continue
    }
    break
  }

  if (attentionItems.length === 0 && highlightItems.length === 0) {
    const fallbackItems = parseTeamsItems(secRec.teams_items)
    if (fallbackItems.length === 0) {
      return { before: blocks, teams: null, after: [] }
    }
    attentionItems = fallbackItems.filter((it) => it.kind === 'attention')
    highlightItems = fallbackItems.filter((it) => it.kind !== 'attention')
  }

  return {
    before: blocks.slice(0, secIdx),
    teams: {
      title: typeof secRec.title === 'string' && secRec.title ? secRec.title : 'Teams 动态',
      intro: typeof secRec.intro === 'string' ? secRec.intro : undefined,
      attentionTitle,
      attentionItems,
      highlightItems
    },
    after: blocks.slice(endIdx)
  }
}

function TeamsReportSection({
  section,
  onOpenTeams
}: {
  section: ExtractedTeamsSection
  onOpenTeams: (target: TeamsReportNavTarget) => void
}): React.ReactElement {
  const { t } = useTranslation()

  const activate = (item: TeamsReportBlockItem): void => {
    onOpenTeams({
      conversationId: item.conversation_id,
      title: item.title,
      focusMessageId: item.trigger_message_id ?? item.message_id ?? null
    })
  }

  const kindLabel = (item: TeamsReportBlockItem): string => {
    if (item.kind === 'meeting') return t('agents.block.teams.meeting')
    if (item.kind === 'digest') return t('agents.block.teams.digest')
    return t('agents.block.teams.chat')
  }

  const openIcon = (
    <span aria-label={t('agents.block.teams.open')} className="mr-1.5 flex shrink-0 text-ink-fg-2">
      <ChevronRight size={14} aria-hidden />
    </span>
  )

  return (
    <section data-testid="teams-report-section" className="flex flex-col gap-2 pt-2">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h2 className={BLOCK_TITLE}>{section.title}</h2>
        {section.intro && <span className="text-aux text-ink-fg-2">· {section.intro}</span>}
      </div>

      {section.attentionItems.length > 0 && (
        <div>
          <StatusText tone="warn" className="font-semibold">
            {section.attentionTitle ??
              t('agents.block.teams.attention', { count: section.attentionItems.length })}
          </StatusText>
          <div className="flex flex-col">
            {section.attentionItems.map((item, idx) => (
              <button
                key={`${item.conversation_id}-${item.trigger_message_id ?? idx}`}
                type="button"
                data-testid="teams-report-item"
                onClick={() => activate(item)}
                className={cn(REPORT_ROW, 'cursor-default items-center')}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body text-ink-fg">
                    {item.title}
                    {item.sender_name && item.sender_name !== item.title
                      ? ` · ${item.sender_name}`
                      : ''}
                  </span>
                  {item.preview && (
                    <span className="block truncate text-aux text-ink-fg-2">{item.preview}</span>
                  )}
                </span>
                {openIcon}
              </button>
            ))}
          </div>
        </div>
      )}

      {section.highlightItems.length > 0 && (
        <div>
          <div className={BLOCK_TITLE}>{t('agents.block.teams.highlights')}</div>
          <div className="flex flex-col">
            {section.highlightItems.map((item, idx) => {
              const detailText =
                item.summary ??
                (item.kind === 'meeting' && item.transcript_id != null
                  ? t('agents.block.teams.transcriptEntries', { count: item.entry_count ?? 0 })
                  : item.message_count != null
                    ? t('agents.block.teams.messageCount', { count: item.message_count })
                    : '')
              return (
                <button
                  key={`${item.kind}-${item.conversation_id}-${idx}`}
                  type="button"
                  data-testid="teams-report-item"
                  onClick={() => activate(item)}
                  className={cn(REPORT_ROW, 'cursor-default items-center')}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body text-ink-fg">{item.title}</span>
                    <span className="block truncate text-aux text-ink-fg-2">
                      {[kindLabel(item), detailText].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  {openIcon}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </section>
  )
}

/** 详情本体。导出是给 P5 轻窗（DetachedShell 的报告分支）复用的 —— 那里没有清单列，
 *  `item` 直接喂 `report.get()` 返回的 ReportDetail（ReportListItem 的超集）。 */
export function ReportDetailView({
  item,
  ctx,
  run,
  onOpenTeams,
  onOpenSettings,
  onDelete
}: {
  item: ReportListItem
  ctx: RenderCtx
  /** null = 这份报告不能再跑，不出按钮。 */
  run: ReportRun | null
  onOpenTeams?: (target: TeamsReportNavTarget) => void
  /** 打开写这份报告的 Agent 的设置。独立窗口里没有团队页可去，不传。 */
  onOpenSettings?: (agentId: string) => void
  /** 不传 = 这里不提供删除。 */
  onDelete?: () => void
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const { agents } = useReportConfig()
  const agentNames = useReportAgentNames(agents)
  const mailApi = useMailApi()
  // task 08-27 P5 —— 本组件既是 /reports 的详情面，也是轻窗的整窗内容（DetachedShell）。
  const detached = useDetachedMode((s) => s.isDetached)
  const now = useNowTick()
  // 生成途中后台退出会留下一条一直「生成中」的记录，按失败处理，才有地方重新生成。
  const interrupted = item.status === 'generating' && !isReportGenerating(item, now)
  const status = interrupted ? 'failed' : item.status
  const { report, isLoading, isError, error, refetch } = useReport(item.id, {
    version: item.generated_at ?? item.status,
    enabled: status === 'ready'
  })
  const labels = run && runLabels(run, t)
  const regenerate = (evt: KeyboardEvent): boolean => {
    if (evt.repeat || contactKeysYield(evt.target)) return false
    // 焦点停在另一份报告上时，按 R 想重做的多半是那一份，不替用户猜。
    const held = document.activeElement?.getAttribute('data-list-row') ?? null
    if (held !== null && held !== item.id) return false
    if (run === null || run.kind !== 'regenerate' || run.busy) return false
    evt.preventDefault()
    run.start()
    return true
  }
  useKeymapShortcut('reportsRegenerate', regenerate, {
    enabled: run !== null && run.kind === 'regenerate' && !run.busy
  })
  const name = reportNameOf(item, agentNames, t)
  const doc = status === 'ready' ? (report?.doc ?? null) : null
  // 正文里的 header 块并进标题下面的元信息行，不在正文里重复一个大标题。
  const header = doc?.blocks.find((block): block is ReportHeaderBlock => block.type === 'header')
  const body = doc?.blocks.filter((block) => block !== header) ?? []
  const seconds = item.generated_at ?? item.created_at
  const generatedAt =
    doc?.generated_at || (status === 'empty' && seconds != null ? seconds * 1000 : null)
  const meta = [
    generatedAt && (
      <span title={reportFullTime(generatedAt, i18n.language)}>
        {t('agents.reports.generatedAt', { time: reportTimeText(generatedAt, t) })}
      </span>
    ),
    generatedAt && agentNames[item.agent_id],
    item.cadence === 'custom' && header?.title !== name && header?.title,
    header?.subtitle,
    header?.date_label,
    doc?.model
  ].filter(Boolean)

  // 「重新生成」常驻；「生成最新一期」「再运行一次」收进「更多」，进行中时露出来显示进度。
  const runnableHere = run !== null && (status === 'ready' || status === 'empty')
  const showRunButton = runnableHere && (run.kind === 'regenerate' || run.busy)
  // task 08-27 P5 —— 在新窗口打开这份报告（Electron 轻窗）。轻窗自身也渲染 ReportDetailView，
  // 所以在轻窗里不挂（开出来只会是一模一样的第二个窗），web 上则没有第二窗口的概念。
  const menu = [
    ...(runnableHere && !showRunButton ? [runMenuItem(run, t)] : []),
    ...reportMenuItems({
      item,
      t,
      onOpenWindow:
        doc && canOpenDetachedWindow() && !detached
          ? () => mailApi.report.openDetached(item.id)
          : undefined,
      onOpenSettings: settingsOf(item, agents, onOpenSettings),
      onDelete
    })
  ]

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex h-11 shrink-0 items-center gap-0.5 pl-5 pr-3">
        <span className="min-w-0 truncate text-body font-semibold text-ink-fg">{name}</span>
        <span className="ml-1.5 mr-2 shrink-0 text-aux text-ink-fg-2">
          {t(`agents.cadence.${item.cadence}`)}
        </span>
        <span className="flex-1" />
        {showRunButton && labels && (
          <HoverTip
            asChild
            text={labels.hint}
            shortcut={run.kind === 'regenerate' ? 'reportsRegenerate' : undefined}
            side="bottom"
            portal
          >
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={labels.label}
              onClick={run.start}
              disabled={run.busy}
            >
              {run.busy ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCwIcon />}
            </Button>
          </HoverTip>
        )}
        {/* 导出到资料库。两条显隐判据：
            ① 资料库整域的门是 `desktopMac`（registry.ts 的 library 条目）—— 远程 web
               打不到 loopback serve-api，写进去的文件也没有地方能打开，所以门关着时
               连按钮都不该在；判据复用 `resolveStaticNavGate` 而不是自己再写一遍平台
               检测（useNavGates 的注释明写「两处求值共用一个函数」）。
            ② 轻窗（DetachedShell）里不挂：那个壳**有意不挂 router**，成功回执的「打开」
               深链在里面无处可去 —— 而「没有去处的回执一律视为缺陷」（design §9.5）。 */}
        {doc && resolveStaticNavGate('desktopMac') && !detached && (
          <ReportExportButton doc={doc} fallbackTitle={item.headline} />
        )}
        <OverflowMenu items={menu} />
      </header>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[var(--page-w-text)] px-8 pb-12 pt-4">
          <h1 className="break-words text-subj font-semibold text-ink-fg">{name}</h1>
          {meta.length > 0 && (
            <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-aux tabular-nums text-ink-fg-2">
              {meta.map((part, index) => (
                <Fragment key={index}>
                  {index > 0 && <span aria-hidden>·</span>}
                  <span>{part}</span>
                </Fragment>
              ))}
            </div>
          )}
          <div className="mt-5">
            {doc && item.error && !(run?.kind === 'regenerate' && run.busy) && (
              <DegradedNote error={item.error} canRetry={run?.kind === 'regenerate'} />
            )}
            {status === 'generating' && <GeneratingState title={t('agents.reports.generating')} />}
            {status === 'failed' && <FailedState error={item.error} run={run} />}
            {status === 'empty' && <EmptyState item={item} />}
            {status === 'ready' &&
              (run?.busy && run.kind === 'regenerate' ? (
                <GeneratingState title={t('agents.reports.regenerating')} />
              ) : isLoading ? (
                <LoadingState />
              ) : report?.doc ? (
                // P2-9 — blocks are LLM-generated; a malformed block must not
                // blank the whole window. resetKeys clears a held error when the
                // user picks another report.
                <ErrorBoundary
                  label="report-blocks"
                  resetKeys={[item.id]}
                  fallback={({ reset }) => <RenderErrorState onRetry={reset} />}
                >
                  {/* 换一份报告就从默认折叠开始；分节展开状态按序号记，不能带到下一份。 */}
                  {(() => {
                    const split = splitTeamsSectionBlocks(body)
                    const handleTeams =
                      onOpenTeams ??
                      ((target: TeamsReportNavTarget) => {
                        useTeamsWorkspace.getState().selectConversation(target.conversationId, {
                          title: target.title,
                          focusMessageId: target.focusMessageId ?? null
                        })
                      })
                    if (!split.teams) {
                      return <BlockRenderer key={item.id} blocks={body} ctx={ctx} />
                    }
                    return (
                      <div className="flex flex-col gap-5">
                        {split.before.length > 0 && (
                          <BlockRenderer
                            key={`${item.id}-before`}
                            blocks={split.before}
                            ctx={ctx}
                          />
                        )}
                        <TeamsReportSection section={split.teams} onOpenTeams={handleTeams} />
                        {split.after.length > 0 && (
                          <BlockRenderer key={`${item.id}-after`} blocks={split.after} ctx={ctx} />
                        )}
                      </div>
                    )
                  })()}
                </ErrorBoundary>
              ) : (
                <QueryErrorState
                  title={t('agents.reports.contentLoadFailed')}
                  hint={isError ? undefined : t('agents.reports.contentMissing')}
                  error={isError ? error : undefined}
                  onRetry={refetch}
                />
              ))}
          </div>
        </div>
      </div>
    </div>
  )
}

// ─── 页面 ───────────────────────────────────────────────────────────────────
export function ReportsPage(): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [filter, setFilter] = useState<string>('all')
  const cadence = filter === 'all' ? undefined : (filter as ReportCadence)
  const list = useReportList(cadence)
  const { items, isLoading } = list
  const { agents } = useReportConfig()
  const agentNames = useReportAgentNames(agents)
  const agentAvatars = useMemo(
    () => Object.fromEntries(agents.map((agent) => [agent.id, agent.avatar])),
    [agents]
  )
  // 选中项来自 URL（`/reports/$reportId`）。派生有效选中：URL 点名的那份仍在列表里就
  // 用它，否则回落第一份 —— 深链到一份已删 / 分页还没翻到的报告时不弹空详情。
  // `strict: false` = 从 `/reports`（无参）与 `/reports/$reportId`（有参）两条路由读同
  // 一份 params，父组件不必知道当前匹配的是哪一条。
  const pickedId = useParams({
    strict: false,
    select: (p) => (p as { reportId?: string }).reportId
  })
  const [sourceEmail, setSourceEmail] = useState<ReportEmailItemForPanel | null>(null)
  const narrow = useNarrow()
  const listCollapsed = useDomainCollapsed('reports')
  const deleteReport = useDeferredDeleteReport()

  const picked = pickedId === undefined ? undefined : items.find((it) => it.id === pickedId)
  // 从 ⌘K、通知、提示里点名的那份不在当前筛选里：放开筛选把它显示出来。只在点名换了的时候判，
  // 之后用户自己再换筛选不动它。
  const [lastPicked, setLastPicked] = useState<string | undefined>(undefined)
  if (pickedId !== lastPicked) {
    setLastPicked(pickedId)
    if (pickedId !== undefined && picked === undefined) setFilter('all')
  }
  // 「全部」里也没有：多半是还没翻到那一页，按 id 单独读。正在撤销窗口里的不算。
  const pendingDelete = useDeferredHidden(REPORT_HIDE_SCOPE)
  const unlistedId =
    pickedId !== undefined &&
    picked === undefined &&
    filter === 'all' &&
    !isLoading &&
    !pendingDelete.has(pickedId)
      ? pickedId
      : null
  const unlisted = useReport(unlistedId)
  const selected =
    picked ??
    (unlistedId !== null && (unlisted.report !== null || unlisted.isLoading || unlisted.isError)
      ? unlisted.report
      : (items[0] ?? null))
  const selectedId = selected?.id ?? null

  const reportName = (item: ReportListItem): string => reportNameOf(item, agentNames, t)

  // 溯源面板和清单并排可见，换一份报告时上一份的邮件要收起来。
  const [sourceFor, setSourceFor] = useState(selectedId)
  if (sourceFor !== selectedId) {
    setSourceFor(selectedId)
    setSourceEmail(null)
  }

  useHistoryPage(
    'reports',
    {
      item: selectedId,
      title: selected === null ? null : reportName(selected),
      // 地址里没点名时显示的是列表第一份，来了新报告会自己换。
      auto: pickedId === undefined,
      pending: isLoading,
      view: filter
    },
    (_item, saved) => setFilter(saved)
  )

  const ctx: RenderCtx = useMemo(
    () => ({
      ...FIXED_RENDER,
      onOpenEmail: (block) => setSourceEmail(block as ReportEmailItemForPanel),
      onJump: (id) => scrollToEmail(id)
    }),
    []
  )

  const onSelect = (id: string): void => {
    navigateToReport(navigate, id)
  }

  // 换到看不见它的筛选后，地址栏不再点名这一份：否则再从 ⌘K 或提示里点它，地址没变，页面不会动。
  const onFilter = (next: string): void => {
    setFilter(next)
    if (pickedId !== undefined && next !== 'all' && picked?.cadence !== next) {
      navigateToNavEntry(navigate, navEntry('reports'))
    }
  }

  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const onDelete = (id: string): void => {
    const item = items.find((it) => it.id === id)
    if (!item) return
    // 地址栏点名的那份被删：移到相邻的一份，撤销时再回来。没点名时列表第一份自动顶上。
    const wasPicked = pickedId === id
    const { scheduled, customGroups } = groupReports(items.map((it) => ({ item: it })))
    const ids = [...scheduled, ...customGroups.flatMap(([, group]) => group)].map(
      (row) => row.item.id
    )
    const next = pickNeighbor(
      ids,
      ids.filter((it) => it !== id),
      id
    )
    deleteReport(id, reportName(item), {
      onUndo: () => {
        if (wasPicked && mounted.current) onSelect(id)
      }
    })
    if (!wasPicked) return
    if (next !== null) onSelect(next)
    else navigateToNavEntry(navigate, navEntry('reports'))
  }

  const run = useReportRun(selected, onSelect)
  useRegisterPaletteCommands(
    'report',
    [
      {
        id: 'reportRun',
        label: run ? runLabels(run, t).label : '',
        keywords: ['regenerate generate report run again', '重新生成 报告'],
        icon: RefreshCw,
        shortcut: run?.kind === 'regenerate' ? 'reportsRegenerate' : undefined,
        enabled: run !== null && !run.busy,
        run: () => run?.start()
      },
      {
        id: 'reportDelete',
        label: t('agents.reports.delete'),
        keywords: ['delete report', '删除报告'],
        icon: Trash2,
        shortcut: 'reportsDelete',
        enabled: items.some((it) => it.id === selectedId),
        run: () => {
          if (selectedId !== null) onDelete(selectedId)
        }
      }
    ],
    {
      title: t('palette.context.report', { title: selected === null ? '' : reportName(selected) }),
      enabled: selected !== null
    }
  )

  const onOpenSettings = (agentId: string): void => navigateToAgentSettings(navigate, agentId)

  const handleOpenTeams = (target: TeamsReportNavTarget): void => {
    useTeamsWorkspace.getState().selectConversation(target.conversationId, {
      title: target.title,
      focusMessageId: target.focusMessageId ?? null
    })
    void navigate({ to: '/teams' })
  }

  const detail = selected ? (
    <ReportDetailView
      item={selected}
      ctx={ctx}
      run={run}
      onOpenTeams={handleOpenTeams}
      onOpenSettings={onOpenSettings}
      onDelete={items.some((it) => it.id === selected.id) ? () => onDelete(selected.id) : undefined}
    />
  ) : unlisted.isError ? (
    <div className="flex flex-1 items-center justify-center">
      <QueryErrorState
        title={t('agents.reports.contentLoadFailed')}
        error={unlisted.error}
        onRetry={unlisted.refetch}
      />
    </div>
  ) : !list.isError && (isLoading || unlisted.isLoading) ? (
    <div className="flex-1 px-8 py-6">
      <LoadingState />
    </div>
  ) : (
    <div className="flex flex-1 items-center justify-center text-aux text-ink-fg-2">
      {list.isError
        ? // 清单列自己会说没加载出来；它收起时由这里说。
          listCollapsed && (
            <QueryErrorState
              title={t('agents.reports.listLoadFailed')}
              error={list.error}
              onRetry={list.refetch}
            />
          )
        : // 一份都没有时，清单列已经说明了下一步；它收起时由这里说。
          listCollapsed && <ReportsEmpty filter={filter} onFilter={setFilter} />}
    </div>
  )

  // 溯源面板 scope 到本 tab 的相对容器。
  const panel = <EmailSourcePanel email={sourceEmail} onClose={() => setSourceEmail(null)} />

  if (narrow) {
    return (
      <div style={{ position: 'relative', height: '100%', width: '100%' }}>
        {pickedId !== undefined && selected ? (
          <div className="flex h-full flex-col">
            <div className="flex shrink-0 border-b border-[var(--hairline)] px-2 py-1.5">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => navigateToNavEntry(navigate, navEntry('reports'))}
              >
                <ChevronLeft aria-hidden />
                {t('agents.reports.backToList')}
              </Button>
            </div>
            {detail}
          </div>
        ) : (
          <ReportList
            items={items}
            total={list.total}
            selectedId={selectedId}
            onSelect={onSelect}
            onDelete={onDelete}
            onOpenSettings={onOpenSettings}
            filter={filter}
            onFilter={onFilter}
            loading={isLoading}
            isError={list.isError}
            error={list.error}
            staleSince={list.staleSince}
            onReload={list.refetch}
            hasMore={list.hasMore}
            isFetchingMore={list.isFetchingMore}
            onFetchMore={list.fetchMore}
            agentNames={agentNames}
            agentAvatars={agentAvatars}
            keys={{ enabled: true }}
            fluid
          />
        )}
        {panel}
      </div>
    )
  }

  return (
    <div style={{ position: 'relative', display: 'flex', height: '100%', minHeight: 0 }}>
      {/* 二级栏外壳（09-01 侧栏批）：折叠态 visibility hidden 不卸载。 */}
      <div
        className="nav-second-col"
        data-nav-second
        data-collapsed={listCollapsed ? 'true' : 'false'}
      >
        <ReportList
          items={items}
          total={list.total}
          selectedId={selectedId}
          onSelect={onSelect}
          onDelete={onDelete}
          onOpenSettings={onOpenSettings}
          filter={filter}
          onFilter={onFilter}
          loading={isLoading}
          isError={list.isError}
          error={list.error}
          staleSince={list.staleSince}
          onReload={list.refetch}
          hasMore={list.hasMore}
          isFetchingMore={list.isFetchingMore}
          onFetchMore={list.fetchMore}
          agentNames={agentNames}
          agentAvatars={agentAvatars}
          keys={{ enabled: !listCollapsed }}
        />
      </div>
      <div className="relative flex min-w-0 flex-1">
        {detail}
        {panel}
      </div>
    </div>
  )
}
