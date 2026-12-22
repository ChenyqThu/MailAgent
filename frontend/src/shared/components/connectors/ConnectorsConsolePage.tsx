// Connectors 配置台（08-06 先独立页，Lane A1 撤回后承载在 Settings → Connectors tab）。
//
// 把原来散在 设置→AI 的两个区 ——「工具审批档」（33 项，以 BUILTIN_TOOL_POLICIES 为准）
// 与「外部连接（MCP）」（connector 连接 / 授权 / per-tool auto/ask/off）—— 合并成一个
// 左右两栏 master-detail 的独立页：
//
//   左栏（master）
//     内置工具  —— 按 tool_prefs.py 的功能域分组（邮件操作 / 草稿 / 联网 / 日历 / …），
//                  行 = 域名 + 工具数；分组顺序跟 wire 负载走（Python TOOL_PREF_GROUPS）。
//     外部连接  —— 已连行（状态点 + 轨道标识）+ 未连目录项（「连接」链接）+ Composio 账户。
//                  🔴 flag（connectorToolsEnabled）不是 true 时零 /api/connector 请求（旧
//                  ConnectorsSection 的门控语义原样保留），这一段只说明现状：关着给开关，
//                  读不到给重新加载，加载中占位。
//
//   右栏（detail）= 选中项的配置面，见 BuiltinDetailPane / ConnectorDetailPane /
//   CatalogDetailPane / ComposioAccountPane。
//
// 深链：`/settings?tab=connectors&item=builtin:<group>|connector:<id>|catalog:<id>|composio|external`。
// 旧 `/connectors?item=...` 在 router-instance.tsx 保留 redirect。
// `catalog:<id>` 在该家已配置后自动归一成 `connector:<id>`（目录连接发起后行由授权流建出，
// 选中项跟着数据走，轮询由 connector detail 接手）。
//
// 🔴 设置→AI 里原来那两个区已降级成指向本 tab 的深链 —— 同一份数据只有这一个可写面。

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertCircle,
  Check,
  KeyRound,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw
} from 'lucide-react'

import { useMailApi } from '@shared/hooks/useMailApi'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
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
import { fetchConnectorToolsEnabled } from '@shared/components/settings/custom-ai/shared'
import { EnvField } from '@shared/components/settings/parts/EnvField'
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
      <p className="px-4 py-1 text-aux text-ink-fg-2">{t('connectorsConsole.externalOff.body')}</p>
      <EnvField
        envKey="MAILAGENT_MCP_CONNECTORS"
        control="toggle"
        defaultOn
        hotReload
        label={t('connectorsConsole.externalOff.toggle')}
        helper={t('connectorsConsole.externalOff.helper')}
        className="px-4 py-2"
      />
    </div>
  )
}

function SectionHeader({ children }: { children: React.ReactNode }): React.ReactElement {
  // 英文保持等宽小号大写；中文换成正文字体（11px 等宽字放中文发虚）。
  const labelClass = useCjkMonoSwap(
    'font-mono text-micro uppercase tracking-[0.08em]',
    'text-aux font-medium'
  )
  return <h2 className={cn('px-2 pb-1 pt-3 text-ink-fg-2', labelClass)}>{children}</h2>
}

/** ↑ / ↓ / Home / End 在左栏的行之间移动并选中，跨「内置工具」和「外部连接」两段。 */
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

/** 已连行的状态点：connected 绿勾 / error 红色感叹号 / needs_reauth 钥匙 / 其余灰点。
 *  出问题的两种带悬停说明和读屏文字，不用点开也分得清是去重新授权还是去排查。 */
function StatusDot({ status }: { status: ConnectorSummary['status'] }): React.ReactElement {
  const { t } = useTranslation()
  if (status === 'connected') {
    return <Check className="size-3.5 shrink-0 text-ok" aria-hidden="true" />
  }
  if (status === 'error' || status === 'needs_reauth') {
    const label = t(STATUS_LABEL_KEYS[status])
    const Icon = status === 'error' ? AlertCircle : KeyRound
    return (
      <HoverTip text={label} side="right" portal className="shrink-0">
        <Icon className="size-3.5 shrink-0 text-fail" aria-hidden="true" />
        <span className="sr-only">{label}</span>
      </HoverTip>
    )
  }
  return <span aria-hidden="true" className="mx-1 size-1.5 shrink-0 rounded-full bg-ink-fg-3" />
}

export function ConnectorsConsolePage(): React.ReactElement {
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

  // ── 外部连接：flag 不是 true（关着 / 加载中 / 读不到）→ 零 /api/connector 请求，
  //    左栏只说明现状：关着给开关，读不到给重新加载，加载中占位。
  const flagQuery = useQuery<boolean>({
    queryKey: qk.chat.config('connectorToolsEnabled'),
    queryFn: fetchConnectorToolsEnabled,
    staleTime: 30_000,
    retry: false
  })
  const externalEnabled = flagQuery.data === true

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

  // 归一：模糊落点（external）与失效落点（已被配置的 catalog 项 / 已删除的行）收敛到可渲染项。
  const selection: ConsoleSelection | null = React.useMemo(() => {
    const fallbackBuiltin: ConsoleSelection | null =
      builtinGroups.length > 0 ? { kind: 'builtin', group: builtinGroups[0].group } : null
    const fallbackExternal: ConsoleSelection | null = !externalEnabled
      ? null
      : connectors.length > 0
        ? { kind: 'connector', id: connectors[0].connector_id }
        : unconfiguredEntries.length > 0
          ? { kind: 'catalog', id: unconfiguredEntries[0].connector_id }
          : unconfiguredPresets.length > 0
            ? { kind: 'preset', id: unconfiguredPresets[0].connector_id }
            : { kind: 'composio' }
    const sel = rawSelection
    if (sel == null) return fallbackBuiltin ?? fallbackExternal
    switch (sel.kind) {
      case 'external-root':
        return fallbackExternal ?? fallbackBuiltin
      case 'builtin':
        return builtinGroups.some((g) => g.group === sel.group)
          ? sel
          : (fallbackBuiltin ?? fallbackExternal)
      case 'connector': {
        if (!externalEnabled) return fallbackBuiltin
        if (connectors.some((c) => c.connector_id === sel.id)) return sel
        // 行没了（断开 + 清除配置，含「切换轨道」路径）→ 落到同 id 的目录条目：用户下一步
        // 正是要从目录按出厂轨重连，掉回默认选中会把他丢在别处。
        if (catalogEntries.some((e) => e.connector_id === sel.id)) {
          return { kind: 'catalog', id: sel.id }
        }
        if (selfHostedPresets.some((p) => p.connector_id === sel.id)) {
          return { kind: 'preset', id: sel.id }
        }
        return fallbackExternal ?? fallbackBuiltin
      }
      case 'catalog': {
        if (!externalEnabled) return fallbackBuiltin
        // 已配置 → 归一成 connector detail（连接发起后行由授权流建出来，轮询由它接手）。
        if (connectors.some((c) => c.connector_id === sel.id)) {
          return { kind: 'connector', id: sel.id }
        }
        return catalogEntries.some((e) => e.connector_id === sel.id)
          ? sel
          : (fallbackExternal ?? fallbackBuiltin)
      }
      case 'preset': {
        if (!externalEnabled) return fallbackBuiltin
        if (connectors.some((c) => c.connector_id === sel.id)) {
          return { kind: 'connector', id: sel.id }
        }
        return selfHostedPresets.some((p) => p.connector_id === sel.id)
          ? sel
          : (fallbackExternal ?? fallbackBuiltin)
      }
      case 'composio':
        return externalEnabled ? sel : fallbackBuiltin
    }
  }, [
    rawSelection,
    builtinGroups,
    connectors,
    catalogEntries,
    unconfiguredEntries,
    selfHostedPresets,
    unconfiguredPresets,
    externalEnabled
  ])

  const select = React.useCallback(
    (next: ConsoleSelection): void => {
      setRawSelection(next)
      void navigate({
        to: '/settings',
        search: (prev) => ({
          ...prev,
          tab: 'connectors' as const,
          item: selectionToItemParam(next)
        }),
        replace: true
      })
    },
    [navigate]
  )

  // 选中项不在左栏里时（例如目录刚标成「已配置」、行还没拉到），Tab 停在第一行。
  const rowKeys = [
    ...builtinGroups.map(({ group }) => selectionToItemParam({ kind: 'builtin', group })),
    ...(externalEnabled
      ? [
          ...connectors.map((c) => `connector:${c.connector_id}`),
          ...unconfiguredEntries.map((e) => `catalog:${e.connector_id}`),
          ...unconfiguredPresets.map((p) => `preset:${p.connector_id}`),
          'composio'
        ]
      : [])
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

  // ── 左栏外部连接段 ────────────────────────────────────────────────────────
  const externalSection: React.ReactNode = !externalEnabled ? (
    <>
      <SectionHeader>{t('connectorsConsole.sectionExternal')}</SectionHeader>
      {flagQuery.isError ? (
        <div className="px-4 py-1">
          <LoadFailure
            title={t('connectorsConsole.externalOff.loadError')}
            error={flagQuery.error}
            onReload={() => void flagQuery.refetch()}
          />
        </div>
      ) : flagQuery.isPending ? (
        <div className="px-4 py-1" data-testid="external-flag-loading">
          <Loader2 className="size-3 shrink-0 animate-spin text-ink-fg-3" />
        </div>
      ) : (
        <ConnectorsOffNotice />
      )}
    </>
  ) : (
    <>
      <SectionHeader>{t('connectorsConsole.sectionExternal')}</SectionHeader>
      {list.isError ? (
        <div className="px-4 py-1">
          <LoadFailure
            title={t('settings.connectors.loadError')}
            error={list.error}
            onReload={() => void list.refetch()}
          />
        </div>
      ) : list.isPending ? (
        <div className="px-4 py-1" data-testid="external-list-loading">
          <Loader2 className="size-3 shrink-0 animate-spin text-ink-fg-3" />
        </div>
      ) : null}
      {catalog.isError && catalog.data === undefined && !list.isError ? (
        <div className="px-4 py-1">
          <LoadFailure
            title={t('settings.connectors.catalogLoadError')}
            error={catalog.error}
            onReload={() => void catalog.refetch()}
          />
        </div>
      ) : null}
      <div
        role="listbox"
        className="space-y-px px-2"
        aria-label={t('connectorsConsole.sectionExternal')}
      >
        {connectors.map((c) => (
          <MasterRow
            key={c.connector_id}
            {...rowProps({ kind: 'connector', id: c.connector_id })}
            right={
              c.is_custom === true ? (
                <HoverTip
                  text={c.transport === 'stdio' ? 'stdio' : c.transport === 'sse' ? 'SSE' : 'HTTP'}
                  side="left"
                  portal
                >
                  <span className="text-aux text-ink-fg-3">
                    {t(
                      c.transport === 'stdio'
                        ? 'settings.connectors.custom.rowLocal'
                        : 'settings.connectors.custom.rowRemote'
                    )}
                  </span>
                </HoverTip>
              ) : (
                <span className="text-aux text-ink-fg-3">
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
              <span
                className="size-1.5 shrink-0 rounded-full bg-warn"
                title={t('connectorsConsole.updates.badge')}
                aria-label={t('connectorsConsole.updates.badge')}
              />
            ) : null}
          </MasterRow>
        ))}
        {unconfiguredEntries.map((entry) => (
          <MasterRow
            key={entry.connector_id}
            {...rowProps({ kind: 'catalog', id: entry.connector_id })}
            right={<span className="text-aux text-coral">{t('settings.connectors.connect')}</span>}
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
            right={<span className="text-aux text-coral">{t('settings.connectors.connect')}</span>}
          >
            <CatalogLogo entry={preset} size="sm" />
            <span className="min-w-0 flex-1 truncate">{preset.display_name}</span>
          </MasterRow>
        ))}
        <MasterRow
          {...rowProps({ kind: 'composio' })}
          right={
            keyConfigured ? <Check className="size-3.5 text-ok" aria-hidden="true" /> : undefined
          }
        >
          <span aria-hidden="true" className="mx-1 size-1.5 shrink-0 rounded-full bg-ink-fg-3" />
          <span className="min-w-0 flex-1 truncate">{t('connectorsConsole.composioAccount')}</span>
        </MasterRow>
      </div>
      {catalog.isFetching && !catalog.data ? (
        <div className="flex items-center gap-2 px-4 py-1 text-aux text-ink-fg-3">
          <Loader2 className="size-3 shrink-0 animate-spin" />
          {t('settings.connectors.loading')}
        </div>
      ) : null}
      {!isWeb && (
        <div className="px-2">
          <button
            type="button"
            onClick={() => setCustomDialogOpen(true)}
            className="mt-1.5 flex w-full items-center gap-2 rounded-[var(--r-ctl)] border border-dashed border-ink-border px-2 py-1.5 text-aux text-ink-fg-2 transition-colors duration-fast hover:border-coral/50 hover:text-coral"
          >
            <Plus className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{t('connectorsConsole.addCustomMcp')}</span>
          </button>
        </div>
      )}
    </>
  )

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 页头 —— 高度 41 与 sidebar app-nav-header 共线（各页页头同款约束）。 */}
      <div
        className="flex shrink-0 items-center justify-between gap-3 px-[18px]"
        style={{ height: 41, borderBottom: '1px solid var(--hairline)' }}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <HoverTip asChild text={t('settings.connectorsTab.toggleMasterAria')}>
            <button
              type="button"
              onClick={() => setCollapsedMaster((prev) => !prev)}
              aria-label={t('settings.connectorsTab.toggleMasterAria')}
              className="inline-flex size-6 shrink-0 items-center justify-center rounded text-ink-fg-2 transition-colors hover:bg-ink-3 hover:text-ink-fg"
            >
              {collapsedMaster ? (
                <PanelLeftOpen className="size-3.5" aria-hidden="true" />
              ) : (
                <PanelLeftClose className="size-3.5" aria-hidden="true" />
              )}
            </button>
          </HoverTip>
          <h1 className="shrink-0 text-body font-semibold text-ink-fg">
            {t('connectorsConsole.title')}
          </h1>
          <span className="truncate text-aux text-ink-fg-2">{t('connectorsConsole.subtitle')}</span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {externalEnabled && api.connector.checkUpdates != null && (
            <>
              {updatesCount > 0 && (
                <span className="inline-flex items-center rounded-full border border-warn/40 bg-warn/10 px-2 py-0.5 text-aux text-warn">
                  {t('connectorsConsole.updates.availableCount', { count: updatesCount })}
                </span>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={checkingUpdates}
                onClick={() => void handleCheckUpdates()}
                className="shrink-0 text-aux text-ink-fg-2 hover:text-ink-fg"
              >
                {checkingUpdates ? (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="mr-1.5 size-3.5" />
                )}
                {checkingUpdates
                  ? t('connectorsConsole.updates.checking')
                  : t('connectorsConsole.updates.checkButton')}
              </Button>
            </>
          )}
          {!outerCollapsed && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => useNavShell.getState().setCollapsed('settings', true)}
              className="shrink-0 text-aux text-ink-fg-2 hover:text-ink-fg"
            >
              {t('settings.connectorsTab.expandWorkspace')}
            </Button>
          )}
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        {/* 左栏 master —— 桌面窄宽默认收窄至 w-48 xl:w-56，且可折叠避免四栏挤压。 */}
        {!collapsedMaster && (
          <aside
            aria-label={t('connectorsConsole.title')}
            onKeyDown={moveSelection}
            className="w-48 xl:w-56 shrink-0 overflow-y-auto border-r border-[var(--hairline)] py-2 scrollbar-thin"
          >
            <div className="flex items-end justify-between gap-1 pr-2">
              <SectionHeader>{t('connectorsConsole.sectionBuiltin')}</SectionHeader>
              {prefs != null ? (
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
            </div>
            {prefsQuery.isPending || prefsError != null ? (
              <div className="px-4 py-1">
                {prefsError != null ? (
                  <LoadFailure
                    title={t('settings.ai.toolPrefs.loadError')}
                    error={prefsError}
                    onReload={() => void prefsQuery.refetch()}
                  />
                ) : (
                  <Loader2 className="size-3 shrink-0 animate-spin text-ink-fg-3" />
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
                  right={
                    <span className="font-mono text-micro tabular-nums text-ink-fg-3">{count}</span>
                  }
                >
                  <span className="min-w-0 flex-1 truncate">
                    {t(`settings.ai.toolPrefs.group.${group}`)}
                  </span>
                </MasterRow>
              ))}
            </div>
            {externalSection}
          </aside>
        )}

        {/* 右栏 detail */}
        <section className="min-w-0 flex-1 overflow-y-auto px-6 py-5 scrollbar-thin">
          <div className="mx-auto max-w-[720px]">{detail}</div>
        </section>
      </div>
      <CustomMcpDialog
        open={customDialogOpen}
        onOpenChange={setCustomDialogOpen}
        onSaved={(connectorId) => select({ kind: 'connector', id: connectorId })}
      />
    </div>
  )
}
