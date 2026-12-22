// Sprint 20 — 报告页：master 列表（cadence 过滤 + 状态徽标）+ 详情（BlockRenderer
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
import { ChevronRight, MessageSquare, RefreshCw, Trash2 } from 'lucide-react'

import type {
  AgentAvatarConfig,
  ReportBlock,
  ReportCadence,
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
import { useMainBreadcrumb } from '@shared/state/main-breadcrumb'
import { useDomainCollapsed } from '@shared/state/nav-shell'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { useNowTick } from '@shared/hooks/useNowTick'
import { useExitingRows } from '@shared/hooks/useExitingRows'
import { pickNeighbor } from '@shared/hooks/useListContinuity'
import { useDeferredHidden } from '@shared/lib/deferredCommit'
import { useRegisterPaletteCommands } from '@shared/components/command/paletteCommands'
import { contactKeysYield } from '@shared/components/contacts/useContactKeyboardNav'
import { SegmentedControl } from '@shared/components/ui/segmented'
import { ShimmerText } from '@shared/components/ShimmerText'
import { ErrorBoundary } from '@shared/components/ErrorBoundary'
import { Skeleton, SkeletonCard } from '@shared/components/feedback/LoadingSkeleton'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { StaleDataNotice } from '@shared/components/feedback/StaleDataNotice'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { LeavingRow } from '@shared/components/ui/LeavingRow'
import { BlockRenderer } from './BlockRenderer'
import { EmailSourcePanel } from './EmailSourcePanel'
import { ReportExportButton } from './ReportExportButton'
import { ReportsEmpty } from './ReportsEmpty'
import { CadencePill, ReportIcon, StatusBadge } from './primitives'
import { AgentAvatar } from './AgentAvatar'
import { TechnicalDetails } from './TechnicalDetails'
import {
  FIXED_RENDER,
  fmtClock,
  scrollToEmail,
  type RenderCtx,
  type ReportEmailItemForPanel
} from './lib'
import { useNarrow, useReport, useReportConfig, useReportList } from './hooks'
import { REPORT_HIDE_SCOPE } from './hideScope'
import { isReportGenerating } from './reportRuns'
import { useListRowNav, type ListRowNav } from './useListRowNav'
import { useDeferredDeleteReport } from './useDeferredDeleteReport'
import { reportNameOf } from './reportName'
import { useReportRun, type ReportRun } from './useReportRun'

// 内联按钮缺 :active 伪类 → 用 pointer 事件落地 press scale（DESIGN §9.3 / make-interfaces #12）。
// scale 0.97 ≥ 0.95 红线；调用方须在 style 里把 transform 列进 transition（含 transform，禁 transition:all）。
const PRESS_SCALE = 'scale(0.97)'
function pressHandlers(): {
  onMouseDown: (e: React.MouseEvent<HTMLElement>) => void
  onMouseUp: (e: React.MouseEvent<HTMLElement>) => void
} {
  return {
    onMouseDown: (e) => {
      e.currentTarget.style.transform = PRESS_SCALE
    },
    onMouseUp: (e) => {
      e.currentTarget.style.transform = 'none'
    }
  }
}

// Indexed by Date.getDay() (0 = Sunday … 6 = Saturday) → i18n key.
const WEEKDAY_KEYS = [
  'agents.reports.weekday.sun',
  'agents.reports.weekday.mon',
  'agents.reports.weekday.tue',
  'agents.reports.weekday.wed',
  'agents.reports.weekday.thu',
  'agents.reports.weekday.fri',
  'agents.reports.weekday.sat'
]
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

// ─── master 列表行 ───────────────────────────────────────────────────────────
function ReportListRow({
  rowProps,
  item,
  selected,
  onClick,
  onDelete,
  agentTitle,
  agentAvatar
}: {
  rowProps: ReturnType<ListRowNav<string>['rowProps']>
  item: ReportListItem
  selected: boolean
  onClick: () => void
  /** 不传 = 这一处不提供删除（导航速览），行上不出垃圾桶。 */
  onDelete?: () => void
  agentTitle?: string
  agentAvatar?: AgentAvatarConfig | null
}): React.ReactElement {
  const { t } = useTranslation()
  const weekday = (() => {
    const d = new Date(item.report_date)
    return Number.isNaN(d.getTime()) ? '' : t(WEEKDAY_KEYS[d.getDay()])
  })()
  return (
    <div className="relative group">
      <button
        type="button"
        {...rowProps}
        onClick={onClick}
        style={{
          position: 'relative',
          display: 'block',
          width: '100%',
          textAlign: 'left',
          padding: '11px 36px 11px 16px',
          borderRadius: 9,
          cursor: 'pointer',
          fontFamily: 'inherit',
          background: selected ? 'rgb(var(--ink-fg) / 0.07)' : 'transparent',
          border: `1px solid ${selected ? 'var(--hairline-strong)' : 'transparent'}`,
          transition: 'background 120ms'
        }}
        onMouseEnter={(e) => {
          if (!selected) e.currentTarget.style.background = 'rgb(var(--ink-fg) / 0.03)'
        }}
        onMouseLeave={(e) => {
          if (!selected) e.currentTarget.style.background = 'transparent'
        }}
      >
        {selected && (
          <span
            style={{
              position: 'absolute',
              left: 0,
              top: 8,
              bottom: 8,
              width: 3,
              borderRadius: 2,
              background: 'rgb(var(--c-accent))'
            }}
          />
        )}
        <div className="flex items-center" style={{ gap: 8, marginBottom: 6 }}>
          {item.cadence === 'custom' && (
            <AgentAvatar agentId={item.agent_id} config={agentAvatar} size={24} />
          )}
          <span
            style={{
              fontSize: 13,
              fontWeight: 600,
              color: 'rgb(var(--ink-fg))',
              fontVariantNumeric: 'tabular-nums'
            }}
          >
            {item.cadence === 'custom'
              ? agentTitle || t('common.unknownAgent')
              : item.report_date.slice(5).replace('-', '/')}
          </span>
          {item.cadence !== 'custom' && (
            <span style={{ fontSize: 11.5, color: 'rgb(var(--ink-fg-3))' }}>{weekday}</span>
          )}
          {item.cadence !== 'custom' && <CadencePill cadence={item.cadence} />}
          <span style={{ flex: 1 }} />
          <StatusBadge status={item.status} />
        </div>
        <p
          style={{
            fontSize: 13,
            color: 'rgb(var(--ink-fg-1))',
            lineHeight: 1.45,
            textWrap: 'pretty',
            display: '-webkit-box',
            WebkitLineClamp: 2,
            WebkitBoxOrient: 'vertical',
            overflow: 'hidden'
          }}
        >
          {item.headline}
        </p>
        {item.cadence === 'custom' && (
          <div
            style={{
              marginTop: 7,
              fontFamily: 'ui-monospace, monospace',
              fontSize: 11,
              color: 'rgb(var(--ink-fg-3))'
            }}
          >
            {fmtClock(item.generated_at ?? item.created_at ?? undefined)}
          </div>
        )}
        {item.cadence !== 'custom' && item.status === 'ready' && item.counts && (
          <div
            className="flex items-center"
            style={{
              gap: 8,
              marginTop: 7,
              fontFamily: 'ui-monospace, monospace',
              fontSize: 11,
              color: 'rgb(var(--ink-fg-3))'
            }}
          >
            <span>{t('agents.reports.count.total', { count: item.counts.total ?? 0 })}</span>
            {(item.counts.urgent ?? 0) > 0 && (
              <>
                <span>·</span>
                <span style={{ color: 'rgb(var(--c-crit))' }}>
                  {t('agents.reports.count.urgent', { count: item.counts.urgent })}
                </span>
              </>
            )}
            {(item.counts.replied ?? 0) > 0 && (
              <>
                <span>·</span>
                <span style={{ color: 'rgb(var(--c-ok))' }}>
                  {t('agents.reports.count.replied', { count: item.counts.replied })}
                </span>
              </>
            )}
          </div>
        )}
      </button>
      {onDelete && (
        <HoverTip
          text={t('agents.reports.delete')}
          shortcut="reportsDelete"
          side="left"
          portal
          className="absolute top-2 right-2"
        >
          <button
            type="button"
            tabIndex={rowProps.tabIndex}
            aria-label={t('agents.reports.delete')}
            onClick={onDelete}
            className={cn(
              'p-1.5 rounded',
              'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
              'transition-opacity duration-fast',
              'text-ink-fg-3 hover:text-fail hover:bg-fail/10'
            )}
          >
            <Trash2 size={13} strokeWidth={2} />
          </button>
        </HoverTip>
      )}
    </div>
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
  const renderRow = (
    { key, item: it, leaving }: (typeof rows)[number],
    agentId?: string
  ): React.ReactElement => {
    const row = (
      <ReportListRow
        rowProps={rowProps(it.id)}
        item={it}
        agentTitle={agentId === undefined ? undefined : agentNames[agentId]}
        agentAvatar={agentId === undefined ? undefined : agentAvatars[agentId]}
        selected={it.id === selectedId}
        onClick={() => onSelect(it.id)}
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
      style={{
        width: fluid ? '100%' : 'var(--app-second-w, 336px)',
        flexShrink: 0,
        borderRight: fluid ? 'none' : '1px solid var(--hairline)',
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        background: 'transparent'
      }}
    >
      <div
        style={{
          padding: '14px 14px 10px',
          borderBottom: '1px solid rgb(var(--ink-border-soft))',
          flexShrink: 0
        }}
      >
        <div className="flex items-center" style={{ gap: 8, marginBottom: 11 }}>
          <h2 style={{ fontSize: 14, fontWeight: 600, color: 'rgb(var(--ink-fg))' }}>
            {t('agents.reports.history')}
          </h2>
          <span
            style={{
              fontFamily: 'ui-monospace, monospace',
              fontSize: 11,
              color: 'rgb(var(--ink-fg-3))'
            }}
          >
            {isError ? '—' : total || items.length}
          </span>
        </div>
        {/* v0.7.2 — 统一 SegmentedControl（视觉与原 .seg + .on 一致 + 滑动指示器）。 */}
        <SegmentedControl
          value={filter}
          onChange={onFilter}
          ariaLabel={t('agents.reports.history')}
          fluid
          className="w-full"
          options={CADENCE_FILTERS.map(([k]) => ({ value: k, label: t(`agents.cadence.${k}`) }))}
        />
      </div>
      <div
        ref={listRef}
        onFocus={nav.onFocus}
        onKeyDown={nav.onKeyDown}
        className="scrollbar-thin"
        style={{ flex: 1, overflowY: 'auto', padding: '8px 8px' }}
        onScroll={onScroll}
      >
        {keys?.enabled && onDelete && (
          <ReportListKeys nav={nav} onDelete={onDelete} />
        )}
        {staleSince !== null && (
          <StaleDataNotice updatedAt={staleSince} onRetry={onReload} className="mb-2" />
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
              // 和报告行同样的内边距和两行（标题 + 摘要），加载完不跳。
              <div key={`report-skeleton-${i}`} style={{ padding: '11px 16px' }}>
                <Skeleton rows={2} />
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <ReportsEmpty filter={filter} onFilter={onFilter} readOnly={onDelete === undefined} />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            {scheduled.map((row) => renderRow(row))}
            {customGroups.map(([agentId, group]) => (
              <section key={agentId} style={{ marginTop: scheduled.length > 0 ? 12 : 2 }}>
                <div
                  className="flex items-center"
                  style={{
                    gap: 8,
                    padding: '5px 10px 6px',
                    fontSize: 12,
                    color: 'rgb(var(--ink-fg-2))'
                  }}
                >
                  <AgentAvatar agentId={agentId} config={agentAvatars[agentId]} size={20} />
                  <span style={{ fontWeight: 600 }} title={agentNames[agentId] ? undefined : agentId}>
                    {agentNames[agentId] || t('common.unknownAgent')}
                  </span>
                  <span style={{ flex: 1 }} />
                  <span style={{ fontFamily: 'ui-monospace, monospace' }}>
                    {group.filter((row) => !row.leaving).length}
                  </span>
                </div>
                {group.map((row) => renderRow(row, agentId))}
              </section>
            ))}
            {isFetchingMore && (
              <div
                style={{
                  padding: '10px 14px',
                  fontSize: 12,
                  color: 'rgb(var(--ink-fg-3))',
                  textAlign: 'center'
                }}
              >
                {t('agents.reports.loadingMore')}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

// ─── 详情态 ─────────────────────────────────────────────────────────────────
function GeneratingState({ title }: { title: string }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div
      style={{ maxWidth: 720, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}
    >
      <div className="flex items-center" style={{ gap: 10 }}>
        <span className="spin" style={{ color: 'rgb(var(--c-info))', display: 'flex' }}>
          <ReportIcon name="loader" size={18} />
        </span>
        <span style={{ fontSize: 15, fontWeight: 600 }}>
          <ShimmerText text={title} neutral />
        </span>
      </div>
      <p style={{ fontSize: 13, color: 'rgb(var(--ink-fg-2))' }}>
        {t('agents.reports.generatingHint')}
      </p>
      {[80, 100, 60].map((w, i) => (
        <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="shimmer" style={{ height: 14, width: `${w * 0.4}%`, borderRadius: 5 }} />
          <div className="shimmer" style={{ height: 64, width: '100%', borderRadius: 10 }} />
        </div>
      ))}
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
      <SkeletonCard />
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
    <div
      style={{
        maxWidth: 520,
        margin: '60px auto 0',
        textAlign: 'center',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 14
      }}
    >
      <span
        style={{
          width: 52,
          height: 52,
          borderRadius: 13,
          display: 'grid',
          placeItems: 'center',
          background: 'rgb(var(--c-fail) / 0.12)',
          color: 'rgb(var(--c-fail))'
        }}
      >
        <ReportIcon name="alert" size={24} />
      </span>
      <div>
        <h3 style={{ fontSize: 16, fontWeight: 600, color: 'rgb(var(--ink-fg))' }}>
          {t('agents.reports.failed')}
        </h3>
        <p style={{ fontSize: 13, color: 'rgb(var(--ink-fg-2))', marginTop: 6 }}>
          {t('agents.reports.failedHint')}
        </p>
      </div>
      {run && labels && (
        <HoverTip
          text={labels.hint}
          shortcut={run.kind === 'regenerate' ? 'reportsRegenerate' : undefined}
          side="bottom"
          portal
        >
          <button
            type="button"
            onClick={run.start}
            disabled={run.busy}
            className="flex items-center"
            style={{
              gap: 7,
              padding: '8px 16px',
              borderRadius: 8,
              fontFamily: 'inherit',
              fontSize: 13.5,
              fontWeight: 500,
              cursor: run.busy ? 'wait' : 'pointer',
              color: 'rgb(var(--c-accent))',
              background: 'rgb(var(--c-accent) / 0.10)',
              border: '1px solid rgb(var(--c-accent) / 0.30)',
              transition: 'transform 120ms cubic-bezier(0.4,0,0.2,1)'
            }}
            {...pressHandlers()}
            onMouseLeave={(e) => {
              e.currentTarget.style.transform = 'none'
            }}
          >
            <span className={run.busy ? 'spin' : undefined} style={{ display: 'flex' }}>
              <ReportIcon name="refresh" size={14} />
            </span>
            {labels.label}
          </button>
        </HoverTip>
      )}
      {error && <TechnicalDetails raw={error} />}
    </div>
  )
}

// P2-9 — render-crash fallback for BlockRenderer (visual sibling of
// FailedState, but retry = re-render the boundary, not regenerate).
function RenderErrorState({ onRetry }: { onRetry: () => void }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div
      style={{
        maxWidth: 520,
        margin: '60px auto 0',
        textAlign: 'center',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 14
      }}
    >
      <span
        style={{
          width: 52,
          height: 52,
          borderRadius: 13,
          display: 'grid',
          placeItems: 'center',
          background: 'rgb(var(--c-fail) / 0.12)',
          color: 'rgb(var(--c-fail))'
        }}
      >
        <ReportIcon name="alert" size={24} />
      </span>
      <h3 style={{ fontSize: 16, fontWeight: 600, color: 'rgb(var(--ink-fg))' }}>
        {t('agents.reports.renderError')}
      </h3>
      <button
        type="button"
        onClick={onRetry}
        className="flex items-center"
        style={{
          gap: 7,
          padding: '8px 16px',
          borderRadius: 8,
          fontFamily: 'inherit',
          fontSize: 13.5,
          fontWeight: 500,
          cursor: 'pointer',
          color: 'rgb(var(--c-accent))',
          background: 'rgb(var(--c-accent) / 0.10)',
          border: '1px solid rgb(var(--c-accent) / 0.30)'
        }}
      >
        <ReportIcon name="refresh" size={14} />
        {t('agents.reports.renderErrorRetry')}
      </button>
    </div>
  )
}

function EmptyState({ item }: { item: ReportListItem }): React.ReactElement {
  const { t } = useTranslation()
  // 周报、月报汇总的是日报，「空」说的是没有日报，不是没有邮件。
  const key = item.cadence === 'daily' ? 'empty' : 'emptySummary'
  return (
    <div
      style={{
        maxWidth: 460,
        margin: '70px auto 0',
        textAlign: 'center',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 14
      }}
    >
      <span
        style={{
          width: 52,
          height: 52,
          borderRadius: 13,
          display: 'grid',
          placeItems: 'center',
          background: 'rgb(var(--ink-3))',
          color: 'rgb(var(--ink-fg-3))'
        }}
      >
        <ReportIcon name="checkcircle" size={24} />
      </span>
      <div>
        <h3 style={{ fontSize: 16, fontWeight: 600, color: 'rgb(var(--ink-fg))' }}>
          {t(`agents.reports.${key}`)}
        </h3>
        <p style={{ fontSize: 13, color: 'rgb(var(--ink-fg-2))', marginTop: 6, lineHeight: 1.55 }}>
          {t(`agents.reports.${key}Hint`)}
        </p>
      </div>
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
  dense,
  onOpenTeams
}: {
  section: ExtractedTeamsSection
  dense: boolean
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

  return (
    <section
      data-testid="teams-report-section"
      style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
    >
      <div className="flex items-center" style={{ gap: 9 }}>
        <span style={{ color: 'rgb(var(--c-info))', display: 'flex' }}>
          <MessageSquare size={15} />
        </span>
        <h2 style={{ fontSize: 14, fontWeight: 600, color: 'rgb(var(--ink-fg))' }}>
          {section.title}
        </h2>
        {section.intro && (
          <span style={{ fontSize: 12.5, color: 'rgb(var(--ink-fg-2))' }}>· {section.intro}</span>
        )}
      </div>

      {section.attentionItems.length > 0 && (
        <div
          style={{
            padding: dense ? '10px 12px' : '12px 14px',
            borderRadius: 10,
            background: 'rgb(var(--c-warn) / 0.08)',
            border: '1px solid rgb(var(--c-warn) / 0.28)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6
          }}
        >
          <div style={{ fontSize: 13, fontWeight: 600, color: 'rgb(var(--c-warn))' }}>
            {section.attentionTitle ??
              t('agents.block.teams.attention', { count: section.attentionItems.length })}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {section.attentionItems.map((item, idx) => (
              <button
                key={`${item.conversation_id}-${item.trigger_message_id ?? idx}`}
                type="button"
                data-testid="teams-report-item"
                onClick={() => activate(item)}
                className="flex items-center justify-between text-left transition-colors duration-fast hover:bg-ink-fg/5"
                style={{
                  gap: 10,
                  padding: '6px 8px',
                  borderRadius: 7,
                  border: 0,
                  background: 'transparent',
                  cursor: 'pointer',
                  fontFamily: 'inherit',
                  width: '100%'
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div
                    style={{
                      fontSize: 13,
                      fontWeight: 500,
                      color: 'rgb(var(--ink-fg))',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap'
                    }}
                  >
                    {item.title}
                    {item.sender_name ? ` · ${item.sender_name}` : ''}
                  </div>
                  {item.preview && (
                    <div
                      style={{
                        fontSize: 12.5,
                        color: 'rgb(var(--ink-fg-2))',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        marginTop: 1
                      }}
                    >
                      {item.preview}
                    </div>
                  )}
                </div>
                <span
                  aria-label={t('agents.block.teams.open')}
                  style={{ color: 'rgb(var(--ink-fg-3))', flexShrink: 0, display: 'flex' }}
                >
                  <ChevronRight size={14} />
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {section.highlightItems.length > 0 && (
        <div
          style={{
            padding: dense ? '12px 14px' : '14px 16px',
            borderRadius: 10,
            background: 'rgb(var(--ink-1))',
            border: '1px solid rgb(var(--ink-border-soft))',
            display: 'flex',
            flexDirection: 'column',
            gap: 6
          }}
        >
          <div style={{ fontSize: 13, fontWeight: 600, color: 'rgb(var(--ink-fg))' }}>
            {t('agents.block.teams.highlights')}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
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
                  className="flex items-center justify-between text-left transition-colors duration-fast hover:bg-ink-fg/5"
                  style={{
                    gap: 10,
                    padding: '6px 8px',
                    borderRadius: 7,
                    border: 0,
                    background: 'transparent',
                    cursor: 'pointer',
                    fontFamily: 'inherit',
                    width: '100%'
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="flex items-center" style={{ gap: 6 }}>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 500,
                          color: 'rgb(var(--c-accent))',
                          background: 'rgb(var(--c-accent) / 0.10)',
                          padding: '1px 6px',
                          borderRadius: 4,
                          flexShrink: 0
                        }}
                      >
                        {kindLabel(item)}
                      </span>
                      <span
                        style={{
                          fontSize: 13,
                          fontWeight: 500,
                          color: 'rgb(var(--ink-fg))',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap'
                        }}
                      >
                        {item.title}
                      </span>
                    </div>
                    {detailText && (
                      <div
                        style={{
                          fontSize: 12.5,
                          color: 'rgb(var(--ink-fg-2))',
                          marginTop: 2,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap'
                        }}
                      >
                        {detailText}
                      </div>
                    )}
                  </div>
                  <span
                    aria-label={t('agents.block.teams.open')}
                    style={{ color: 'rgb(var(--ink-fg-3))', flexShrink: 0, display: 'flex' }}
                  >
                    <ChevronRight size={14} />
                  </span>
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
  onOpenTeams
}: {
  item: ReportListItem
  ctx: RenderCtx
  /** null = 这份报告不能再跑，不出按钮。 */
  run: ReportRun | null
  onOpenTeams?: (target: TeamsReportNavTarget) => void
}): React.ReactElement {
  const { t } = useTranslation()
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
  // console（定稿）→ 详情全宽，与 Agents/Chats tab 一致（消除右侧留白）；
  // document（长文阅读模式，当前未启用）→ 720 居中。空态/失败态各自内部已居中限宽。
  const docLayout = ctx.layout === 'document'

  return (
    <div className="scrollbar-thin" style={{ flex: 1, overflowY: 'auto', height: '100%' }}>
      {report?.doc && status === 'ready' && (
        <div
          className="flex items-center"
          style={{
            gap: 10,
            padding: '10px 24px',
            borderBottom: '1px solid var(--hairline)',
            fontFamily: 'ui-monospace, monospace',
            fontSize: 11,
            color: 'rgb(var(--ink-fg-3))',
            position: 'sticky',
            top: 0,
            zIndex: 5,
            background: 'rgb(var(--ink-1))'
          }}
        >
          <CadencePill cadence={report.doc.cadence} />
          {report.doc.model && <span>{report.doc.model}</span>}
          <span>·</span>
          <span>
            {t('agents.reports.generatedAt')} {fmtClock(report.doc.generated_at)}
          </span>
          <span style={{ flex: 1 }} />
          {/* 导出到资料库。两条显隐判据：
              ① 资料库整域的门是 `desktopMac`（registry.ts 的 library 条目）—— 远程 web
                 打不到 loopback serve-api，写进去的文件也没有地方能打开，所以门关着时
                 连按钮都不该在；判据复用 `resolveStaticNavGate` 而不是自己再写一遍平台
                 检测（useNavGates 的注释明写「两处求值共用一个函数」）。
              ② 轻窗（DetachedShell）里不挂：那个壳**有意不挂 router**，成功回执的「打开」
                 深链在里面无处可去 —— 而「没有去处的回执一律视为缺陷」（design §9.5）。 */}
          {resolveStaticNavGate('desktopMac') && !detached && (
            <ReportExportButton doc={report.doc} fallbackTitle={item.headline} />
          )}
          {/* task 08-27 P5 —— 在新窗口打开这份报告（Electron 轻窗）。与「重新生成」同一条
              概要栏、同一套按钮形态；轻窗自身也渲染 ReportDetailView，所以在轻窗里不再挂
              入口（开出来只会是一模一样的第二个窗），web 上则没有第二窗口的概念。 */}
          {canOpenDetachedWindow() && !detached && (
            <button
              type="button"
              onClick={() => mailApi.report.openDetached(item.id)}
              className="flex items-center"
              style={{
                gap: 5,
                fontFamily: 'inherit',
                fontSize: 12,
                color: 'rgb(var(--ink-fg-2))',
                background: 'transparent',
                border: 0,
                cursor: 'pointer',
                transition:
                  'color 120ms cubic-bezier(0.4,0,0.2,1), transform 120ms cubic-bezier(0.4,0,0.2,1)'
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.color = 'rgb(var(--c-accent))'
              }}
              {...pressHandlers()}
              onMouseLeave={(e) => {
                e.currentTarget.style.color = 'rgb(var(--ink-fg-2))'
                e.currentTarget.style.transform = 'none'
              }}
            >
              <ReportIcon name="external" size={12} />
              {t('detached.openInWindow')}
            </button>
          )}
          {run && labels && (
            <HoverTip
              text={labels.hint}
              shortcut={run.kind === 'regenerate' ? 'reportsRegenerate' : undefined}
              side="bottom"
              portal
            >
              <button
                type="button"
                onClick={run.start}
                disabled={run.busy}
                className="flex items-center"
                style={{
                  gap: 5,
                  fontFamily: 'inherit',
                  fontSize: 12,
                  color: 'rgb(var(--ink-fg-2))',
                  background: 'transparent',
                  border: 0,
                  cursor: run.busy ? 'wait' : 'pointer',
                  transition:
                    'color 120ms cubic-bezier(0.4,0,0.2,1), transform 120ms cubic-bezier(0.4,0,0.2,1)'
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.color = 'rgb(var(--c-accent))'
                }}
                onMouseDown={(e) => {
                  e.currentTarget.style.transform = PRESS_SCALE
                }}
                onMouseUp={(e) => {
                  e.currentTarget.style.transform = 'none'
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.color = 'rgb(var(--ink-fg-2))'
                  e.currentTarget.style.transform = 'none'
                }}
              >
                <span className={run.busy ? 'spin' : undefined} style={{ display: 'flex' }}>
                  <ReportIcon name="refresh" size={12} />
                </span>
                {labels.label}
              </button>
            </HoverTip>
          )}
        </div>
      )}
      <div style={{ padding: ctx.dense ? '20px 24px 60px' : '28px 24px 60px' }}>
        <div style={docLayout ? { maxWidth: 720, margin: '0 auto' } : undefined}>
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
                  const split = splitTeamsSectionBlocks(report.doc.blocks)
                  const handleTeams =
                    onOpenTeams ??
                    ((target: TeamsReportNavTarget) => {
                      useTeamsWorkspace.getState().selectConversation(target.conversationId, {
                        title: target.title,
                        focusMessageId: target.focusMessageId ?? null
                      })
                    })
                  if (!split.teams) {
                    return <BlockRenderer key={item.id} blocks={report.doc.blocks} ctx={ctx} />
                  }
                  const gap = ctx.dense ? 12 : 16
                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap }}>
                      {split.before.length > 0 && (
                        <BlockRenderer key={`${item.id}-before`} blocks={split.before} ctx={ctx} />
                      )}
                      <TeamsReportSection
                        section={split.teams}
                        dense={ctx.dense}
                        onOpenTeams={handleTeams}
                      />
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
  const agentNames = useMemo(
    () => ({
      // manual chat 写的报告归属于哨兵作者（它不是 report_agent 行，故不在 agents 里）。没有这一
      // 条时分组标题会显示裸 id 'custom_ai'。真 agent 排在后面 → 同名 id 以真配置为准。
      [MANUAL_CHAT_REPORT_AGENT_ID]: t('agents.reports.assistantAuthor'),
      ...Object.fromEntries(agents.map((agent) => [agent.id, agent.title || agent.id]))
    }),
    [agents, t]
  )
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

  // 主标签第二段（design §三「报告类型，进具体一份时换成标题」）：报告行没有 title 字段，
  // 「这一份的标题」= 列表行的抬头同款（自定义报告写 agent 名，排程报告写「日报 08/27」）。
  // 一份都没有时退回类型级 —— 也就是当前的 cadence 筛选档。
  useMainBreadcrumb(
    'reports',
    selected === null ? t(`agents.cadence.${filter}`) : reportName(selected)
  )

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
    // 同一个 Agent 的报告名字都一样，自定义报告用它自己的标题。
    const title = (item.cadence === 'custom' && item.headline.trim()) || reportName(item)
    deleteReport(id, title, {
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

  const handleOpenTeams = (target: TeamsReportNavTarget): void => {
    useTeamsWorkspace.getState().selectConversation(target.conversationId, {
      title: target.title,
      focusMessageId: target.focusMessageId ?? null
    })
    void navigate({ to: '/teams' })
  }

  const detail = selected ? (
    <ReportDetailView item={selected} ctx={ctx} run={run} onOpenTeams={handleOpenTeams} />
  ) : unlisted.isError ? (
    <div className="flex flex-1 items-center justify-center">
      <QueryErrorState
        title={t('agents.reports.contentLoadFailed')}
        error={unlisted.error}
        onRetry={unlisted.refetch}
      />
    </div>
  ) : !list.isError && (isLoading || unlisted.isLoading) ? (
    <div style={{ flex: 1, padding: '28px 24px' }}>
      <LoadingState />
    </div>
  ) : (
    <div
      className="flex items-center"
      style={{ flex: 1, justifyContent: 'center', color: 'rgb(var(--ink-fg-3))', fontSize: 13 }}
    >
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
          <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
            <button
              type="button"
              onClick={() => navigateToNavEntry(navigate, navEntry('reports'))}
              className="flex items-center"
              style={{
                gap: 6,
                padding: '10px 16px',
                borderBottom: '1px solid var(--hairline)',
                fontFamily: 'inherit',
                fontSize: 13,
                color: 'rgb(var(--ink-fg-1))',
                background: 'transparent',
                border: 0,
                cursor: 'pointer',
                flexShrink: 0
              }}
            >
              <ReportIcon name="chevronleft" size={15} />
              {t('agents.reports.backToList')}
            </button>
            {detail}
          </div>
        ) : (
          <ReportList
            items={items}
            total={list.total}
            selectedId={selectedId}
            onSelect={onSelect}
            onDelete={onDelete}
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
      {detail}
      {panel}
    </div>
  )
}
