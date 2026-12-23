import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type {
  AgentRunToolOptions,
  ChatOpennessFlags,
  ConnectorToolSummary,
  CustomAgentComputerUseGrant
} from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import { qk } from '@shared/lib/queryKeys'
import {
  CUSTOM_AGENT_CAPABILITY_TOOL_SETS,
  CUSTOM_AGENT_CAPABILITY_TIERS,
  applyCustomAgentCapabilityPatch,
  deriveCustomAgentCapabilities,
  type CustomAgentCapabilityPatch
} from '@shared/lib/customAgentCapabilities'
import { cn } from '@shared/lib/cn'
import { formatList } from '@shared/lib/formatList'
import { groupToolOptions } from '../toolGroups'
import {
  deriveHeadlessMode,
  type ConnectorGrantMap,
  type ConnectorGrantValue,
  type ConnectorToolGrantMap,
  type SessionsGrant,
  type WebGrant
} from './shared'
import { AdvancedDisclosure } from '@shared/components/settings/parts/AdvancedDisclosure'
import { FieldError } from '@shared/components/settings/parts/FieldError'
import { Row } from '@shared/components/settings/parts/Row'
import { SettingSelect } from '@shared/components/settings/parts/SettingSelect'
import { Button } from '@shared/components/ui/button'
import { Input } from '@shared/components/ui/input'
import { CheckItem, Fold } from '../settings/controls'
import { DangerBlock } from './DangerBlock'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { TechnicalDetails } from '../TechnicalDetails'

const CALENDAR_READ_TOOL_SET = new Set<string>(CUSTOM_AGENT_CAPABILITY_TOOL_SETS.calendar.read)
const CALENDAR_WRITE_TOOLS = CUSTOM_AGENT_CAPABILITY_TOOL_SETS.calendar.write.filter(
  (tool) => !CALENDAR_READ_TOOL_SET.has(tool)
)

// ---------------------------------------------------------------------------
// MCP connector PR4 T3 — 「外部服务」的档位模型。
//
// UI 三档（off/read/write）是**展示折叠**，不是存储值域：服务端 grant 值域为
// read|write|update（rank read<write<update，见 tests/config/test_connector_contract_parity）。
// display 向上取整（'write' 与 'update' 都显示「可写」，未知防御值也归「可写」——绝不低报
// 权限，同 deriveToolTier 的教训）；写入 canonical（点「可写」恒写 'update' 天花板）。
// 🔴 no-op 闸在 setConnectorTier：目标档 == 当前显示档不写 state —— 否则存量 'write' 会被
// 点一下就无声升成 'update'（PR3 抓过的同类静默改写）。
// ---------------------------------------------------------------------------

type ConnectorDisplayTier = 'off' | 'read' | 'write'
const CONNECTOR_DISPLAY_TIERS: readonly ConnectorDisplayTier[] = ['off', 'read', 'write']

function displayConnectorTier(value: ConnectorGrantValue | undefined): ConnectorDisplayTier {
  if (value === undefined) return 'off'
  if (value === 'read') return 'read'
  // 'write' | 'update' |（防御）未知值 → 可写：向上取整，绝不把已授的写权限显示成更低档。
  return 'write'
}

/** 每个服务一行 = 已连接的 connector ∪ 已配 grant 的 connector（后者哪怕已断开/registry 已消失也
 *  必须可见可改 —— 静默丢 grant 正是这里要防的 bug 类）。 */
export interface ConnectorCardOption {
  id: string
  label: string
  status: string
}

/** 下拉里「只开了这一档的一部分」那一项，不是真的档位。 */
const PARTIAL = 'partial'

/** 一项能力一行：标题、说明和提醒在左，右侧下拉选档。选到某一档才需要的内容放 children。 */
function CapabilityRow<T extends string>({
  title,
  description,
  notes,
  tiers,
  value,
  tierLabel,
  partialHint,
  disabled,
  onChange,
  children
}: {
  title: string
  description: string
  notes?: React.ReactNode
  tiers: readonly T[]
  value: T
  tierLabel: (tier: T) => string
  /** 有值 = 实际启用的工具只是这一档的一部分。档位向上取整（deriveToolTier），显示的是权限
   *  上限；不标出来会读成「正好是这一档」。选同名的完整档就把缺的工具补齐。 */
  partialHint?: string
  disabled?: boolean
  onChange: (tier: T) => void
  children?: React.ReactNode
}): React.ReactElement {
  const { t } = useTranslation()
  const options = tiers.flatMap((tier) => [
    { value: tier as string, label: tierLabel(tier) },
    ...(partialHint && tier === value
      ? [
          {
            value: PARTIAL,
            label: t('agents.custom.capabilityCards.partialTier', { tier: tierLabel(tier) })
          }
        ]
      : [])
  ])
  return (
    <div>
      <Row
        label={title}
        tip={partialHint}
        helper={
          <>
            <span className="block">{description}</span>
            {notes}
          </>
        }
      >
        <SettingSelect
          value={partialHint ? PARTIAL : value}
          options={options}
          ariaLabel={title}
          disabled={disabled}
          onChange={(next) => onChange(next as T)}
        />
      </Row>
      {children && <div className="pb-3">{children}</div>}
    </div>
  )
}

function Guidance({
  children,
  danger = false
}: {
  children: React.ReactNode
  danger?: boolean
}): React.ReactElement {
  return <span className={cn('block', danger && 'text-fail')}>{children}</span>
}

function ConnectorToolAllowlistPanel({
  connectorId,
  ceiling,
  selectedTools,
  onSelectTools
}: {
  connectorId: string
  ceiling: ConnectorGrantValue
  selectedTools: string[] | undefined
  onSelectTools: (next: string[] | undefined) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const q = useQuery({
    queryKey: qk.connectorTools(connectorId),
    queryFn: () => api.connector.tools(connectorId),
    staleTime: 30_000,
    retry: false
  })
  const rows: ConnectorToolSummary[] = (q.data ?? []).filter((row) => !row.orphan)
  const ceilingAllows = (tool: ConnectorToolSummary): boolean =>
    ceiling !== 'read' || tool.crud_type === 'read'
  const withinCeilingNames = rows.filter(ceilingAllows).map((row) => row.name)

  if (q.isLoading) {
    return (
      <p className="text-aux text-ink-fg-2">
        {t('agents.custom.capabilityCards.connectors.toolsLoading')}
      </p>
    )
  }
  if (q.isError) {
    return (
      <div className="flex items-center gap-2 text-aux text-ink-fg-2">
        {t('agents.custom.capabilityCards.connectors.toolsLoadError')}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          pending={q.isFetching}
          onClick={() => void q.refetch()}
        >
          {t('common.reload')}
        </Button>
      </div>
    )
  }
  if (rows.length === 0) {
    return (
      <p className="text-aux text-ink-fg-2">
        {t('agents.custom.capabilityCards.connectors.toolsEmpty')}
      </p>
    )
  }

  const toggleTool = (toolName: string): void => {
    const base = selectedTools ?? withinCeilingNames
    const exists = base.includes(toolName)
    const next = exists ? base.filter((n) => n !== toolName) : [...base, toolName]
    onSelectTools(next)
  }

  return (
    <>
      <div className="mb-1.5 flex min-h-7 items-center justify-between gap-2 text-aux text-ink-fg-2">
        {selectedTools === undefined
          ? t('agents.custom.capabilityCards.connectors.allToolsActive')
          : t('agents.custom.capabilityCards.connectors.selectedToolsCount', {
              count: selectedTools.length,
              total: withinCeilingNames.length
            })}
        {selectedTools !== undefined && (
          <Button type="button" variant="ghost" size="sm" onClick={() => onSelectTools(undefined)}>
            {t('agents.custom.capabilityCards.connectors.resetTools')}
          </Button>
        )}
      </div>
      <div className={TOOL_GRID}>
        {rows.map((tool) => {
          const allowed = ceilingAllows(tool)
          return (
            <HoverTip key={tool.name} text={tool.description || tool.name} multiline>
              <CheckItem
                checked={
                  allowed && (selectedTools === undefined || selectedTools.includes(tool.name))
                }
                disabled={!allowed}
                onChange={() => toggleTool(tool.name)}
              >
                <span className="min-w-0 break-all font-mono text-meta">{tool.name}</span>
              </CheckItem>
            </HoverTip>
          )
        })}
      </div>
    </>
  )
}

/** 逐个工具的勾选列表，两列，窄了排一列。 */
const TOOL_GRID = 'grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2'

export function CapabilityCards({
  selectedTools,
  onSelectedToolsChange,
  grantWeb,
  onGrantWebChange,
  grantExec,
  onGrantExecChange,
  grantSessions,
  onGrantSessionsChange,
  agentTitle,
  triggerKind,
  flags,
  toolOptions,
  toolsLoad,
  connectorOptions,
  grantConnectors,
  onGrantConnectorsChange,
  grantConnectorTools,
  onGrantConnectorToolsChange,
  grantComputerUse,
  onGrantComputerUseChange,
  computerUseScope,
  summary = false
}: {
  selectedTools: string[]
  onSelectedToolsChange: React.Dispatch<React.SetStateAction<string[]>>
  grantWeb: WebGrant
  onGrantWebChange: (next: WebGrant) => void
  grantExec: boolean
  onGrantExecChange: (next: boolean) => void
  /** task 09-02 — 会话读取半径（own = 只读自己的历史 / all = 读全部 agent 的历史）。 */
  grantSessions: SessionsGrant
  onGrantSessionsChange: (next: SessionsGrant) => void
  agentTitle: string
  triggerKind: string | null
  flags: ChatOpennessFlags
  toolOptions: AgentRunToolOptions
  /** 工具清单的读取状态：读失败时在能力区说明并给「重新加载」。清单没读到时说明保存会怎样，
   *  新建（`summary`）和编辑各一句：新建用默认工具，编辑不改已有配置。 */
  toolsLoad?: { loading: boolean; error: unknown; onReload: () => void }
  connectorOptions: ConnectorCardOption[]
  /** 🔴 服务端原始值（含 'write'）——展示层折叠成三档，但这份 map 必须无损往返。 */
  grantConnectors: ConnectorGrantMap
  onGrantConnectorsChange: (next: ConnectorGrantMap) => void
  grantConnectorTools?: ConnectorToolGrantMap
  onGrantConnectorToolsChange?: (next: ConnectorToolGrantMap) => void
  grantComputerUse?: CustomAgentComputerUseGrant | null
  onGrantComputerUseChange?: (next: CustomAgentComputerUseGrant | null) => void
  /** 域名 / 应用范围没通过校验时的错误，以及供滚动定位的 id。 */
  computerUseScope?: { id: string; error: string | undefined }
  /** 在最上面用一句话说它现在能做什么（新建时用）。 */
  summary?: boolean
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const [execConfirming, setExecConfirming] = useState(false)
  const [cuDomainsDraft, setCuDomainsDraft] = useState<string | null>(null)
  const [cuAppsDraft, setCuAppsDraft] = useState<string | null>(null)
  const toolsDisabled = toolOptions.tools.length === 0
  const webDisabled = flags.webToolsEnabled === false
  const execDisabled = flags.execToolsEnabled === false
  const connectorsDisabled = flags.connectorToolsEnabled === false
  const untrustedTrigger = deriveHeadlessMode(triggerKind) === 'untrusted_trigger'
  const derived = useMemo(
    () =>
      deriveCustomAgentCapabilities({
        allowedTools: selectedTools,
        grantWeb,
        grantExec,
        grantSessions
      }),
    [selectedTools, grantWeb, grantExec, grantSessions]
  )

  const capabilityTitle = (id: string): string => t(`agents.custom.capabilityCards.${id}.title`)
  const tierText = (id: string, tier: string): string =>
    t('agents.custom.capabilityCards.summaryItem', {
      name: capabilityTitle(id),
      tier: t(`agents.custom.capabilityCards.${id}.tier.${tier}`)
    })
  const summaryItems = [
    tierText('email', derived.profile.email),
    ...(derived.profile.calendar !== 'off' ? [tierText('calendar', derived.profile.calendar)] : []),
    ...(derived.profile.knowledge !== 'off' ? [capabilityTitle('knowledge')] : []),
    tierText('sessions', derived.profile.sessions),
    tierText('reports', derived.profile.reports),
    ...(derived.profile.library !== 'off' ? [tierText('library', derived.profile.library)] : []),
    ...(grantWeb !== 'off' ? [tierText('web', grantWeb)] : []),
    ...(grantExec ? [capabilityTitle('files')] : []),
    ...(Object.keys(grantConnectors).length > 0 ? [capabilityTitle('connectors')] : []),
    ...(grantComputerUse?.enabled ? [capabilityTitle('computerUse')] : [])
  ]

  const update = (patch: CustomAgentCapabilityPatch): void => {
    if (
      patch.email !== undefined ||
      patch.calendar !== undefined ||
      patch.knowledge !== undefined ||
      patch.reports !== undefined ||
      patch.library !== undefined
    ) {
      onSelectedToolsChange(
        (currentTools) =>
          applyCustomAgentCapabilityPatch(
            { allowedTools: currentTools, grantWeb, grantExec, grantSessions },
            patch
          ).allowedTools
      )
    }
    if (patch.web !== undefined && patch.web !== grantWeb) onGrantWebChange(patch.web)
    if (patch.sessions !== undefined && patch.sessions !== grantSessions) {
      onGrantSessionsChange(patch.sessions)
    }
    if (patch.files !== undefined && (patch.files === 'on') !== grantExec) {
      onGrantExecChange(patch.files === 'on')
    }
  }

  // 外部服务的行：已连接的 connector（按 options 序）∪ 已配 grant 但不在前者的 id（断开/
  // registry 已消失的行标「未连接」仍可见可改）。
  const connectorRows: Array<{ id: string; label: string; connected: boolean }> = []
  {
    const seen = new Set<string>()
    for (const opt of connectorOptions) {
      const connected = opt.status === 'connected'
      if (!connected && grantConnectors[opt.id] === undefined) continue
      seen.add(opt.id)
      connectorRows.push({ id: opt.id, label: opt.label, connected })
    }
    for (const id of Object.keys(grantConnectors)) {
      if (!seen.has(id)) connectorRows.push({ id, label: id, connected: false })
    }
  }
  // danger 判据用**展示档**（'write'/'update'/未知都算可写）——与显示口径一致，不低报。
  const connectorWriteActive = Object.values(grantConnectors).some(
    (value) => displayConnectorTier(value) === 'write'
  )

  const setConnectorTier = (id: string, tier: ConnectorDisplayTier): void => {
    // 🔴 no-op 闸：目标档 == 当前显示档不写 state。少了它，存量 'write'（显示「可写」）被
    // 再点一下「可写」就会走 canonical 写入变成 'update' —— 静默升权。
    if (tier === displayConnectorTier(grantConnectors[id])) return
    const next: ConnectorGrantMap = { ...grantConnectors }
    if (tier === 'off') {
      delete next[id]
      if (grantConnectorTools && Object.prototype.hasOwnProperty.call(grantConnectorTools, id)) {
        const nextTools: ConnectorToolGrantMap = { ...grantConnectorTools }
        delete nextTools[id]
        onGrantConnectorToolsChange?.(nextTools)
      }
    } else {
      next[id] = tier === 'read' ? 'read' : 'update'
    }
    onGrantConnectorsChange(next)
  }

  const updateConnectorToolList = (id: string, nextList: string[] | undefined): void => {
    if (!onGrantConnectorToolsChange) return
    const next: ConnectorToolGrantMap = { ...(grantConnectorTools ?? {}) }
    if (nextList === undefined) {
      delete next[id]
    } else {
      next[id] = nextList
    }
    onGrantConnectorToolsChange(next)
  }

  const partialHint = (
    capability: 'email' | 'calendar' | 'knowledge' | 'reports' | 'library'
  ): string | undefined =>
    derived.customized.includes(capability)
      ? t('agents.custom.capabilityCards.subsetHint', {
          tier: t(`agents.custom.capabilityCards.${capability}.tier.${derived.profile[capability]}`)
        })
      : undefined

  const hasEmailWrite = toolOptions.tools.some(
    (tool) =>
      tool.class === 'domain_write' &&
      tool.name.startsWith('email_') &&
      selectedTools.includes(tool.name)
  )
  const hasCalendarWrite = CALENDAR_WRITE_TOOLS.some((tool) => selectedTools.includes(tool))

  const toggleTool = (name: string): void => {
    onSelectedToolsChange((currentTools) =>
      currentTools.includes(name)
        ? currentTools.filter((tool) => tool !== name)
        : [...currentTools, name]
    )
  }

  const setGroupTools = (names: string[], on: boolean): void => {
    onSelectedToolsChange((currentTools) =>
      on
        ? [...currentTools, ...names.filter((name) => !currentTools.includes(name))]
        : currentTools.filter((name) => !names.includes(name))
    )
  }

  const cuTier: 'off' | 'stop_before_submit' | 'allow_submit' = grantComputerUse?.enabled
    ? grantComputerUse.submit_mode === 'allow_submit'
      ? 'allow_submit'
      : 'stop_before_submit'
    : 'off'
  const domainsValue = cuDomainsDraft ?? (grantComputerUse?.allowed_domains ?? []).join(', ')
  const appsValue = cuAppsDraft ?? (grantComputerUse?.allowed_apps ?? []).join(', ')
  const parseCsv = (raw: string): string[] =>
    raw
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
  const emitCu = (nextTier: typeof cuTier, rawDomains: string, rawApps: string): void => {
    if (nextTier === 'off') {
      onGrantComputerUseChange?.(null)
      return
    }
    onGrantComputerUseChange?.({
      enabled: true,
      submit_mode: nextTier,
      allowed_domains: parseCsv(rawDomains),
      allowed_apps: parseCsv(rawApps)
    })
  }
  const scopeInput = computerUseScope?.error
    ? { 'aria-invalid': true, 'aria-describedby': `${computerUseScope.id}-error` }
    : {}

  return (
    <>
      <div className="pb-2.5 text-aux text-ink-fg-2">
        {t('agents.custom.capabilityCards.hint')}
        {summary && (
          <p data-capability-summary className="text-ink-fg-1">
            {t('agents.custom.capabilityCards.summary', {
              list: formatList(summaryItems, i18n.language)
            })}
          </p>
        )}
      </div>

      {toolsDisabled && toolsLoad?.error != null && (
        <QueryErrorState
          title={t('agents.custom.tools.loadFailed')}
          hint={t(
            summary ? 'agents.custom.tools.unavailableNew' : 'agents.custom.tools.unavailable'
          )}
          error={toolsLoad.error}
          onRetry={toolsLoad.onReload}
        />
      )}

      <CapabilityRow
        title={capabilityTitle('email')}
        description={t('agents.custom.capabilityCards.email.description')}
        notes={
          hasEmailWrite && <Guidance>{t('agents.custom.capabilityCards.writeRuleHint')}</Guidance>
        }
        tiers={CUSTOM_AGENT_CAPABILITY_TIERS.email}
        value={derived.profile.email}
        tierLabel={(tier) => t(`agents.custom.capabilityCards.email.tier.${tier}`)}
        partialHint={partialHint('email')}
        disabled={toolsDisabled}
        onChange={(email) => update({ email })}
      />
      <CapabilityRow
        title={capabilityTitle('calendar')}
        description={t('agents.custom.capabilityCards.calendar.description')}
        notes={
          hasCalendarWrite && (
            <Guidance danger>{t('agents.custom.capabilityCards.calendar.hitl')}</Guidance>
          )
        }
        tiers={CUSTOM_AGENT_CAPABILITY_TIERS.calendar}
        value={derived.profile.calendar}
        tierLabel={(tier) => t(`agents.custom.capabilityCards.calendar.tier.${tier}`)}
        partialHint={partialHint('calendar')}
        disabled={toolsDisabled}
        onChange={(calendar) => update({ calendar })}
      />
      <CapabilityRow
        title={capabilityTitle('knowledge')}
        description={t('agents.custom.capabilityCards.knowledge.description')}
        tiers={CUSTOM_AGENT_CAPABILITY_TIERS.knowledge}
        value={derived.profile.knowledge}
        tierLabel={(tier) => t(`agents.custom.capabilityCards.knowledge.tier.${tier}`)}
        partialHint={partialHint('knowledge')}
        disabled={toolsDisabled}
        onChange={(knowledge) => update({ knowledge })}
      />
      <CapabilityRow
        title={capabilityTitle('sessions')}
        description={t('agents.custom.capabilityCards.sessions.description')}
        notes={
          grantSessions === 'all' && (
            <Guidance>{t('agents.custom.capabilityCards.sessions.allHint')}</Guidance>
          )
        }
        tiers={CUSTOM_AGENT_CAPABILITY_TIERS.sessions}
        value={derived.profile.sessions}
        tierLabel={(tier) => t(`agents.custom.capabilityCards.sessions.tier.${tier}`)}
        onChange={(sessions) => update({ sessions })}
      />
      <CapabilityRow
        title={capabilityTitle('reports')}
        description={t('agents.custom.capabilityCards.reports.description')}
        notes={
          derived.profile.reports === 'produce' && (
            <Guidance>{t('agents.custom.capabilityCards.reports.produceHint')}</Guidance>
          )
        }
        tiers={CUSTOM_AGENT_CAPABILITY_TIERS.reports}
        value={derived.profile.reports}
        tierLabel={(tier) => t(`agents.custom.capabilityCards.reports.tier.${tier}`)}
        partialHint={partialHint('reports')}
        disabled={toolsDisabled}
        onChange={(reports) => update({ reports })}
      />
      {/* library epic P2-L2：资料库三档（关 / 读取 / 写入，逐级 superset）。与「命令与本机文件」
          是两回事：这一项管的是资料库这一个域，写面由服务端围栏兜底（投影区拒写 / 只读挂载拒写 /
          custom agent 的写只落 agent-docs 与可写挂载根）。
          提醒一次只出一条：只读档回答「它能看见什么」，可写档回答「它能改哪儿」。 */}
      <CapabilityRow
        title={capabilityTitle('library')}
        description={t('agents.custom.capabilityCards.library.description')}
        notes={
          <>
            {derived.profile.library === 'read' && (
              <Guidance>{t('agents.custom.capabilityCards.library.readScope')}</Guidance>
            )}
            {derived.profile.library === 'write' && (
              <Guidance>{t('agents.custom.capabilityCards.library.writeHint')}</Guidance>
            )}
          </>
        }
        tiers={CUSTOM_AGENT_CAPABILITY_TIERS.library}
        value={derived.profile.library}
        tierLabel={(tier) => t(`agents.custom.capabilityCards.library.tier.${tier}`)}
        partialHint={partialHint('library')}
        disabled={toolsDisabled}
        onChange={(library) => update({ library })}
      />
      <CapabilityRow
        title={capabilityTitle('web')}
        description={t('agents.custom.capabilityCards.web.description')}
        notes={
          <>
            {webDisabled && <Guidance>{t('agents.custom.capabilities.webDisabled')}</Guidance>}
            {grantWeb !== 'off' && (
              <Guidance danger={grantWeb === 'open'}>
                {t('agents.custom.policy.web.searchWarn')}
                {grantWeb === 'open' ? ` ${t('agents.custom.policy.web.openWarn')}` : ''}
                {grantWeb === 'open' && untrustedTrigger
                  ? ` ${t('agents.custom.policy.web.untrustedOpenWarn')}`
                  : ''}
              </Guidance>
            )}
          </>
        }
        tiers={CUSTOM_AGENT_CAPABILITY_TIERS.web}
        value={derived.profile.web}
        tierLabel={(tier) => t(`agents.custom.capabilityCards.web.tier.${tier}`)}
        disabled={webDisabled}
        onChange={(web) => update({ web })}
      />
      <CapabilityRow
        title={capabilityTitle('files')}
        description={t('agents.custom.capabilityCards.files.description')}
        notes={
          <>
            {execDisabled && <Guidance>{t('agents.custom.capabilities.execDisabled')}</Guidance>}
            {grantExec && (
              <Guidance danger>{t('agents.custom.capabilityCards.files.ruleHint')}</Guidance>
            )}
          </>
        }
        tiers={CUSTOM_AGENT_CAPABILITY_TIERS.files}
        value={derived.profile.files}
        tierLabel={(tier) => t(`agents.custom.capabilityCards.files.tier.${tier}`)}
        disabled={execDisabled}
        onChange={(files) => {
          if (files === 'on' && !grantExec) {
            setExecConfirming(true)
            return
          }
          setExecConfirming(false)
          update({ files })
        }}
      >
        {execDisabled ? (
          <TechnicalDetails raw={t('agents.custom.capabilities.execDisabledDetails')} />
        ) : execConfirming && !grantExec ? (
          <>
            <DangerBlock>{t('agents.custom.policy.grant.warn', { agent: agentTitle })}</DangerBlock>
            <div className="mt-2 flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setExecConfirming(false)}
              >
                {t('agents.custom.policy.cancel')}
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => {
                  setExecConfirming(false)
                  update({ files: 'on' })
                }}
              >
                {t('agents.custom.policy.grant.confirm')}
              </Button>
            </div>
          </>
        ) : null}
      </CapabilityRow>
      {/* connector 级 grant（关/只读/可写）。可写档不做 files 式二次确认：connector 写有
          per-connector 粒度，对话路径有审批卡反查，摩擦对齐 web 'open' 档。 */}
      <div>
        <Row
          label={capabilityTitle('connectors')}
          helper={
            <>
              <span className="block">
                {t('agents.custom.capabilityCards.connectors.description')}
              </span>
              {connectorRows.length === 0 && (
                <Guidance>{t('agents.custom.capabilityCards.connectors.empty')}</Guidance>
              )}
              {connectorsDisabled && (
                <Guidance>{t('agents.custom.capabilityCards.connectors.disabledHint')}</Guidance>
              )}
              {connectorWriteActive && (
                <Guidance danger>{t('agents.custom.capabilityCards.connectors.warn')}</Guidance>
              )}
            </>
          }
        >
          {null}
        </Row>
        {connectorRows.map((row) => {
          const grantedCeiling = grantConnectors[row.id]
          const customList = grantConnectorTools?.[row.id]
          return (
            <div key={row.id} className="ml-5 border-t border-[var(--hairline)]">
              <Row
                compact
                label={row.label}
                trailing={
                  row.connected
                    ? undefined
                    : t('agents.custom.capabilityCards.connectors.notConnected')
                }
              >
                <SettingSelect
                  value={displayConnectorTier(grantedCeiling)}
                  options={CONNECTOR_DISPLAY_TIERS.map((tier) => ({
                    value: tier,
                    label: t(`agents.custom.capabilityCards.connectors.tier.${tier}`)
                  }))}
                  ariaLabel={row.label}
                  disabled={connectorsDisabled}
                  onChange={(tier) => setConnectorTier(row.id, tier)}
                />
              </Row>
              {grantedCeiling !== undefined && onGrantConnectorToolsChange && (
                <Fold
                  className="-mt-2"
                  bodyClassName="pb-3 pl-5"
                  label={
                    customList !== undefined
                      ? t('agents.custom.capabilityCards.connectors.allowlistCustom', {
                          count: customList.length
                        })
                      : t('agents.custom.capabilityCards.connectors.allowlistAll')
                  }
                >
                  <ConnectorToolAllowlistPanel
                    connectorId={row.id}
                    ceiling={grantedCeiling}
                    selectedTools={customList}
                    onSelectTools={(next) => updateConnectorToolList(row.id, next)}
                  />
                </Fold>
              )}
            </div>
          )
        })}
      </div>

      {onGrantComputerUseChange && (
        <CapabilityRow
          title={capabilityTitle('computerUse')}
          description={t('agents.custom.capabilityCards.computerUse.desc')}
          notes={
            cuTier === 'allow_submit' && (
              <Guidance danger>
                {t('agents.custom.capabilityCards.computerUse.allowSubmitWarn')}
              </Guidance>
            )
          }
          tiers={['off', 'stop_before_submit', 'allow_submit'] as const}
          value={cuTier}
          tierLabel={(tier) => t(`agents.custom.capabilityCards.computerUse.tier.${tier}`)}
          onChange={(nextTier) => emitCu(nextTier, domainsValue, appsValue)}
        >
          {cuTier !== 'off' && (
            <div id={computerUseScope?.id} className="space-y-2.5">
              <label className="block">
                <span className="mb-1 block text-aux text-ink-fg-2">
                  {t('agents.custom.capabilityCards.computerUse.domainsLabel')}
                </span>
                <Input
                  type="text"
                  value={domainsValue}
                  {...scopeInput}
                  onChange={(e) => {
                    setCuDomainsDraft(e.target.value)
                    emitCu(cuTier, e.target.value, appsValue)
                  }}
                  onBlur={() => setCuDomainsDraft(null)}
                  placeholder={t('agents.custom.capabilityCards.computerUse.domainsPlaceholder')}
                  className="font-mono"
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-aux text-ink-fg-2">
                  {t('agents.custom.capabilityCards.computerUse.appsLabel')}
                </span>
                <Input
                  type="text"
                  value={appsValue}
                  {...scopeInput}
                  onChange={(e) => {
                    setCuAppsDraft(e.target.value)
                    emitCu(cuTier, domainsValue, e.target.value)
                  }}
                  onBlur={() => setCuAppsDraft(null)}
                  placeholder={t('agents.custom.capabilityCards.computerUse.appsPlaceholder')}
                  className="font-mono"
                />
              </label>
              <FieldError
                id={`${computerUseScope?.id}-error`}
                message={computerUseScope?.error ?? null}
              />
            </div>
          )}
        </CapabilityRow>
      )}

      <AdvancedDisclosure
        label={t('agents.custom.capabilityCards.advanced')}
        helper={t('agents.custom.capabilityCards.advancedHint')}
      >
        {toolOptions.tools.length === 0 ? (
          <div className="py-2.5 text-aux text-ink-fg-2">
            {toolsLoad?.loading
              ? t('agents.custom.tools.loading')
              : t(
                  summary ? 'agents.custom.tools.unavailableNew' : 'agents.custom.tools.unavailable'
                )}
            {selectedTools.length > 0 && (
              <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                {selectedTools.map((name) => (
                  <li key={name} className="font-mono text-meta">
                    {name}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          groupToolOptions(toolOptions.tools).map((group) => {
            const names = group.tools.map((tool) => tool.name)
            const selectedCount = names.filter((name) => selectedTools.includes(name)).length
            const groupName = t(`agents.custom.tools.group.${group.id}`)
            return (
              <div key={group.id} role="group" aria-label={groupName} className="pb-3 pt-1.5">
                <div className="mb-1 flex items-center gap-2 text-aux text-ink-fg-2">
                  <span className="text-ink-fg">{groupName}</span>
                  <span className="tabular-nums">
                    {selectedCount}/{names.length}
                  </span>
                  <span className="flex-1" />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setGroupTools(names, true)}
                  >
                    {t('agents.custom.tools.groupSelectAll')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setGroupTools(names, false)}
                  >
                    {t('agents.custom.tools.groupClearAll')}
                  </Button>
                </div>
                <div className={TOOL_GRID}>
                  {group.tools.map((tool) => (
                    <CheckItem
                      key={tool.name}
                      checked={selectedTools.includes(tool.name)}
                      onChange={() => toggleTool(tool.name)}
                    >
                      <span className="min-w-0 break-all font-mono text-meta">{tool.name}</span>
                      {tool.class === 'domain_write' && (
                        <HoverTip text={t('agents.custom.tools.writeTag')}>
                          <span className="shrink-0 text-ink-fg-2">
                            {t('agents.custom.tools.writeBadge')}
                          </span>
                        </HoverTip>
                      )}
                    </CheckItem>
                  ))}
                </div>
              </div>
            )
          })
        )}
      </AdvancedDisclosure>
    </>
  )
}
