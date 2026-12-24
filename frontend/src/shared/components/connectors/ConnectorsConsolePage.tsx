// 连接器配置台：设置里的「连接器」页和「内置工具」页，都是左清单右详情。
//
//   view="tools"       左清单按功能域分组列内置工具（分组以 BUILTIN_TOOL_POLICIES 为准，顺序跟
//                      wire 负载走，Python TOOL_PREF_GROUPS），右边调这一组的审批档。
//   view="connectors"  左清单列已连行（状态点 + 轨道标识）、未连目录项和 Composio 账户，右边是
//                      连接 / 授权 / 逐个工具的开关。
//                      🔴 flag（connectorToolsEnabled）不是 true 时零 /api/connector 请求，
//                      整页只说明现状：关着给开关，读不到给重新加载，加载中占位。
//
// 深链：`/settings?tab=connectors&item=builtin:<group>|connector:<id>|catalog:<id>|composio|external`，
// 落到哪一页由 `@shared/lib/settingsPages` 按 `section` 和 `item` 决定。
// 旧 `/connectors?item=...` 在 router-instance.tsx 保留 redirect。
// `catalog:<id>` 在该家已配置后自动归一成 `connector:<id>`（目录连接发起后行由授权流建出，
// 选中项跟着数据走，轮询由 connector detail 接手）。

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Check,
  CircleAlert,
  KeyRoundIcon,
  Loader2,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PlusIcon,
  RefreshCwIcon
} from '@shared/components/icons'

import { useMailApi } from '@shared/hooks/useMailApi'
import { caps } from '@shared/lib/caps'
import { cn } from '@shared/lib/cn'
import { useDeferredHidden } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'
import { useEnvStore } from '@shared/state/env'
import { useDomainCollapsed, useNavShell } from '@shared/state/nav-shell'
import { toastSuccess } from '@shared/state/toast'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import { StatusText } from '@shared/components/ui/StatusText'
import { fetchConnectorToolsEnabled } from '@shared/components/settings/custom-ai/shared'
import { EnvField } from '@shared/components/settings/parts/EnvField'
import { PageHeader } from '@shared/components/settings/parts/PageHeader'
import { settingsPageTitleKey } from '@shared/components/settings/settingsTabMeta'
import type {
  ConnectorCatalogView,
  ConnectorSummary,
  ConnectorUpdateItem,
  ConnectorUpdatesResult,
  ToolApprovalPrefsPayload,
  ToolApprovalTierValue
} from '@shared/api/types'

import {
  COMPOSIO_KEY_CLEAR_ID,
  COMPOSIO_KEY_CLEAR_SCOPE,
  parseItemParam,
  STATUS_LABEL_KEYS,
  resolveCatalogTrack,
  selectionToItemParam,
  toastConnectorFailure,
  withTier,
  type ConsoleItemParam,
  type ConsoleSelection
} from './consoleShared'
import { BuiltinDetailPane } from './BuiltinDetailPane'
import { ConnectorDetailPane } from './ConnectorDetailPane'
import { CatalogDetailPane, CatalogLogo, ComposioAccountPane } from './CatalogDetailPane'
import { CustomMcpDialog } from './CustomMcpDialog'
import { LoadFailure } from './parts'
import { SelfHostedPresetPane } from './SelfHostedPresetPane'
import type { TierStore } from './tierWrites'
import { useTierWrites } from './useTierWrites'

/** 左栏行 —— 复用 Sidebar NavRow 的选中签名（`.row-selected acc-select` = --sel-wash 药丸 +
 *  3px 左条，DESIGN §18.1 C5：配置台左栏是导航面）。 */
function MasterRow({
  selected,
  tabStop,
  onClick,
  children,
  right
}: {
  selected: boolean
  /** 整个左栏只有一行能用 Tab 停留，其余用方向键到达。 */
  tabStop: boolean
  onClick(): void
  children: React.ReactNode
  right?: React.ReactNode
}): React.ReactElement {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      tabIndex={tabStop ? 0 : -1}
      onClick={onClick}
      className={cn(
        'row relative flex w-full items-center gap-2 rounded-[var(--r-ctl)] px-2 py-1.5',
        'text-left text-aux transition-colors duration-fast',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70',
        selected
          ? 'row-selected acc-select font-medium text-ink-fg'
          : 'text-ink-fg-1 hover:bg-ink-3 hover:text-ink-fg active:bg-ink-4'
      )}
    >
      {children}
      {right != null ? <span className="ml-auto shrink-0">{right}</span> : null}
    </button>
  )
}

/** 连接器在全局关着：说清楚少了什么，并给出开关。这个开关 AI 网关和后台服务都在启动时读，
 *  所以改完要退出重开 App；后台服务的重启横幅对它不够用，不进横幅。 */
function ConnectorsOffNotice(): React.ReactElement {
  const { t } = useTranslation()
  React.useEffect(() => {
    if (useEnvStore.getState().state.status === 'idle') void useEnvStore.getState().refresh()
  }, [])
  return (
    <div className="space-y-1">
      <p className="py-1 text-aux text-ink-fg-2">{t('connectorsConsole.externalOff.body')}</p>
      <EnvField
        envKey="MAILAGENT_MCP_CONNECTORS"
        control="toggle"
        defaultOn
        hotReload
        label={t('connectorsConsole.externalOff.toggle')}
        helper={t('connectorsConsole.externalOff.helper')}
      />
    </div>
  )
}

/** ↑ / ↓ / Home / End 在左栏的行之间移动并选中。 */
function moveSelection(event: React.KeyboardEvent<HTMLElement>): void {
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]')]
  const at = rows.findIndex((row) => row === event.target)
  if (at < 0) return
  const to = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: rows.length - 1 }[event.key]
  if (to === undefined) return
  event.preventDefault()
  const next = rows[to]
  if (next === undefined || to === at) return
  next.focus()
  next.click()
}

/** 已连行的状态点：connected 灰勾 / error 红色感叹号 / needs_reauth 红色钥匙 / 其余灰点。
 *  出问题的两种带悬停说明和读屏文字，不用点开也分得清是去重新授权还是去排查。 */
function StatusDot({ status }: { status: ConnectorSummary['status'] }): React.ReactElement {
  const { t } = useTranslation()
  if (status === 'connected') {
    return <Check className="size-3.5 shrink-0 text-ink-fg-2" aria-hidden="true" />
  }
  if (status === 'error' || status === 'needs_reauth') {
    const label = t(STATUS_LABEL_KEYS[status])
    return (
      <HoverTip text={label} side="right" portal className="shrink-0 text-fail">
        {status === 'error' ? (
          <CircleAlert className="size-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <KeyRoundIcon size={14} active={false} className="shrink-0" />
        )}
        <span className="sr-only">{label}</span>
      </HoverTip>
    )
  }
  return <span aria-hidden="true" className="mx-1 size-1.5 shrink-0 rounded-full bg-ink-fg-3" />
}

/** group_create 只给群主持人用，不看这里的档位，主助手也拿不到它，所以不列。 */
function withoutJudgeOnlyTools(payload: ToolApprovalPrefsPayload): ToolApprovalPrefsPayload {
  return { ...payload, tools: payload.tools.filter((row) => row.toolName !== 'group_create') }
}

/** 左清单里带标题的一组。 */
function MasterGroup({
  title,
  show,
  children
}: {
  title: string
  show: boolean
  children: React.ReactNode
}): React.ReactElement | null {
  const titleId = React.useId()
  if (!show) return null
  return (
    <div role="group" aria-labelledby={titleId} className="space-y-px">
      <div id={titleId} className="px-2 pb-1 text-meta text-ink-fg-2">
        {title}
      </div>
      {children}
    </div>
  )
}

export type ConnectorsConsoleView = 'connectors' | 'tools'

export function ConnectorsConsolePage({
  view
}: {
  view: ConnectorsConsoleView
}): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const navigate = useNavigate()
  const search = useSearch({ strict: false }) as { item?: string }

  // ── 内置工具（tool prefs）：左栏计数与右栏 detail 共用一份。读走 react-query（旧
  //    ToolApprovalSection 是 effect+setState，会踩 set-state-in-effect）；写入先改缓存，
  //    全部结束后重拉。写端点返回的全量负载不直接写回缓存：连着改两项时，先发的可能后到。
  const qc = useQueryClient()
  const prefsQuery = useQuery<ToolApprovalPrefsPayload>({
    queryKey: qk.toolApprovalPrefs(),
    queryFn: () => api.chat.getToolPrefs(),
    select: withoutJudgeOnlyTools,
    enabled: view === 'tools',
    staleTime: 10_000,
    retry: false
  })
  const prefs = prefsQuery.data ?? null
  const prefsError = prefsQuery.isError ? prefsQuery.error : null

  const prefsStore = React.useMemo<TierStore<ToolApprovalTierValue>>(
    () => ({
      key: 'tool-approval-prefs',
      read: async () =>
        new Map(
          (await api.chat.getToolPrefs()).tools.map((row) => [
            row.toolName,
            { override: row.tier, effective: row.effectiveTier }
          ])
        ),
      write: (name, override) => api.chat.setToolPref(name, override)
    }),
    [api]
  )
  const tiers = useTierWrites<ToolApprovalTierValue, ToolApprovalPrefsPayload>({
    store: prefsStore,
    queryKey: qk.toolApprovalPrefs(),
    patch: (cache, name, next) => withTier(cache, (row) => row.toolName === name, next)
  })

  function handleResetBuiltin(): void {
    tiers.replaceAll({
      run: async () => (await api.chat.resetToolPrefs()).removed ?? 0,
      preview: (cache) => withTier(cache, () => true, null),
      doneTitle: (count) => t('settings.ai.toolPrefs.resetDone', { count }),
      errorTitle: t('settings.ai.toolPrefs.resetFailed')
    })
  }

  // ── 外部连接：flag 不是 true（关着 / 加载中 / 读不到）→ 零 /api/connector 请求。
  const flagQuery = useQuery<boolean>({
    queryKey: qk.chat.config('connectorToolsEnabled'),
    queryFn: fetchConnectorToolsEnabled,
    enabled: view === 'connectors',
    staleTime: 30_000,
    retry: false
  })
  const externalEnabled = view === 'connectors' && flagQuery.data === true

  const list = useQuery<ConnectorSummary[]>({
    queryKey: qk.connectors(),
    queryFn: () => api.connector.list(),
    enabled: externalEnabled,
    staleTime: 10_000,
    retry: false
  })

  const catalog = useQuery<ConnectorCatalogView>({
    queryKey: qk.connectorCatalog(),
    queryFn: () => api.connector.catalog(),
    enabled: externalEnabled,
    staleTime: 10_000,
    retry: false
  })

  const updatesQuery = useQuery<ConnectorUpdatesResult>({
    queryKey: qk.connectorUpdates(),
    queryFn: () => api.connector.checkUpdates!({ force: false, includeRemote: false }),
    enabled: externalEnabled && api.connector.checkUpdates != null,
    staleTime: 600_000,
    retry: false,
    meta: { optional: '只用来提示「有可用更新」；读不到就不提示，手动「检查更新」会单独报错' }
  })
  const [checkingUpdates, setCheckingUpdates] = React.useState(false)

  const updateById = React.useMemo(
    () =>
      new Map<string, ConnectorUpdateItem>(
        (updatesQuery.data?.connectors ?? []).map((u) => [u.connector_id, u])
      ),
    [updatesQuery.data]
  )
  const updatesCount = updatesQuery.data?.updatesAvailableCount ?? 0

  async function handleCheckUpdates(): Promise<void> {
    if (!api.connector.checkUpdates) return
    setCheckingUpdates(true)
    try {
      const res = await api.connector.checkUpdates({ force: true, includeRemote: true })
      qc.setQueryData<ConnectorUpdatesResult>(qk.connectorUpdates(), res)
      if (res.updatesAvailableCount > 0) {
        toastSuccess(
          t('connectorsConsole.updates.foundToast', { count: res.updatesAvailableCount })
        )
      } else {
        toastSuccess(t('connectorsConsole.updates.upToDateToast'))
      }
    } catch (err) {
      toastConnectorFailure(t('connectorsConsole.updates.checkFailed'), err, t)
    } finally {
      setCheckingUpdates(false)
    }
  }

  // ── 选中项：URL `?item=` 深链种子 + 页内点击（点击写回 URL，刷新或返回时还在原处）。
  // 跟随数据归一（见文件头）。
  // 深链变化用「render 期比较-写入」承接（React docs 的 adjust-state-on-prop-change 形状，
  // 不是 effect 里 setState）：页面已挂载时再收到 navigate 深链（如设置页跳过来前就开着），
  // 用新 item 覆盖当前选中。
  const [collapsedMaster, setCollapsedMaster] = React.useState(false)
  const [customDialogOpen, setCustomDialogOpen] = React.useState(false)
  const isWeb = !caps.connectorSetup
  const outerCollapsed = useDomainCollapsed('settings')
  const [rawSelection, setRawSelection] = React.useState<ConsoleItemParam | null>(() =>
    parseItemParam(search.item)
  )
  const [seenItem, setSeenItem] = React.useState(search.item)
  if (search.item !== seenItem) {
    setSeenItem(search.item)
    const parsed = parseItemParam(search.item)
    if (parsed != null) setRawSelection(parsed)
  }

  const builtinGroups = React.useMemo(() => {
    const seen = new Map<string, number>()
    for (const row of prefs?.tools ?? []) {
      seen.set(row.group, (seen.get(row.group) ?? 0) + 1)
    }
    return [...seen.entries()].map(([group, count]) => ({ group, count }))
  }, [prefs])

  const connectors = React.useMemo(() => list.data ?? [], [list.data])
  const catalogEntries = React.useMemo(() => catalog.data?.entries ?? [], [catalog.data])
  const unconfiguredEntries = React.useMemo(
    () => catalogEntries.filter((e) => !e.configured),
    [catalogEntries]
  )
  const selfHostedPresets = React.useMemo(
    () => catalog.data?.self_hosted_presets ?? [],
    [catalog.data]
  )
  const unconfiguredPresets = React.useMemo(
    () => selfHostedPresets.filter((p) => !p.configured),
    [selfHostedPresets]
  )
  const keyClearing = useDeferredHidden(COMPOSIO_KEY_CLEAR_SCOPE).has(COMPOSIO_KEY_CLEAR_ID)
  const keyConfigured = catalog.data?.composio.configured === true && !keyClearing

  // 清单还没读到时先不选，免得右栏闪一下排在最后的 Composio 账户。
  const listsPending = list.isPending || catalog.isPending

  // 归一：不属于这一页的、模糊的（external）和失效的落点（已被配置的 catalog 项 / 已删除的行）
  // 收敛到这一页能渲染的项。
  const selection: ConsoleSelection | null = React.useMemo(() => {
    const sel = rawSelection
    if (view === 'tools') {
      if (sel?.kind === 'builtin' && builtinGroups.some((g) => g.group === sel.group)) return sel
      return builtinGroups.length > 0 ? { kind: 'builtin', group: builtinGroups[0].group } : null
    }
    if (!externalEnabled) return null
    const fallback: ConsoleSelection | null =
      connectors.length > 0
        ? { kind: 'connector', id: connectors[0].connector_id }
        : listsPending
          ? null
          : unconfiguredEntries.length > 0
            ? { kind: 'catalog', id: unconfiguredEntries[0].connector_id }
            : unconfiguredPresets.length > 0
              ? { kind: 'preset', id: unconfiguredPresets[0].connector_id }
              : { kind: 'composio' }
    switch (sel?.kind) {
      case 'connector': {
        if (connectors.some((c) => c.connector_id === sel.id)) return sel
        // 行没了（断开 + 清除配置，含「切换轨道」路径）→ 落到同 id 的目录条目：用户下一步
        // 正是要从目录按出厂轨重连，掉回默认选中会把他丢在别处。
        if (catalogEntries.some((e) => e.connector_id === sel.id)) {
          return { kind: 'catalog', id: sel.id }
        }
        if (selfHostedPresets.some((p) => p.connector_id === sel.id)) {
          return { kind: 'preset', id: sel.id }
        }
        return fallback
      }
      case 'catalog':
        // 已配置 → 归一成 connector detail（连接发起后行由授权流建出来，轮询由它接手）。
        if (connectors.some((c) => c.connector_id === sel.id)) {
          return { kind: 'connector', id: sel.id }
        }
        return catalogEntries.some((e) => e.connector_id === sel.id) ? sel : fallback
      case 'preset':
        if (connectors.some((c) => c.connector_id === sel.id)) {
          return { kind: 'connector', id: sel.id }
        }
        return selfHostedPresets.some((p) => p.connector_id === sel.id) ? sel : fallback
      case 'composio':
        return sel
      default:
        return fallback
    }
  }, [
    view,
    rawSelection,
    builtinGroups,
    connectors,
    catalogEntries,
    unconfiguredEntries,
    selfHostedPresets,
    unconfiguredPresets,
    listsPending,
    externalEnabled
  ])

  const select = React.useCallback(
    (next: ConsoleSelection): void => {
      setRawSelection(next)
      void navigate({
        to: '/settings',
        search: { tab: 'connectors', section: view, item: selectionToItemParam(next) },
        replace: true
      })
    },
    [navigate, view]
  )

  // 选中项不在左栏里时（例如目录刚标成「已配置」、行还没拉到），Tab 停在第一行。
  const rowKeys =
    view === 'tools'
      ? builtinGroups.map(({ group }) => selectionToItemParam({ kind: 'builtin', group }))
      : [
          ...connectors.map((c) => `connector:${c.connector_id}`),
          ...unconfiguredEntries.map((e) => `catalog:${e.connector_id}`),
          ...unconfiguredPresets.map((p) => `preset:${p.connector_id}`),
          'composio'
        ]
  const selectedKey = selection === null ? null : selectionToItemParam(selection)
  const tabStopKey =
    selectedKey !== null && rowKeys.includes(selectedKey) ? selectedKey : rowKeys[0]
  const rowProps = (
    item: ConsoleSelection
  ): Pick<React.ComponentProps<typeof MasterRow>, 'selected' | 'tabStop' | 'onClick'> => {
    const key = selectionToItemParam(item)
    return {
      selected: key === selectedKey,
      tabStop: key === tabStopKey,
      onClick: () => select(item)
    }
  }

  // ── 右栏 detail ───────────────────────────────────────────────────────────
  const detail: React.ReactNode = (() => {
    if (selection == null) {
      if (prefsError != null) {
        return (
          <LoadFailure
            title={t('settings.ai.toolPrefs.loadError')}
            error={prefsError}
            onReload={() => void prefsQuery.refetch()}
          />
        )
      }
      return (
        <div className="flex items-center gap-2 text-aux text-ink-fg-2">
          <Loader2 className="size-3.5 shrink-0 animate-spin" />
        </div>
      )
    }
    // 🔴 detail pane 一律带 key=选中项：换选中 = 重挂载，pane 内的临时态（折叠 / 确认 /
    // 草稿 / 一次性提示 ack）从惰性初始化重新来 —— 不靠 effect 里 setState 归零。
    switch (selection.kind) {
      case 'builtin':
        return prefs != null ? (
          <BuiltinDetailPane
            key={selection.group}
            group={selection.group}
            data={prefs}
            tiers={tiers}
            onWhitelistSaved={(next) =>
              qc.setQueryData<ToolApprovalPrefsPayload>(
                qk.toolApprovalPrefs(),
                (prev) => prev && { ...prev, sendWhitelist: next }
              )
            }
          />
        ) : null
      case 'connector': {
        const row = connectors.find((c) => c.connector_id === selection.id)
        if (row == null) return null
        return (
          <ConnectorDetailPane
            key={selection.id}
            connector={row}
            catalogEntry={catalogEntries.find((e) => e.connector_id === selection.id) ?? null}
            updateInfo={updateById.get(row.connector_id) ?? null}
            nowMs={list.dataUpdatedAt}
          />
        )
      }
      case 'catalog': {
        const entry = catalogEntries.find((e) => e.connector_id === selection.id)
        if (entry == null) return null
        return (
          <CatalogDetailPane
            key={selection.id}
            entry={entry}
            keyConfigured={keyConfigured}
            onSelectComposio={() => select({ kind: 'composio' })}
          />
        )
      }
      case 'preset': {
        const preset = selfHostedPresets.find((p) => p.connector_id === selection.id)
        if (preset == null) return null
        return (
          <SelfHostedPresetPane
            key={selection.id}
            preset={preset}
            onConnected={(connectorId) => select({ kind: 'connector', id: connectorId })}
          />
        )
      }
      case 'composio':
        return (
          <ComposioAccountPane
            status={keyClearing ? null : (catalog.data?.composio ?? null)}
            connectionCount={connectors.filter((c) => c.source === 'composio').length}
          />
        )
    }
  })()

  // ── 连接器没开、没读到或还在读：没有清单可列，整页只放说明 ─────────────────
  const externalNotice: React.ReactNode =
    view === 'tools' || externalEnabled ? null : flagQuery.isError ? (
      <LoadFailure
        title={t('connectorsConsole.externalOff.loadError')}
        error={flagQuery.error}
        onReload={() => void flagQuery.refetch()}
      />
    ) : flagQuery.isPending ? (
      <div data-testid="external-flag-loading">
        <Loader2 className="size-3.5 shrink-0 animate-spin text-ink-fg-2" />
      </div>
    ) : (
      <ConnectorsOffNotice />
    )

  // ── 左清单 ────────────────────────────────────────────────────────────────
  const externalList: React.ReactNode = (
    <>
      {list.isError ? (
        <div className="px-2 py-1">
          <LoadFailure
            title={t('settings.connectors.loadError')}
            error={list.error}
            onReload={() => void list.refetch()}
          />
        </div>
      ) : list.isPending ? (
        <div className="px-4 py-1" data-testid="external-list-loading">
          <Loader2 className="size-3 shrink-0 animate-spin text-ink-fg-2" />
        </div>
      ) : null}
      {catalog.isError && catalog.data === undefined && !list.isError ? (
        <div className="px-2 py-1">
          <LoadFailure
            title={t('settings.connectors.catalogLoadError')}
            error={catalog.error}
            onReload={() => void catalog.refetch()}
          />
        </div>
      ) : null}
      <div
        role="listbox"
        className="space-y-3 px-2"
        aria-label={t('connectorsConsole.sectionExternal')}
      >
        <MasterGroup title={t('connectorsConsole.groupAdded')} show={connectors.length > 0}>
          {connectors.map((c) => (
            <MasterRow
              key={c.connector_id}
              {...rowProps({ kind: 'connector', id: c.connector_id })}
              right={
                c.is_custom === true ? (
                  <HoverTip
                    text={
                      c.transport === 'stdio' ? 'stdio' : c.transport === 'sse' ? 'SSE' : 'HTTP'
                    }
                    side="left"
                    portal
                  >
                    <span className="text-aux text-ink-fg-2">
                      {t(
                        c.transport === 'stdio'
                          ? 'settings.connectors.custom.rowLocal'
                          : 'settings.connectors.custom.rowRemote'
                      )}
                    </span>
                  </HoverTip>
                ) : (
                  <span className="text-aux text-ink-fg-2">
                    {c.source === 'composio'
                      ? t('settings.connectors.viaComposio')
                      : c.source === 'managed_local'
                        ? t('settings.connectors.viaManagedLocal')
                        : t('settings.connectors.viaDirect')}
                  </span>
                )
              }
            >
              <StatusDot status={c.status} />
              <span className="min-w-0 flex-1 truncate">{c.display_name}</span>
              {updateById.get(c.connector_id)?.updateAvailable ? (
                <HoverTip text={t('connectorsConsole.updates.badge')} portal className="shrink-0">
                  <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-warn" />
                  <span className="sr-only">{t('connectorsConsole.updates.badge')}</span>
                </HoverTip>
              ) : null}
            </MasterRow>
          ))}
        </MasterGroup>
        <MasterGroup
          title={t('connectorsConsole.groupAvailable')}
          show={unconfiguredEntries.length + unconfiguredPresets.length > 0}
        >
          {unconfiguredEntries.map((entry) => (
            <MasterRow
              key={entry.connector_id}
              {...rowProps({ kind: 'catalog', id: entry.connector_id })}
              right={
                <span className="text-aux text-ink-fg-2">{t('settings.connectors.connect')}</span>
              }
            >
              <CatalogLogo entry={entry} size="sm" />
              <span className="min-w-0 flex-1 truncate">{entry.display_name}</span>
              <span className="sr-only">
                {resolveCatalogTrack(entry) === 'composio'
                  ? t('settings.connectors.viaComposio')
                  : resolveCatalogTrack(entry) === 'managed_local'
                    ? t('settings.connectors.viaManagedLocal')
                    : t('settings.connectors.viaDirect')}
              </span>
            </MasterRow>
          ))}
          {unconfiguredPresets.map((preset) => (
            <MasterRow
              key={preset.connector_id}
              {...rowProps({ kind: 'preset', id: preset.connector_id })}
              right={
                <span className="text-aux text-ink-fg-2">{t('settings.connectors.connect')}</span>
              }
            >
              <CatalogLogo entry={preset} size="sm" />
              <span className="min-w-0 flex-1 truncate">{preset.display_name}</span>
            </MasterRow>
          ))}
        </MasterGroup>
        <MasterRow
          {...rowProps({ kind: 'composio' })}
          right={
            keyConfigured ? (
              <Check className="size-3.5 text-ink-fg-2" aria-hidden="true" />
            ) : undefined
          }
        >
          <span aria-hidden="true" className="mx-1 size-1.5 shrink-0 rounded-full bg-ink-fg-3" />
          <span className="min-w-0 flex-1 truncate">{t('connectorsConsole.composioAccount')}</span>
        </MasterRow>
      </div>
      {catalog.isFetching && !catalog.data ? (
        <div className="flex items-center gap-2 px-4 py-1 text-aux text-ink-fg-2">
          <Loader2 className="size-3 shrink-0 animate-spin" />
          {t('settings.connectors.loading')}
        </div>
      ) : null}
      {!isWeb && (
        <div className="px-2">
          <Button
            variant="ghost"
            onClick={() => setCustomDialogOpen(true)}
            className="mt-1.5 w-full justify-start px-2 font-normal text-ink-fg-2 [&_svg]:size-3.5"
          >
            <PlusIcon size={14} className="shrink-0" />
            <span className="truncate">{t('connectorsConsole.addCustomMcp')}</span>
          </Button>
        </div>
      )}
    </>
  )

  const builtinList: React.ReactNode = (
    <>
      {prefsQuery.isPending || prefsError != null ? (
        <div className="px-4 py-1">
          {prefsError != null ? (
            <LoadFailure
              title={t('settings.ai.toolPrefs.loadError')}
              error={prefsError}
              onReload={() => void prefsQuery.refetch()}
            />
          ) : (
            <Loader2 className="size-3 shrink-0 animate-spin text-ink-fg-2" />
          )}
        </div>
      ) : null}
      <div
        role="listbox"
        className="space-y-px px-2"
        aria-label={t('connectorsConsole.sectionBuiltin')}
      >
        {builtinGroups.map(({ group, count }) => (
          <MasterRow
            key={group}
            {...rowProps({ kind: 'builtin', group })}
            right={<span className="text-aux tabular-nums text-ink-fg-2">{count}</span>}
          >
            <span className="min-w-0 flex-1 truncate">
              {t(`settings.ai.toolPrefs.group.${group}`)}
            </span>
          </MasterRow>
        ))}
      </div>
    </>
  )

  const actions = (
    <>
      {externalEnabled && api.connector.checkUpdates != null && (
        <>
          {updatesCount > 0 && (
            <StatusText tone="warn" className="shrink-0">
              {t('connectorsConsole.updates.availableCount', { count: updatesCount })}
            </StatusText>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            pending={checkingUpdates}
            pendingLabel={t('connectorsConsole.updates.checking')}
            onClick={() => void handleCheckUpdates()}
            className="shrink-0 text-ink-fg-2"
          >
            <RefreshCwIcon size={14} />
            {t('connectorsConsole.updates.checkButton')}
          </Button>
        </>
      )}
      {!outerCollapsed && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => useNavShell.getState().setCollapsed('settings', true)}
          className="shrink-0 text-ink-fg-2"
        >
          {t('settings.connectorsTab.expandWorkspace')}
        </Button>
      )}
      {externalNotice === null ? (
        <HoverTip asChild text={t('settings.connectorsTab.toggleMasterAria')}>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setCollapsedMaster((prev) => !prev)}
            aria-label={t('settings.connectorsTab.toggleMasterAria')}
            className="size-7 shrink-0 px-0 text-ink-fg-2"
          >
            {collapsedMaster ? <PanelLeftOpenIcon size={14} /> : <PanelLeftCloseIcon size={14} />}
          </Button>
        </HoverTip>
      ) : null}
      {view === 'tools' && prefs != null ? (
        <OverflowMenu
          label={t('settings.ai.toolPrefs.listActions')}
          items={[
            {
              kind: 'action',
              id: 'reset-builtin',
              label: t('settings.ai.toolPrefs.reset'),
              disabled: tiers.replacing,
              onSelect: handleResetBuiltin
            }
          ]}
        />
      ) : null}
    </>
  )

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        page={`connectors/${view}`}
        actions={actions}
        className="shrink-0 border-b border-[var(--hairline)] px-6 pb-4 pt-2"
      />

      {externalNotice !== null ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4 scrollbar-thin">
          <div className="max-w-[720px]">{externalNotice}</div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          {/* 左栏 master —— 桌面窄宽默认收窄至 w-48 xl:w-56，且可折叠避免四栏挤压。 */}
          {!collapsedMaster && (
            <aside
              aria-label={t(settingsPageTitleKey(`connectors/${view}`))}
              onKeyDown={moveSelection}
              className="w-48 xl:w-56 shrink-0 overflow-y-auto border-r border-[var(--hairline)] py-2 scrollbar-thin"
            >
              {view === 'tools' ? builtinList : externalList}
            </aside>
          )}

          {/* 右栏 detail */}
          <section className="min-w-0 flex-1 overflow-y-auto px-6 py-5 scrollbar-thin">
            <div className="mx-auto max-w-[720px]">{detail}</div>
          </section>
        </div>
      )}
      <CustomMcpDialog
        open={customDialogOpen}
        onOpenChange={setCustomDialogOpen}
        onSaved={(connectorId) => select({ kind: 'connector', id: connectorId })}
      />
    </div>
  )
}
