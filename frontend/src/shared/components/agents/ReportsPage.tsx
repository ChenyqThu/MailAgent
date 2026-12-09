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
import { useMemo, useState } from 'react'
import { useNavigate, useParams } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { Check, Trash2, X } from 'lucide-react'

import type { AgentAvatarConfig, ReportCadence, ReportListItem } from '@shared/api/types'
import { MANUAL_CHAT_REPORT_AGENT_ID, REPORT_CADENCES } from '@shared/api/reportBlocks'
import { cn } from '@shared/lib/cn'
import { useMailApi } from '@shared/hooks/useMailApi'
import { canOpenDetachedWindow, useDetachedMode } from '@shared/state/detached-mode'
import { navEntry, navigateToNavEntry, navigateToReport } from '@shared/navigation/registry'
import { resolveStaticNavGate } from '@shared/navigation/useNavGates'
import { useMainBreadcrumb } from '@shared/state/main-breadcrumb'
import { useDomainCollapsed } from '@shared/state/nav-shell'
import { SegmentedControl } from '@shared/components/ui/segmented'
import { ShimmerText } from '@shared/components/ShimmerText'
import { ErrorBoundary } from '@shared/components/ErrorBoundary'
import { BlockRenderer } from './BlockRenderer'
import { EmailSourcePanel } from './EmailSourcePanel'
import { ReportExportButton } from './ReportExportButton'
import { CadencePill, ReportIcon, StatusBadge } from './primitives'
import { AgentAvatar } from './AgentAvatar'
import {
  FIXED_RENDER,
  fmtClock,
  scrollToEmail,
  type RenderCtx,
  type ReportEmailItemForPanel
} from './lib'
import {
  useDeleteReport,
  useNarrow,
  useReport,
  useReportConfig,
  useReportList,
  useRunNow
} from './hooks'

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
  item,
  selected,
  onClick,
  onDelete,
  agentTitle,
  agentAvatar
}: {
  item: ReportListItem
  selected: boolean
  onClick: () => void
  /** 不传 = 这一处不提供删除（导航速览），行上不出垃圾桶。 */
  onDelete?: () => void
  agentTitle?: string
  agentAvatar?: AgentAvatarConfig | null
}): React.ReactElement {
  const { t } = useTranslation()
  const [confirming, setConfirming] = useState(false)
  const weekday = (() => {
    const d = new Date(item.report_date)
    return Number.isNaN(d.getTime()) ? '' : t(WEEKDAY_KEYS[d.getDay()])
  })()
  return (
    <div className="relative group">
      <button
        type="button"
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
          // 主题 v2 — 选中卡片 ink 实底转半透 (玻璃下死色块割裂)。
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
              ? agentTitle || item.agent_id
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
      {/* 删除：hover 露出垃圾桶 → 点一下进确认（✓/✗），与 SessionsPage 同款 */}
      {!onDelete ? null : confirming ? (
        <span className="absolute top-2 right-2 flex items-center gap-0.5">
          <button
            type="button"
            aria-label={t('chat.sidebar.deleteConfirm')}
            onClick={(e) => {
              e.stopPropagation()
              setConfirming(false)
              onDelete()
            }}
            className="p-1.5 rounded bg-fail/15 text-fail hover:bg-fail/25 transition-colors duration-fast"
          >
            <Check size={13} strokeWidth={2.5} />
          </button>
          <button
            type="button"
            aria-label={t('chat.sidebar.deleteCancel')}
            onClick={(e) => {
              e.stopPropagation()
              setConfirming(false)
            }}
            className="p-1.5 rounded text-ink-fg-2 hover:text-ink-fg hover:bg-ink-4 transition-colors duration-fast"
          >
            <X size={13} strokeWidth={2.5} />
          </button>
        </span>
      ) : (
        <button
          type="button"
          aria-label={t('chat.sidebar.delete')}
          title={t('chat.sidebar.delete')}
          onClick={(e) => {
            e.stopPropagation()
            setConfirming(true)
          }}
          className={cn(
            'absolute top-2 right-2 p-1.5 rounded',
            'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
            'transition-opacity duration-fast',
            'text-ink-fg-3 hover:text-fail hover:bg-fail/10'
          )}
        >
          <Trash2 size={13} strokeWidth={2} />
        </button>
      )}
    </div>
  )
}

// 距底多少 px 触发预取下一页（EmailList 70%/8 行阈值同款思路，这里数据量小，固定距离足够）。
const PREFETCH_THRESHOLD_PX = 200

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
  hasMore,
  isFetchingMore,
  onFetchMore,
  agentNames,
  agentAvatars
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
  hasMore: boolean
  isFetchingMore: boolean
  onFetchMore: () => void
  agentNames: Record<string, string>
  agentAvatars: Record<string, AgentAvatarConfig | null | undefined>
}): React.ReactElement {
  const { t } = useTranslation()
  const onScroll = (e: React.UIEvent<HTMLDivElement>): void => {
    if (!hasMore || isFetchingMore) return
    const el = e.currentTarget
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - PREFETCH_THRESHOLD_PX) {
      onFetchMore()
    }
  }
  const customGroups = useMemo(() => {
    const groups = new Map<string, ReportListItem[]>()
    for (const item of items) {
      if (item.cadence !== 'custom') continue
      const group = groups.get(item.agent_id) ?? []
      group.push(item)
      groups.set(item.agent_id, group)
    }
    return [...groups.entries()]
  }, [items])
  const scheduled = items.filter((item) => item.cadence !== 'custom')
  return (
    <div
      style={{
        width: fluid ? '100%' : 'var(--app-second-w, 336px)',
        flexShrink: 0,
        borderRight: fluid ? 'none' : '1px solid rgb(var(--ink-border))',
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        // 主题 v2 — 列表面板透到页面玻璃底, 不画 ink 实底 (割裂)。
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
            {total || items.length}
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
        className="scrollbar-thin"
        style={{ flex: 1, overflowY: 'auto', padding: '8px 8px' }}
        onScroll={onScroll}
      >
        {loading && items.length === 0 ? (
          <div style={{ padding: '24px 14px', fontSize: 13, color: 'rgb(var(--ink-fg-3))' }}>
            {t('agents.reports.loading')}
          </div>
        ) : items.length === 0 ? (
          <div style={{ padding: '24px 14px', fontSize: 13, color: 'rgb(var(--ink-fg-3))' }}>
            {t('agents.reports.none')}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            {scheduled.map((it) => (
              <ReportListRow
                key={it.id}
                item={it}
                selected={it.id === selectedId}
                onClick={() => onSelect(it.id)}
                onDelete={onDelete && (() => onDelete(it.id))}
              />
            ))}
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
                  <span style={{ fontWeight: 600 }}>{agentNames[agentId] || agentId}</span>
                  <span style={{ flex: 1 }} />
                  <span style={{ fontFamily: 'ui-monospace, monospace' }}>{group.length}</span>
                </div>
                {group.map((it) => (
                  <ReportListRow
                    key={it.id}
                    item={it}
                    agentTitle={agentNames[agentId]}
                    agentAvatar={agentAvatars[agentId]}
                    selected={it.id === selectedId}
                    onClick={() => onSelect(it.id)}
                    onDelete={onDelete && (() => onDelete(it.id))}
                  />
                ))}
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
function GeneratingState(): React.ReactElement {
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
          <ShimmerText text={t('agents.reports.generating')} neutral />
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

function FailedState({
  error,
  onRetry,
  retrying
}: {
  error: string | null
  onRetry: () => void
  retrying: boolean
}): React.ReactElement {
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
      <div>
        <h3 style={{ fontSize: 16, fontWeight: 600, color: 'rgb(var(--ink-fg))' }}>
          {t('agents.reports.failed')}
        </h3>
        <p style={{ fontSize: 13, color: 'rgb(var(--ink-fg-2))', marginTop: 6 }}>
          {error || t('agents.reports.failedHint')}
        </p>
      </div>
      <button
        type="button"
        onClick={onRetry}
        disabled={retrying}
        className="flex items-center"
        style={{
          gap: 7,
          padding: '8px 16px',
          borderRadius: 8,
          fontFamily: 'inherit',
          fontSize: 13.5,
          fontWeight: 500,
          cursor: retrying ? 'wait' : 'pointer',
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
        <span className={retrying ? 'spin' : undefined} style={{ display: 'flex' }}>
          <ReportIcon name="refresh" size={14} />
        </span>
        {t('agents.reports.regenerate')}
      </button>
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

function EmptyState({ total }: { total: number }): React.ReactElement {
  const { t } = useTranslation()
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
          {t('agents.reports.empty')}
        </h3>
        <p style={{ fontSize: 13, color: 'rgb(var(--ink-fg-2))', marginTop: 6, lineHeight: 1.55 }}>
          {t('agents.reports.emptyHint', { count: total })}
        </p>
      </div>
    </div>
  )
}

/** 详情本体。导出是给 P5 轻窗（DetachedShell 的报告分支）复用的 —— 那里没有清单列，
 *  `item` 直接喂 `report.get()` 返回的 ReportDetail（ReportListItem 的超集）。 */
export function ReportDetailView({
  item,
  ctx,
  onRetry,
  retrying
}: {
  item: ReportListItem
  ctx: RenderCtx
  onRetry: () => void
  retrying: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  // task 08-27 P5 —— 本组件既是 /reports 的详情面，也是轻窗的整窗内容（DetachedShell）。
  const detached = useDetachedMode((s) => s.isDetached)
  const { report, isLoading } = useReport(item.id)
  const status = item.status
  // console（定稿）→ 详情全宽，与 Agents/Chats tab 一致（消除右侧留白）；
  // document（长文阅读模式，当前未启用）→ 720 居中。空态/失败态各自内部已居中限宽。
  const docLayout = ctx.layout === 'document'

  return (
    <div className="scrollbar-thin" style={{ flex: 1, overflowY: 'auto', height: '100%' }}>
      {report?.doc && status === 'ready' && (
        <div
          className="flex items-center"
          // 主题 v2 — sticky 概要栏走 group-header 同款配方: --glass-base
          // 派生 (与窗口 tint 同源, 换 accent 自动跟) 替代 ink-0 死色 +
          // blur(8px) (非浮层去 blur 红线); 遮字靠高 alpha 叠 body tint。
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
            background: 'color-mix(in srgb, var(--glass-base) 92%, transparent)'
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
          <button
            type="button"
            onClick={onRetry}
            disabled={retrying}
            className="flex items-center"
            style={{
              gap: 5,
              fontFamily: 'inherit',
              fontSize: 12,
              color: 'rgb(var(--ink-fg-2))',
              background: 'transparent',
              border: 0,
              cursor: retrying ? 'wait' : 'pointer',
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
            <span className={retrying ? 'spin' : undefined} style={{ display: 'flex' }}>
              <ReportIcon name="refresh" size={12} />
            </span>
            {t('agents.reports.regenerate')}
          </button>
        </div>
      )}
      <div style={{ padding: ctx.dense ? '20px 24px 60px' : '28px 24px 60px' }}>
        <div style={docLayout ? { maxWidth: 720, margin: '0 auto' } : undefined}>
          {status === 'generating' && <GeneratingState />}
          {status === 'failed' && (
            <FailedState error={item.error} onRetry={onRetry} retrying={retrying} />
          )}
          {status === 'empty' && <EmptyState total={item.counts?.total ?? 0} />}
          {status === 'ready' &&
            (isLoading ? (
              <GeneratingState />
            ) : report?.doc ? (
              // P2-9 — blocks are LLM-generated; a malformed block must not
              // blank the whole window. resetKeys clears a held error when the
              // user picks another report.
              <ErrorBoundary
                label="report-blocks"
                resetKeys={[item.id]}
                fallback={({ reset }) => <RenderErrorState onRetry={reset} />}
              >
                <BlockRenderer blocks={report.doc.blocks} ctx={ctx} />
              </ErrorBoundary>
            ) : (
              <EmptyState total={item.counts?.total ?? 0} />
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
  const { items, total, isLoading, hasMore, isFetchingMore, fetchMore } = useReportList(cadence)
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
  const { run, isRunning } = useRunNow()
  const { remove } = useDeleteReport()
  // 删除当前选中项时，refetch 后 URL 上那个 id 不再命中 → selected 自动回落第一份（派生逻辑）。
  const onDelete = (id: string): void => {
    void remove(id)
  }

  const selected = useMemo(() => {
    if (pickedId) {
      const hit = items.find((it) => it.id === pickedId)
      if (hit) return hit
    }
    return items[0] ?? null
  }, [items, pickedId])
  const selectedId = selected?.id ?? null

  // 主标签第二段（design §三「报告类型，进具体一份时换成标题」）：报告行没有 title 字段，
  // 「这一份的标题」= 列表行的抬头同款（自定义报告写 agent 名，排程报告写「日报 08/27」）。
  // 一份都没有时退回类型级 —— 也就是当前的 cadence 筛选档。
  useMainBreadcrumb(
    'reports',
    selected === null
      ? t(`agents.cadence.${filter}`)
      : selected.cadence === 'custom'
        ? (agentNames[selected.agent_id] ?? selected.agent_id)
        : `${t(`agents.cadence.${selected.cadence}`)} ${selected.report_date.slice(5).replace('-', '/')}`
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

  const onRetry = (): void => {
    if (selected && !isRunning) void run(selected.agent_id, { cadence: selected.cadence })
  }

  const detail = selected ? (
    <ReportDetailView item={selected} ctx={ctx} onRetry={onRetry} retrying={isRunning} />
  ) : (
    <div
      className="flex items-center"
      style={{ flex: 1, justifyContent: 'center', color: 'rgb(var(--ink-fg-3))', fontSize: 13 }}
    >
      {isLoading ? t('agents.reports.loading') : t('agents.reports.selectHint')}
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
            total={total}
            selectedId={selectedId}
            onSelect={onSelect}
            onDelete={onDelete}
            filter={filter}
            onFilter={setFilter}
            loading={isLoading}
            hasMore={hasMore}
            isFetchingMore={isFetchingMore}
            onFetchMore={fetchMore}
            agentNames={agentNames}
            agentAvatars={agentAvatars}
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
          total={total}
          selectedId={selectedId}
          onSelect={onSelect}
          onDelete={onDelete}
          filter={filter}
          onFilter={setFilter}
          loading={isLoading}
          hasMore={hasMore}
          isFetchingMore={isFetchingMore}
          onFetchMore={fetchMore}
          agentNames={agentNames}
          agentAvatars={agentAvatars}
        />
      </div>
      {detail}
      {panel}
    </div>
  )
}
