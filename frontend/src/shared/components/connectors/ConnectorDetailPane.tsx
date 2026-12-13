// Connectors 配置台 —— 已配置 connector 行的右栏 detail（Lane B）。
//
// 逻辑从旧 settings/custom-ai/ConnectorsSection.tsx 的 ConnectorRow 整体搬来，三条产品纲领
// 不变（信任可见性 / 清单完整性 / per-tool 三档），布局按 PRD §5 重排成 detail 形态：
//   · 顶部：标题 + 状态/路线药丸 + 一句话说明（目录条目的 description_key，找得到才有）
//     + 右上角操作（Reset permissions / Refresh=同步工具 / Uninstall=断开）。
//   · 主体：按 crud 分组的工具列表，**每组默认折叠**（owner 拍板），组头 = 计数 + 组级
//     批量下拉；sync 发现 orphan 自动展开**含 orphan 的组**（说了「有 N 个失效」就得让
//     证据当场可见）。
//   · destructive 设 auto 的一次性红色确认（单个 / 组级批量两形态）、一次性工具
//     概览、断开确认 + 「同时清除工具配置」勾选 —— 全部原样保留。
//
// 与旧 Row 的两点**有意**偏差：
//   1. 工具清单不再懒加载 —— detail 被选中就是「展开」，组头计数也需要这份数据。
//      （「没选中不打请求」的懒加载语义仍在：页面只 mount 选中项的 detail。）
//   2. 断开（Uninstall）对非 connected 行也可用 —— owner 活库里那行 error 的 atlassian
//     （composio）要能被**干净替换**成直连行（PRD §4.4），旧 UI 只在 connected 时给断开
//     入口，error 行根本无路可走。

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ArrowUpCircle, Ban, Check, Hand, Info, Loader2 } from 'lucide-react'

import { useMailApi } from '@shared/hooks/useMailApi'
import { patchCache, useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import { cn } from '@shared/lib/cn'
import { commitDeferredFor } from '@shared/lib/deferredCommit'
import { inOrder } from '@shared/lib/inOrder'
import { qk } from '@shared/lib/queryKeys'
import { redactSecrets } from '@shared/lib/redactSecrets'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastError, toastSuccess } from '@shared/state/toast'
import type {
  ConnectorCatalogEntry,
  ConnectorCrudType,
  ConnectorStatusValue,
  ConnectorSummary,
  ConnectorToolMode,
  ConnectorToolSummary,
  ConnectorUpdateItem
} from '@shared/api/types'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { Button } from '@shared/components/ui/button'
import { Switch } from '@shared/components/ui/switch'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'

import {
  AUTH_POLL_INTERVAL_MS,
  CRUD_LABEL_KEYS,
  CRUD_ORDER,
  CRUD_PILL_CLASS,
  COMPOSIO_KEY_CLEAR_ID,
  COMPOSIO_KEY_CLEAR_SCOPE,
  DEFAULT_AUTH_TIMEOUT_SECONDS,
  EFFECTIVE_MODE_LABEL_KEYS,
  PILL_BASE,
  STATUS_LABEL_KEYS,
  STATUS_PILL_CLASS,
  TOOL_MODE_LABEL_KEYS,
  connectorErrorText,
  countOf,
  formatEpoch,
  isWebBuild,
  lastErrorText,
  openExternal,
  readToolfaceNoticeAck,
  resolveManagedBrowserHeadless,
  resolveManagedBrowserMode,
  toastConnectorFailure,
  writeToolfaceNoticeAck
} from './consoleShared'
import { BulkMenu, LoadFailure, SegIconSelect, ToolCategoryGroup, type SegOption } from './parts'
import { failClosed, type TierStore } from './tierWrites'
import { useTierWrites } from './useTierWrites'
import { CustomMcpDialog } from './CustomMcpDialog'
import {
  ManagedBrowserModeSection,
  ManagedPixelPrivacyNotice,
  ManagedSystemPermissionsSection
} from './ManagedLocalSections'

const TOOL_MODE_ICONS: Record<
  ConnectorToolMode,
  React.ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>
> = {
  auto: Check,
  ask: Hand,
  off: Ban
}

/** 把一批工具改成同一档。已失效的行不动，与服务端一致。 */
function withMode(
  tools: ConnectorToolSummary[],
  matches: (tool: ConnectorToolSummary) => boolean,
  mode: ConnectorToolMode
): ConnectorToolSummary[] {
  return tools.map((tool) =>
    !tool.orphan && matches(tool) ? { ...tool, mode_override: mode, effective_mode: mode } : tool
  )
}

function ToolRow({
  tool,
  onChange
}: {
  tool: ConnectorToolSummary
  onChange(tool: ConnectorToolSummary, next: ConnectorToolMode): void
}): React.ReactElement {
  const { t } = useTranslation()
  // orphan 行远端已没有这个工具 —— 只展示不可改（delete 档退役后这是唯一的锁定成因）。
  const locked = tool.orphan
  const options: SegOption<ConnectorToolMode>[] = (['auto', 'ask', 'off'] as const).map((mode) => ({
    value: mode,
    label: t(TOOL_MODE_LABEL_KEYS[mode]),
    icon: TOOL_MODE_ICONS[mode]
  }))
  return (
    <div className="flex items-start gap-3 py-1.5">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="break-all font-mono text-micro text-ink-fg">{tool.name}</span>
          <span className={cn(PILL_BASE, CRUD_PILL_CLASS[tool.crud_type])}>
            {t(CRUD_LABEL_KEYS[tool.crud_type])}
          </span>
          {tool.destructive ? (
            <span className={cn(PILL_BASE, 'bg-warn/15 text-warn')}>
              <AlertTriangle className="size-2.5" aria-hidden="true" />
              {t('settings.connectors.tools.destructive')}
            </span>
          ) : null}
          {tool.orphan ? (
            <span
              className={cn(PILL_BASE, 'bg-ink-4 text-ink-fg-3')}
              title={t('settings.connectors.tools.orphanTip')}
            >
              {t('settings.connectors.tools.orphan')}
            </span>
          ) : null}
        </div>
        {tool.description ? (
          <div className="mt-0.5 text-meta text-ink-fg-2 line-clamp-2">{tool.description}</div>
        ) : null}
        <div className="mt-0.5 text-micro text-ink-fg-3">
          {t(EFFECTIVE_MODE_LABEL_KEYS[tool.effective_mode])}
          {tool.mode_override == null ? ` · ${t('settings.connectors.tools.followDefault')}` : ''}
        </div>
      </div>
      <SegIconSelect
        value={tool.effective_mode}
        options={options}
        disabled={locked}
        ariaLabel={t('settings.connectors.tools.mode.label')}
        onChange={(next) => onChange(tool, next)}
      />
    </div>
  )
}

export function ConnectorDetailPane({
  connector,
  catalogEntry,
  updateInfo,
  // 🔴 判「令牌是否过期」的时间基准来自 react-query 的 `dataUpdatedAt`（这份数据落进缓存的
  // 那一刻），不是 render 里的 `Date.now()`（render 期不纯读，react-hooks/purity）。
  nowMs
}: {
  connector: ConnectorSummary
  /** 同 id 的目录条目（找得到才有）——一句话说明从这来，行数据自己没有描述。 */
  catalogEntry: ConnectorCatalogEntry | null
  updateInfo?: ConnectorUpdateItem | null
  nowMs: number
}): React.ReactElement {
  const { t } = useTranslation()
  const metaCls = useCjkMonoSwap('text-meta')
  const api = useMailApi()
  const qc = useQueryClient()
  const id = connector.connector_id
  const isWeb = isWebBuild()

  const [starting, setStarting] = React.useState(false)
  // 在途授权流（本地视角）：deadline 到点即放弃轮询。null = 没在等。
  // `openedSeq` = 已经替用户打开过第几条授权链接（08-05 WP-12 多 toolkit 顺序授权）。
  const [awaiting, setAwaiting] = React.useState<{
    deadline: number
    timeoutSeconds: number
    openedSeq: number
  } | null>(null)
  const dismissedFlowRef = React.useRef<number | null>(null)
  const [syncing, setSyncing] = React.useState(false)
  const [editCustomOpen, setEditCustomOpen] = React.useState(false)
  const [deleteCustomOpen, setDeleteCustomOpen] = React.useState(false)
  const [deletingCustom, setDeletingCustom] = React.useState(false)
  const [purging, setPurging] = React.useState(false)
  const [confirmOpen, setConfirmOpen] = React.useState(false)
  const [disconnecting, setDisconnecting] = React.useState(false)
  const [installingManaged, setInstallingManaged] = React.useState(false)
  const [updatingConnector, setUpdatingConnector] = React.useState(false)
  const [uninstallConfirmOpen, setUninstallConfirmOpen] = React.useState(false)
  const [uninstallingManaged, setUninstallingManaged] = React.useState(false)
  const isManagedLocal = connector.source === 'managed_local'
  const isBrowserUse = isManagedLocal && id === 'browser_use'
  const needsTccPermissions =
    isManagedLocal && ((connector.requires_permissions?.length ?? 0) > 0 || id === 'desktop_use')
  // 断开对话框里的「同时清除工具配置」勾选。被目录取代（轨道不符）的行**默认勾上** ——
  // 那一行的存在意义就是等着被换掉，留着它另一轨版本装不进来。
  const [purgeOnDisconnect, setPurgeOnDisconnect] = React.useState(connector.superseded_by_catalog)
  const [confirmAuto, setConfirmAuto] = React.useState<
    | { kind: 'single'; tool: ConnectorToolSummary }
    | { kind: 'bulk'; crud: ConnectorCrudType; destructiveCount: number }
    | null
  >(null)
  const [noticeAck, setNoticeAck] = React.useState<boolean>(() => readToolfaceNoticeAck(id))
  // 🔴 owner 拍板：crud 组默认折叠，点组头单独展开。「切换 connector 归零」（折叠态 / 确认态 /
  // notice ack / purge 勾选的惰性初始化）由父级 key={connector_id} 重挂载承担 —— 不在 effect
  // 里 setState（react-hooks/set-state-in-effect）。
  const [expandedGroups, setExpandedGroups] = React.useState<Set<ConnectorCrudType>>(new Set())

  const invalidateList = React.useCallback(
    () => qc.invalidateQueries({ queryKey: qk.connectors() }),
    [qc]
  )

  const connected = connector.status === 'connected'
  const noticePending = connected && !noticeAck

  // detail 被选中即「展开」：工具清单直接拉（组头计数、概览提示计数都需要它）。
  const toolsQuery = useQuery<ConnectorToolSummary[]>({
    queryKey: qk.connectorTools(id),
    queryFn: () => api.connector.tools(id),
    staleTime: 10_000,
    retry: false
  })

  // 跟随服务端在途流：预置目录里点的「连接」发生在这一行**存在之前**（行由授权流建出来），
  // 列表刷新后由 detail 接手轮询，否则那次连接永远没人看结果。
  React.useEffect(() => {
    const flow = connector.flow
    if (flow == null || flow.status !== 'authorizing') return
    if (awaiting != null || connector.status === 'connected') return
    if (dismissedFlowRef.current === flow.started_at) return
    setAwaiting({
      deadline: Date.now() + DEFAULT_AUTH_TIMEOUT_SECONDS * 1000,
      timeoutSeconds: DEFAULT_AUTH_TIMEOUT_SECONDS,
      openedSeq: flow.link_seq
    })
  }, [connector.flow, connector.status, awaiting])

  React.useEffect(() => {
    if (awaiting == null) return undefined
    let disposed = false
    const timer = window.setInterval(() => {
      void (async () => {
        if (disposed) return
        if (Date.now() >= awaiting.deadline) {
          setAwaiting(null)
          void invalidateList()
          toastError(
            t('settings.connectors.toast.authTimeout'),
            t('settings.connectors.authTimeout', { seconds: awaiting.timeoutSeconds })
          )
          return
        }
        try {
          const s = await api.connector.status(id)
          if (disposed) return
          // 多 toolkit 顺序授权：服务端把下一条链接填进 flow 并把序号 +1 → 再开一次浏览器。
          const seq = s.flow?.link_seq ?? 0
          if (s.flow?.authorize_url && seq > awaiting.openedSeq) {
            openExternal(s.flow.authorize_url)
            setAwaiting((prev) => (prev == null ? prev : { ...prev, openedSeq: seq }))
            return
          }
          if (s.status === 'connected') {
            setAwaiting(null)
            void invalidateList()
            toastSuccess(t('settings.connectors.connectedToast', { name: connector.display_name }))
          } else if (s.status === 'error') {
            setAwaiting(null)
            void invalidateList()
            const lastError = s.last_error ?? ''
            toastFailure({
              title: t('settings.connectors.authFailed'),
              error: new Error(lastError),
              t,
              detail: lastErrorText(lastError, t)
            })
          }
        } catch {
          /* 瞬时失败：保持等待，下一拍再看 */
        }
      })()
    }, AUTH_POLL_INTERVAL_MS)
    return () => {
      disposed = true
      window.clearInterval(timer)
    }
  }, [awaiting, api, id, invalidateList, t, connector.display_name])

  async function handleConnect(): Promise<void> {
    setStarting(true)
    try {
      if (connector.source === 'composio') {
        await commitDeferredFor(COMPOSIO_KEY_CLEAR_SCOPE, COMPOSIO_KEY_CLEAR_ID)
      }
      const started = await api.connector.oauthStart(id)
      // 🔴 可能没有 URL（composio 轨：全部 toolkit 之前就授权过）——那就不开浏览器，只接手
      // 轮询等它落 connected。open(null) 在 web 构建下会弹一个 about:blank 空标签页。
      if (started.authorize_url) openExternal(started.authorize_url)
      setAwaiting({
        deadline: Date.now() + started.callback_timeout_seconds * 1000,
        timeoutSeconds: started.callback_timeout_seconds,
        openedSeq: started.authorize_url ? 1 : 0
      })
      await invalidateList()
    } catch (err) {
      toastConnectorFailure(t('settings.connectors.authFailed'), err, t)
    } finally {
      setStarting(false)
    }
  }

  const setFlag = useOptimisticMutation({
    mutationFn: ({ field, next }: { field: 'enabled' | 'preprocess_enabled'; next: boolean }) => {
      const write = (value: boolean): Promise<unknown> =>
        field === 'enabled'
          ? api.connector.setEnabled(id, value)
          : api.connector.setPreprocessEnabled(id, value)
      return inOrder(`connector:${id}`, () =>
        failClosed(
          () => write(next),
          async () => {
            if (!next) return
            const row = (await api.connector.list()).find((c) => c.connector_id === id)
            if (row?.[field]) await write(false)
          }
        )
      )
    },
    optimistic: ({ field, next }) => [
      patchCache<ConnectorSummary[]>(
        qk.connectors(),
        (rows) => rows.map((c) => (c.connector_id === id ? { ...c, [field]: next } : c)),
        { exact: true }
      )
    ],
    errorTitle: ({ field }) =>
      t('settings.toggleFailed', {
        name: t(
          field === 'enabled' ? 'settings.connectors.enabled' : 'settings.connectors.preprocess'
        )
      }),
    errorDetail: (err) => connectorErrorText(err, t)
  })

  async function handleSync(): Promise<void> {
    setSyncing(true)
    try {
      const result = await api.connector.sync(id)
      await invalidateList()
      await qc.invalidateQueries({ queryKey: qk.connectorTools(id) })
      await qc.invalidateQueries({ queryKey: qk.connectorUpdates() })
      const orphaned = countOf(result, 'orphaned')
      toastSuccess(
        t('settings.connectors.syncDone', {
          inserted: countOf(result, 'inserted'),
          updated: countOf(result, 'updated'),
          orphaned
        })
      )
      // 「有工具失效了」是这次同步唯一需要用户看一眼的结果 —— 展开**含 orphan 的组**，
      // 让失效行当场可见，而不是让 toast 说完就消失、把找证据的活儿留给用户。
      if (orphaned > 0) {
        const fresh = await qc.fetchQuery<ConnectorToolSummary[]>({
          queryKey: qk.connectorTools(id),
          queryFn: () => api.connector.tools(id)
        })
        setExpandedGroups((prev) => {
          const next = new Set(prev)
          for (const tool of fresh) if (tool.orphan) next.add(tool.crud_type)
          return next
        })
      }
    } catch (err) {
      // 授权失效时服务端会改连接状态，重拉之后才有「重新连接」可点。
      void invalidateList()
      toastConnectorFailure(t('settings.connectors.toast.syncFailed'), err, t)
    } finally {
      setSyncing(false)
    }
  }

  async function handlePurgeOrphans(): Promise<void> {
    setPurging(true)
    try {
      const result = await api.connector.purgeOrphans(id)
      await qc.invalidateQueries({ queryKey: qk.connectorTools(id) })
      toastSuccess(t('settings.connectors.tools.purgeDone', { count: result.purged }))
    } catch (err) {
      toastConnectorFailure(t('settings.connectors.toast.purgeFailed'), err, t)
    } finally {
      setPurging(false)
    }
  }

  async function handleDisconnect(): Promise<void> {
    setDisconnecting(true)
    try {
      await api.connector.disconnect(id, purgeOnDisconnect)
      setAwaiting(null)
      await invalidateList()
      await qc.invalidateQueries({ queryKey: qk.connectorCatalog() })
      setConfirmOpen(false)
      setPurgeOnDisconnect(false)
    } catch (err) {
      toastConnectorFailure(t('settings.connectors.toast.disconnectFailed'), err, t)
    } finally {
      setDisconnecting(false)
    }
  }

  async function handleDeleteCustom(): Promise<void> {
    if (!api.connector.deleteCustom) return
    setDeletingCustom(true)
    try {
      await api.connector.deleteCustom(id)
      await invalidateList()
      await qc.invalidateQueries({ queryKey: qk.connectorTools(id) })
      setDeleteCustomOpen(false)
      toastSuccess(t('settings.connectors.custom.deleted', { name: connector.display_name }))
    } catch (err) {
      toastConnectorFailure(t('settings.connectors.toast.deleteFailed'), err, t)
    } finally {
      setDeletingCustom(false)
    }
  }

  async function handleInstallManaged(): Promise<void> {
    if (!api.connector.install || isWeb) return
    setInstallingManaged(true)
    try {
      await api.connector.install(id)
      await invalidateList()
      await qc.invalidateQueries({ queryKey: qk.connectorCatalog() })
      await qc.invalidateQueries({ queryKey: qk.connectorInstallStatus(id) })
      await qc.invalidateQueries({ queryKey: qk.connectorTools(id) })
      await qc.invalidateQueries({ queryKey: qk.connectorUpdates() })
      toastSuccess(t('settings.connectors.managed.installSuccess', { name: connector.display_name }))
    } catch (err) {
      toastConnectorFailure(t('settings.connectors.managed.installFailed'), err, t)
    } finally {
      setInstallingManaged(false)
    }
  }

  async function handleUpdateConnector(): Promise<void> {
    if (!api.connector.updateConnector) return
    if (isManagedLocal && isWeb) return
    setUpdatingConnector(true)
    try {
      await api.connector.updateConnector(id)
      await invalidateList()
      await qc.invalidateQueries({ queryKey: qk.connectorCatalog() })
      await qc.invalidateQueries({ queryKey: qk.connectorInstallStatus(id) })
      await qc.invalidateQueries({ queryKey: qk.connectorTools(id) })
      await qc.invalidateQueries({ queryKey: qk.connectorUpdates() })
      toastSuccess(t('connectorsConsole.updates.updatedToast', { name: connector.display_name }))
    } catch (err) {
      toastConnectorFailure(t('connectorsConsole.updates.updateFailed'), err, t)
    } finally {
      setUpdatingConnector(false)
    }
  }

  async function handleUninstallManaged(): Promise<void> {
    if (!api.connector.uninstall || isWeb) return
    setUninstallingManaged(true)
    try {
      await api.connector.uninstall(id)
      await invalidateList()
      await qc.invalidateQueries({ queryKey: qk.connectorCatalog() })
      await qc.invalidateQueries({ queryKey: qk.connectorInstallStatus(id) })
      await qc.invalidateQueries({ queryKey: qk.connectorTools(id) })
      await qc.invalidateQueries({ queryKey: qk.connectorUpdates() })
      setUninstallConfirmOpen(false)
      toastSuccess(
        t('settings.connectors.managed.uninstallSuccess', { name: connector.display_name })
      )
    } catch (err) {
      toastConnectorFailure(t('settings.connectors.toast.uninstallFailed'), err, t)
    } finally {
      setUninstallingManaged(false)
    }
  }

  const toolStore = React.useMemo<TierStore<ConnectorToolMode>>(
    () => ({
      key: `connector-tools:${id}`,
      // 已失效的工具不在可写的范围里，撤销时也跳过。
      read: async () =>
        new Map(
          (await api.connector.tools(id))
            .filter((tool) => !tool.orphan)
            .map((tool) => [
              tool.name,
              { override: tool.mode_override, effective: tool.effective_mode }
            ])
        ),
      write: (name, override) => api.connector.setToolMode(id, name, override)
    }),
    [api, id]
  )
  const tiers = useTierWrites<ConnectorToolMode, ConnectorToolSummary[]>({
    store: toolStore,
    queryKey: qk.connectorTools(id),
    patch: (tools, name, next) =>
      next === null ? tools : withMode(tools, (tool) => tool.name === name, next)
  })

  function applyToolMode(tool: ConnectorToolSummary, next: ConnectorToolMode): void {
    tiers.setTier({ name: tool.name, next })
  }

  function handleToolMode(tool: ConnectorToolSummary, next: ConnectorToolMode): void {
    // destructive → auto 的那一下弹一次性红色确认（§4.3：不阻止、只加摩擦与可见性）。
    if (next === 'auto' && tool.destructive) {
      setConfirmAuto({ kind: 'single', tool })
      return
    }
    applyToolMode(tool, next)
  }

  function applyBulkMode(crud: ConnectorCrudType, mode: ConnectorToolMode): void {
    tiers.replaceAll({
      run: async () => (await api.connector.bulkSetToolMode(id, mode, crud)).updated,
      preview: (tools) => withMode(tools, (tool) => tool.crud_type === crud, mode),
      doneTitle: (count) => t('settings.connectors.tools.bulkDone', { count }),
      errorTitle: t('settings.connectors.tools.bulkFailed')
    })
  }

  function handleBulkMode(crud: ConnectorCrudType, mode: ConnectorToolMode): void {
    // 🔴 组级批量设 auto 且组里有 destructive 可配行 → 同样先过红确认（复核抓过的真 bug：
    // 组级批量绕过单行确认）。
    const destructiveCount = (toolsQuery.data ?? []).filter(
      (x) => x.crud_type === crud && x.destructive && !x.orphan
    ).length
    if (mode === 'auto' && destructiveCount > 0) {
      setConfirmAuto({ kind: 'bulk', crud, destructiveCount })
      return
    }
    applyBulkMode(crud, mode)
  }

  function handleConfirmAuto(): void {
    const pending = confirmAuto
    setConfirmAuto(null)
    if (pending == null) return
    if (pending.kind === 'single') applyToolMode(pending.tool, 'auto')
    else applyBulkMode(pending.crud, 'auto')
  }

  function handleResetPermissions(): void {
    tiers.replaceAll({
      // mode=null 清掉这个连接的全部逐工具设置，各自回到默认档（只读自动，写入类先问）。
      // 有效档由服务端折算，界面等它返回再变。
      run: async () => (await api.connector.bulkSetToolMode(id, null)).updated,
      doneTitle: (count) => t('settings.connectors.tools.resetDone', { count }),
      errorTitle: t('settings.connectors.tools.resetFailed')
    })
  }

  // 本地在途流优先于服务端快照（oauthStart 刚返回、列表还没刷新时也要显示"授权中"）。
  const status: ConnectorStatusValue = awaiting != null ? 'authorizing' : connector.status
  const expiresAt = formatEpoch(connector.credential?.expires_at)
  const expired =
    connector.credential?.expires_at != null && connector.credential.expires_at * 1000 < nowMs
  const lastSynced = formatEpoch(connector.last_synced_at)

  const headerActions: React.ReactNode = (() => {
    if (isManagedLocal) {
      const runtimeReady = connector.runtime_installed !== false
      if (connected && runtimeReady) {
        return (
          <>
            <Button
              size="sm"
              variant="ghost"
              disabled={tiers.replacing}
              onClick={handleResetPermissions}
            >
              {t('settings.connectors.tools.reset')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={syncing}
              onClick={() => void handleSync()}
            >
              {syncing ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {syncing ? t('settings.connectors.syncing') : t('settings.connectors.sync')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={isWeb || uninstallingManaged}
              title={isWeb ? t('settings.connectors.managed.webDisabled') : undefined}
              onClick={() => setUninstallConfirmOpen(true)}
            >
              {uninstallingManaged ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {t('settings.connectors.managed.uninstallButton')}
            </Button>
          </>
        )
      }
      return (
        <>
          <Button
            size="sm"
            disabled={isWeb || installingManaged || connector.platform_supported === false}
            title={isWeb ? t('settings.connectors.managed.webDisabled') : undefined}
            onClick={() => void handleInstallManaged()}
          >
            {installingManaged ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {t('settings.connectors.managed.installAndEnable')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={isWeb || uninstallingManaged}
            title={isWeb ? t('settings.connectors.managed.webDisabled') : undefined}
            onClick={() => setUninstallConfirmOpen(true)}
          >
            {t('settings.connectors.managed.uninstallButton')}
          </Button>
        </>
      )
    }
    if (awaiting != null) {
      return (
        <>
          <Button size="sm" variant="secondary" disabled>
            <Loader2 className="size-3.5 animate-spin" />
            {t('settings.connectors.awaiting')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              dismissedFlowRef.current = connector.flow?.started_at ?? null
              setAwaiting(null)
            }}
          >
            {t('settings.connectors.cancel')}
          </Button>
        </>
      )
    }
    if (connected) {
      return (
        <>
          {connector.is_custom === true && !isWeb && (
            <Button size="sm" variant="ghost" onClick={() => setEditCustomOpen(true)}>
              {t('settings.connectors.custom.editButton')}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={tiers.replacing}
            onClick={handleResetPermissions}
          >
            {t('settings.connectors.tools.reset')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={syncing}
            onClick={() => void handleSync()}
          >
            {syncing ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {syncing ? t('settings.connectors.syncing') : t('settings.connectors.sync')}
          </Button>
          {connector.is_custom === true ? (
            !isWeb && (
              <Button size="sm" variant="ghost" onClick={() => setDeleteCustomOpen(true)}>
                {t('settings.connectors.custom.deleteButton')}
              </Button>
            )
          ) : (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                // 每次打开都按当前行状态重算勾选（useState 初值只在挂载那一次生效）。
                setPurgeOnDisconnect(connector.superseded_by_catalog)
                setConfirmOpen(true)
              }}
            >
              {t('settings.connectors.disconnect')}
            </Button>
          )}
        </>
      )
    }
    // needs_reauth 走**同一个** handleConnect —— 「重新连接」就是重走一次 OAuth。
    // 非 connected 行也给「断开」：error/orphan 行要能干净清掉（含 purge，见文件头偏差 2）。
    return (
      <>
        <Button
          size="sm"
          disabled={isWeb || starting}
          title={isWeb ? t('settings.connectors.connectWeb') : undefined}
          onClick={() => void handleConnect()}
        >
          {starting ? <Loader2 className="size-3.5 animate-spin" /> : null}
          {connector.status === 'needs_reauth'
            ? t('settings.connectors.reconnect')
            : t('settings.connectors.connect')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setPurgeOnDisconnect(connector.superseded_by_catalog)
            setConfirmOpen(true)
          }}
        >
          {t('settings.connectors.disconnect')}
        </Button>
      </>
    )
  })()

  const toolsBody: React.ReactNode = (() => {
    if (toolsQuery.isError) {
      return (
        <div className="py-1.5">
          <LoadFailure
            title={t('settings.connectors.tools.loadError')}
            error={toolsQuery.error}
            onReload={() => void toolsQuery.refetch()}
          />
        </div>
      )
    }
    if (!toolsQuery.data) {
      return (
        <div className="flex items-center gap-2 py-1.5 text-aux text-ink-fg-2">
          <Loader2 className="size-3.5 shrink-0 animate-spin" />
          {t('settings.connectors.tools.loading')}
        </div>
      )
    }
    if (toolsQuery.data.length === 0) {
      return (
        <div className="py-1.5 text-aux text-ink-fg-3">{t('settings.connectors.tools.empty')}</div>
      )
    }
    const orphanCount = toolsQuery.data.filter((x) => x.orphan).length
    const groups = CRUD_ORDER.map((crud) => ({
      crud,
      tools: toolsQuery.data!.filter((x) => x.crud_type === crud)
    })).filter((g) => g.tools.length > 0)
    return (
      <>
        <div className="pb-1 text-micro text-ink-fg-3">
          {t('settings.connectors.tools.defaultHint')}
        </div>
        {groups.map((group) => (
          <ToolCategoryGroup
            key={group.crud}
            id={`connector-tools-${id}-${group.crud}`}
            expanded={expandedGroups.has(group.crud)}
            onToggle={() =>
              setExpandedGroups((prev) => {
                const next = new Set(prev)
                if (next.has(group.crud)) next.delete(group.crud)
                else next.add(group.crud)
                return next
              })
            }
            labelPill={
              <span className={cn(PILL_BASE, CRUD_PILL_CLASS[group.crud])}>
                {t(CRUD_LABEL_KEYS[group.crud])}
              </span>
            }
            count={group.tools.length}
            bulk={
              <BulkMenu
                ariaLabel={`${t('settings.connectors.tools.bulk.label')} · ${t(CRUD_LABEL_KEYS[group.crud])}`}
                items={(['auto', 'ask', 'off'] as const).map((mode) => ({
                  key: mode,
                  label: t(`settings.connectors.tools.bulk.${mode}`),
                  icon: TOOL_MODE_ICONS[mode]
                }))}
                onApply={(key) => handleBulkMode(group.crud, key as ConnectorToolMode)}
              />
            }
          >
            <div>
              {group.tools.map((tool) => (
                <ToolRow key={tool.name} tool={tool} onChange={handleToolMode} />
              ))}
            </div>
          </ToolCategoryGroup>
        ))}
        {/* 清理只删已失效行 —— 恒不注册、恒不可调用，删掉不改变任何 AI 能做的事，不配确认。 */}
        {orphanCount > 0 ? (
          <div className="flex justify-end pt-1.5">
            <Button
              size="sm"
              variant="ghost"
              disabled={purging}
              onClick={() => void handlePurgeOrphans()}
            >
              {purging ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {t('settings.connectors.tools.purgeOrphans', { count: orphanCount })}
            </Button>
          </div>
        ) : null}
      </>
    )
  })()

  return (
    <div>
      {/* ── 顶部：标题 + 药丸 + 一句话说明 + 右上角操作 ─────────────────────── */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lead font-medium text-ink-fg">{connector.display_name}</h2>
            <span className={cn(PILL_BASE, STATUS_PILL_CLASS[status])}>
              {t(STATUS_LABEL_KEYS[status])}
            </span>
            {/* 出站告知：每行如实说这条连接的**执行路线**。判据是服务端字段，不靠 URL 长相猜。 */}
            <span
              className={cn(
                PILL_BASE,
                isManagedLocal ? 'text-aux bg-ink-4 text-ink-fg-2' : 'bg-ink-4 text-ink-fg-3'
              )}
            >
              {connector.is_custom === true
                ? connector.transport === 'stdio'
                  ? t('settings.connectors.custom.badgeStdio')
                  : connector.transport === 'sse'
                    ? t('settings.connectors.custom.badgeSse')
                    : t('settings.connectors.custom.badgeHttp')
                : connector.source === 'composio'
                  ? t('settings.connectors.viaComposio')
                  : connector.source === 'managed_local'
                    ? t('settings.connectors.viaManagedLocal')
                    : t('settings.connectors.viaDirect')}
            </span>
            {isManagedLocal && connector.runtime_version ? (
              <span className={cn(PILL_BASE, 'bg-ink-4 font-mono text-ink-fg-2')}>
                {connector.runtime_version}
              </span>
            ) : null}
          </div>
          {catalogEntry ? (
            <p className="mt-1 text-aux leading-relaxed text-ink-fg-2">
              {t(catalogEntry.description_key)}
            </p>
          ) : null}
          <div className="mt-1 flex flex-col gap-0.5 text-meta text-ink-fg-2">
            {connector.transport === 'stdio' && connector.stdio_command ? (
              <span className="truncate font-mono">
                {`${connector.stdio_command.command} ${(connector.stdio_command.args ?? []).join(' ')}`.trim()}
              </span>
            ) : (
              <span className="truncate font-mono">{connector.server_url}</span>
            )}
            {connector.is_custom === true &&
              (connector.custom_header_names?.length ?? 0) > 0 && (
                <span className="text-aux text-ink-fg-3">
                  {t('settings.connectors.custom.existingKeys', {
                    keys: connector.custom_header_names?.join(', ')
                  })}
                </span>
              )}
            {connector.is_custom === true && (connector.stdio_env_keys?.length ?? 0) > 0 && (
              <span className="text-aux text-ink-fg-3">
                {t('settings.connectors.custom.existingKeys', {
                  keys: connector.stdio_env_keys?.join(', ')
                })}
              </span>
            )}
            {connector.superseded_by_catalog ? (
              // 🔴 双向 superseded（08-06）：不能只留一句提示 —— owner 活库那行 error 的
              // atlassian(composio) 点「重新连接」只会再走一次走不通的 Composio 流程。
              // 切轨的唯一正确路径 = 断开 + 清除配置 → 从目录按出厂轨重连，这里给出
              // 明确动作（预勾 purge 打开断开对话框；清掉后页面自动落到目录条目）。
              // 文案按**行的 source** 分方向：`supersededHint` 覆盖「直连行、出厂轨已转
              // Composio」；反方向（composio 行、出厂轨已回直连 —— 正是 owner 的处境）用
              // `supersededByDirect`，否则提示与事实正好颠倒。
              // 🔴 两条都只**陈述轨道不符 + 指向下面那颗「切换轨道」按钮**，不写方位词、
              // 也不重述手动步骤：旧措辞里的「下方预置目录」在 master-detail 里已经不成立
              // （目录在左栏），而「先断开再勾选清除配置」是在教用户绕开旁边这颗一键按钮。
              <span className="flex flex-wrap items-center gap-2 text-warn">
                {connector.source === 'composio'
                  ? t('connectorsConsole.supersededByDirect')
                  : t('settings.connectors.supersededHint')}
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setPurgeOnDisconnect(true)
                    setConfirmOpen(true)
                  }}
                >
                  {t('connectorsConsole.switchTrack')}
                </Button>
              </span>
            ) : null}
            {connected ? (
              <>
                {connector.scopes && connector.scopes.length > 0 ? (
                  <span className="flex flex-wrap items-center gap-1">
                    <span className="text-ink-fg-3">{t('settings.connectors.scopes')}</span>
                    {connector.scopes.map((scope) => (
                      <span
                        key={scope}
                        className={cn(PILL_BASE, 'bg-ink-4 font-mono text-ink-fg-2')}
                      >
                        {scope}
                      </span>
                    ))}
                  </span>
                ) : null}
                {!isManagedLocal ? (
                  <span className={expired ? 'text-warn' : undefined}>
                    {/* 🔴 `expires_at == null` 的真实语义是「**由自动刷新维护**」，不是「未知」。 */}
                    {connector.credential == null
                      ? t('settings.connectors.tokenNone')
                      : expiresAt == null
                        ? t('settings.connectors.tokenAutoRefresh')
                        : expired
                          ? t('settings.connectors.tokenExpired', { time: expiresAt })
                          : t('settings.connectors.tokenExpires', { time: expiresAt })}
                  </span>
                ) : null}
                <span>
                  {lastSynced == null
                    ? t('settings.connectors.neverSynced')
                    : t('settings.connectors.lastSynced', { time: lastSynced })}
                </span>
              </>
            ) : null}
            {isManagedLocal && connector.runtime_installed === false ? (
              <span className="text-aux text-warn">
                {t('settings.connectors.managed.runtimeMissing')}
              </span>
            ) : null}
            {isManagedLocal && connector.platform_supported === false ? (
              <span className="text-aux text-fail">
                {t('settings.connectors.managed.platformUnsupported')}
              </span>
            ) : null}
            {connector.last_error ? (
              <span className="flex flex-wrap items-center gap-1.5 text-aux text-fail">
                {t('settings.connectors.lastError', {
                  message: lastErrorText(connector.last_error, t)
                })}
                <CopyDetailsButton details={redactSecrets(connector.last_error)} />
              </span>
            ) : null}
            {isManagedLocal && isWeb ? (
              <span className="text-aux text-ink-fg-3">
                {t('settings.connectors.managed.webDisabled')}
              </span>
            ) : !connected && isWeb ? (
              <span className="text-ink-fg-3">{t('settings.connectors.connectWeb')}</span>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">{headerActions}</div>
      </div>

      {updateInfo?.updateAvailable ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-[var(--r-card)] border border-warn/40 bg-warn/[0.06] px-3 py-2.5">
          <div className="flex min-w-0 items-start gap-2.5">
            <ArrowUpCircle className="mt-0.5 size-3.5 shrink-0 text-warn" aria-hidden="true" />
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2 text-aux font-medium text-ink-fg">
                <span>
                  {updateInfo.updateKind === 'runtime_version'
                    ? t('connectorsConsole.updates.runtimeBannerTitle')
                    : t('connectorsConsole.updates.driftBannerTitle')}
                </span>
                {updateInfo.updateKind === 'runtime_version' && (
                  <span className="font-mono text-micro text-ink-fg-2">
                    {`${updateInfo.installedVersion ?? '—'} -> ${updateInfo.latestVersion ?? '—'}`}
                  </span>
                )}
              </div>
              {updateInfo.updateKind === 'tool_schema_drift' && (
                <div className="text-aux text-ink-fg-2">
                  {t('connectorsConsole.updates.driftDetails', {
                    added: updateInfo.addedTools.length,
                    changed: updateInfo.changedTools.length,
                    removed: updateInfo.removedTools.length
                  })}
                </div>
              )}
            </div>
          </div>
          {updateInfo.canAutoUpdate && (
            <Button
              size="sm"
              variant="outline"
              disabled={
                (isManagedLocal && (isWeb || updatingConnector)) ||
                (!isManagedLocal && syncing)
              }
              onClick={() =>
                void (isManagedLocal ? handleUpdateConnector() : handleSync())
              }
            >
              {updatingConnector || syncing ? (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              ) : null}
              {updatingConnector
                ? t('connectorsConsole.updates.updating')
                : isManagedLocal
                  ? t('connectorsConsole.updates.updateNow')
                  : t('connectorsConsole.updates.syncNow')}
            </Button>
          )}
        </div>
      ) : isManagedLocal &&
        id === 'desktop_use' &&
        updateInfo?.upstreamLatestVersion &&
        updateInfo.latestVersion &&
        updateInfo.upstreamLatestVersion !== updateInfo.latestVersion ? (
        <div className="mt-2 text-aux text-ink-fg-3">
          {t('connectorsConsole.updates.desktopUpstreamNote', {
            upstream: updateInfo.upstreamLatestVersion,
            pinned: updateInfo.latestVersion
          })}
        </div>
      ) : null}

      {/* 一次性概览：N 读 M 写 K 破坏性、各自的默认档、可在下方调档。 */}
      {noticePending ? (
        <div className="mt-3 flex items-start gap-3 rounded-[var(--r-card)] border border-ink-border-soft bg-ink-2 px-3 py-3">
          <Info className="mt-0.5 size-3.5 shrink-0 text-ink-fg-2" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="text-aux font-medium text-ink-fg">
              {t('settings.connectors.toolfaceNotice.title')}
            </div>
            <div className={cn('mt-0.5 text-ink-fg-2', metaCls)}>
              {toolsQuery.data
                ? t('settings.connectors.toolfaceNotice.body', {
                    reads: toolsQuery.data.filter((x) => !x.orphan && x.crud_type === 'read')
                      .length,
                    writes: toolsQuery.data.filter(
                      (x) => !x.orphan && (x.crud_type === 'write' || x.crud_type === 'update')
                    ).length,
                    destructive: toolsQuery.data.filter((x) => !x.orphan && x.destructive).length
                  })
                : t('settings.connectors.toolfaceNotice.loading')}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                // 「查看并调档」= 展开全部组（概览说的是整张工具面，不是某一组）。
                setExpandedGroups(new Set(CRUD_ORDER))
                writeToolfaceNoticeAck(id)
                setNoticeAck(true)
              }}
            >
              {t('settings.connectors.toolfaceNotice.review')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                writeToolfaceNoticeAck(id)
                setNoticeAck(true)
              }}
            >
              {t('settings.connectors.toolfaceNotice.dismiss')}
            </Button>
          </div>
        </div>
      ) : null}

      {/* 整体启停 + 邮件预处理独立授权位（connected 才有意义）。 */}
      {connected ? (
        <div className="mt-3 rounded-[var(--r-card)] border border-ink-border-soft divide-y divide-ink-border-soft">
          <div className="flex items-center gap-3 px-3 py-2.5">
            <div className="min-w-0 flex-1">
              <div className="text-aux font-medium text-ink-fg">
                {t('settings.connectors.enabled')}
              </div>
              <div className="mt-0.5 text-meta text-ink-fg-2">
                {t('settings.connectors.enabledHelper')}
              </div>
            </div>
            <Switch
              checked={connector.enabled}
              onCheckedChange={(next) => setFlag.mutate({ field: 'enabled', next })}
              aria-label={t('settings.connectors.enabled')}
            />
          </div>
          <div className="flex items-center gap-3 px-3 py-2.5">
            <div className="min-w-0 flex-1">
              <div className="text-aux font-medium text-ink-fg">
                {t('settings.connectors.preprocess')}
              </div>
              <div className="mt-0.5 text-meta text-ink-fg-2">
                {t('settings.connectors.preprocessHelper')}
              </div>
            </div>
            <Switch
              checked={connector.preprocess_enabled}
              onCheckedChange={(next) => setFlag.mutate({ field: 'preprocess_enabled', next })}
              aria-label={t('settings.connectors.preprocess')}
            />
          </div>
        </div>
      ) : null}

      {isManagedLocal ? <ManagedPixelPrivacyNotice className="mt-3" /> : null}

      {isBrowserUse || (isManagedLocal && (connector.supported_modes?.length ?? 0) > 0) ? (
        <ManagedBrowserModeSection
          connectorId={id}
          currentMode={resolveManagedBrowserMode(connector)}
          supportedModes={connector.supported_modes ?? []}
          isWeb={isWeb}
          runtimeInstalled={connector.runtime_installed !== false}
          headless={resolveManagedBrowserHeadless(connector)}
          runtimeConfig={connector.runtime_config ?? null}
        />
      ) : null}

      {needsTccPermissions ? <ManagedSystemPermissionsSection isWeb={isWeb} /> : null}

      <div className="mt-3">{toolsBody}</div>

      {/* destructive 工具设 auto 的一次性红色确认（单个 / 组级批量两形态）。 */}
      <Dialog
        open={confirmAuto != null}
        onOpenChange={(open) => {
          if (!open) setConfirmAuto(null)
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-fail">
              {t('settings.connectors.destructiveAutoDialog.title')}
            </DialogTitle>
            <DialogDescription>
              {confirmAuto?.kind === 'bulk'
                ? t('settings.connectors.destructiveAutoDialog.bulkDesc', {
                    count: confirmAuto.destructiveCount
                  })
                : t('settings.connectors.destructiveAutoDialog.desc', {
                    name: confirmAuto?.kind === 'single' ? confirmAuto.tool.name : ''
                  })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button size="sm" variant="ghost" onClick={() => setConfirmAuto(null)}>
              {t('settings.connectors.destructiveAutoDialog.cancel')}
            </Button>
            <Button size="sm" variant="destructive" onClick={handleConfirmAuto}>
              {t('settings.connectors.destructiveAutoDialog.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t('settings.connectors.disconnectDialog.title', { name: connector.display_name })}
            </DialogTitle>
            <DialogDescription>{t('settings.connectors.disconnectDialog.desc')}</DialogDescription>
          </DialogHeader>
          <label className="flex items-start gap-2 px-1 text-meta text-ink-fg-2">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={purgeOnDisconnect}
              onChange={(e) => setPurgeOnDisconnect(e.target.checked)}
              aria-label={t('settings.connectors.disconnectDialog.purge')}
            />
            <span>
              <span className="text-ink-fg">{t('settings.connectors.disconnectDialog.purge')}</span>
              <span className="block text-ink-fg-3">
                {t('settings.connectors.disconnectDialog.purgeHelper')}
              </span>
            </span>
          </label>
          <DialogFooter>
            <Button
              size="sm"
              variant="ghost"
              disabled={disconnecting}
              onClick={() => setConfirmOpen(false)}
            >
              {t('settings.connectors.disconnectDialog.cancel')}
            </Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={disconnecting}
              onClick={() => void handleDisconnect()}
            >
              {disconnecting ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {disconnecting
                ? t('settings.connectors.disconnectDialog.confirming')
                : t('settings.connectors.disconnectDialog.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <CustomMcpDialog
        open={editCustomOpen}
        onOpenChange={setEditCustomOpen}
        initialConnector={connector}
      />

      <Dialog open={deleteCustomOpen} onOpenChange={setDeleteCustomOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t('settings.connectors.custom.deleteTitle', { name: connector.display_name })}
            </DialogTitle>
            <DialogDescription>{t('settings.connectors.custom.deleteDesc')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              size="sm"
              variant="ghost"
              disabled={deletingCustom}
              onClick={() => setDeleteCustomOpen(false)}
            >
              {t('settings.connectors.cancel')}
            </Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={deletingCustom}
              onClick={() => void handleDeleteCustom()}
            >
              {deletingCustom ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {t('settings.connectors.custom.deleteButton')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={uninstallConfirmOpen} onOpenChange={setUninstallConfirmOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t('settings.connectors.managed.uninstallDialogTitle', {
                name: connector.display_name
              })}
            </DialogTitle>
            <DialogDescription>
              {t('settings.connectors.managed.uninstallDialogDesc')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              size="sm"
              variant="ghost"
              disabled={uninstallingManaged}
              onClick={() => setUninstallConfirmOpen(false)}
            >
              {t('settings.connectors.cancel')}
            </Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={uninstallingManaged}
              onClick={() => void handleUninstallManaged()}
            >
              {uninstallingManaged ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {t('settings.connectors.managed.uninstallButton')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
