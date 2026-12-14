// P4a agent-config lane — 完全自定义 Agent 配置页（+ 新建视图）。保存语义：
//   • 编辑只发改过的字段；tool_policy 从最新配置出发，只覆盖改过的授权，本页没有呈现的字段
//     原样带回 —— 后端整列覆写，漏带一个就等于把那项授权抹掉。
//   • 新建是两段式：先建行，再写触发条件、授权和预算。
//   • 「什么时候动」的规则在 customTriggerForm.ts，界面在 CustomTriggerSection.tsx。
//   • 运行记录不在这里渲染（r7 §三 判据 6）：归团队页记录列。
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { describeError } from '@shared/lib/describeError'

import type {
  AgentAvatarConfig,
  CustomAgentComputerUseGrant,
  CustomAgentToolPolicy,
  ReportAgentConfig,
  ReportConfigPatch
} from '@shared/api/types'
import { Select, SelectContent, SelectTrigger, SelectValue } from '@shared/components/ui/select'
import { useEnabledModels } from '@shared/hooks/useLlmModels'
import { UNDO_WINDOW_MS } from '@shared/lib/deferredCommit'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess, useToastStore } from '@shared/state/toast'
import type { StatefulButtonState } from '@shared/components/ui/stateful-button'

import { ReportIcon } from '../primitives'
import {
  useAgentPluginsEnabled,
  useCalendarTriggerEnabled,
  useConnectorOptions,
  useCreateAgent,
  useOpennessFlags,
  useSetConfig,
  useToolOptions,
  useTriggerV2Enabled
} from '../hooks'
import {
  useAgentSettingsFieldIntent,
  useAgentsNavigation,
  type AgentCreatePrefill
} from '../navigation'
import { useDeferredDeleteAgent } from '../useDeferredDeleteAgent'
import { useRunNowWithFeedback } from '../useRunNowWithFeedback'
import { exportAgentConfig } from '../exportAgentConfig'
import { ModelSelectItems } from '../drawers/ModelSelectItems'
import { Field } from '../drawers/Field'
import {
  DEFAULT_MAX_RUNS_PER_DAY,
  type ConnectorGrantMap,
  type ConnectorToolGrantMap,
  type SessionsGrant,
  type WebGrant
} from '../custom-agent/shared'
import { AutomationPolicySection } from '../custom-agent/AutomationPolicySection'
import { CapabilityCards } from '../custom-agent/CapabilityCards'
import { AgentIdentityHeader } from '../AgentAvatar'
import { pressHandlers } from '../shared'
import { SettingsScaffold } from './sections'
import { ModelGroup, NumberInput, SettingRow } from './controls'
import { CustomTriggerSection } from './CustomTriggerSection'
import {
  addTrigger,
  followTriggerForm,
  readTriggerForm,
  sameTriggers,
  triggerEntries,
  triggerError,
  triggerPayload,
  whenMode,
  type TriggerField,
  type TriggerForm
} from './customTriggerForm'
import { INPUT_STYLE } from './inputStyle'
import { CREATE_DRAFT_KEY, clearSettingsDraft, useSettingsForm } from './settingsDraft'
import { useAgentEnabled } from './useAgentEnabled'
import { useFieldError } from './useFieldError'

// budget 默认 + 上限（与 src/agents/trigger.py DEFAULT_*/CEILING 对齐；浅校验用）。
const DEFAULT_MAX_RUN_SECONDS = 1800
const MAX_RUN_SECONDS_CEILING = 1800
/** 后端按秒存，界面按分钟填。旧数据不是整分钟时保留一位小数。 */
const toMinutes = (seconds: number): number => Math.round((seconds / 60) * 10) / 10

// per-agent skill 挂载默认集（与 src/api/routers/agent_runs.py 同源）。
const DEFAULT_MOUNTED_SKILLS = ['email', 'search', 'report']

/** 表单里可编辑的值。授权类字段一律存后端口径的原值，`null` = 用默认集、没单独设过。 */
interface CustomForm {
  /** 只给新建用：既有成员的启用开关拨动即生效，不随保存提交。 */
  enabled: boolean
  title: string
  description: string
  avatar: AgentAvatarConfig | null
  prompt: string
  model: string
  trigger: TriggerForm
  tools: string[] | null
  skills: string[] | null
  exec: boolean
  web: WebGrant
  sessions: SessionsGrant
  connectors: ConnectorGrantMap
  connectorTools: ConnectorToolGrantMap
  computerUse: CustomAgentComputerUseGrant | null
  maxRunsPerDay: number
  maxRunSeconds: number
  /** 两段式新建的第一段成果：第二段失败后重试要跳过建行（防同 id 409）。 */
  createdId: string | null
}

function readForm(cfg: ReportAgentConfig | null): CustomForm {
  const policy = cfg?.tool_policy
  return {
    enabled: false,
    title: cfg?.title ?? '',
    description: cfg?.description ?? '',
    avatar: cfg?.avatar ?? null,
    prompt: cfg && !cfg.prompt_is_default ? cfg.prompt : '',
    model: cfg?.model || '',
    trigger: readTriggerForm(cfg?.trigger),
    tools: policy?.allowed_tools ?? null,
    skills: policy?.skills ?? null,
    exec: policy?.grant_exec === true,
    web: policy?.grant_web ?? 'off',
    sessions: policy?.grant_sessions ?? 'own',
    connectors: policy?.grant_connectors ?? {},
    connectorTools: policy?.grant_connector_tools ?? {},
    computerUse: policy?.grant_computer_use ?? null,
    maxRunsPerDay: cfg?.budget?.max_runs_per_day ?? DEFAULT_MAX_RUNS_PER_DAY,
    maxRunSeconds: cfg?.budget?.max_run_seconds ?? DEFAULT_MAX_RUN_SECONDS,
    createdId: null
  }
}

/** 带着内容来新建：用户主动要它跟进，所以 Agent 和这条触发条件都直接开着。 */
function prefilledForm(prefill: AgentCreatePrefill): CustomForm {
  return {
    ...readForm(null),
    enabled: true,
    title: prefill.title,
    trigger: readTriggerForm({ v: 2, triggers: [{ ...prefill.trigger, enabled: true }] })
  }
}

const FORM_RULES = {
  trigger: { same: sameTriggers, follow: followTriggerForm },
  createdId: { same: () => true }
}

/** 自动化授权必须限定到具体的域名或应用，不接受通配。 */
function isComputerUseScoped(grant: CustomAgentComputerUseGrant | null): boolean {
  if (!grant?.enabled) return true
  const scope = [...(grant.allowed_domains ?? []), ...(grant.allowed_apps ?? [])]
  return (
    scope.length > 0 &&
    scope.every((item) => {
      const name = item.trim().toLowerCase()
      return name !== '' && !name.includes('*') && name !== 'all' && name !== 'any'
    })
  )
}

// title → 稳定 slug（新建 agent id）。
function slugifyTitle(title: string): string {
  const slug = title
    .trim()
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()
    .slice(0, 40)
  return slug || `custom_${Date.now().toString(36)}`
}

/** 滚到触发区，聚焦正在编辑的那条的第一栏（没有在编辑的就是第一栏）。 */
function revealTriggerArea(anchorId: string): void {
  const node = document.getElementById(anchorId)
  node?.scrollIntoView({ block: 'center' })
  node?.querySelector<HTMLElement>('input:not(:disabled)')?.focus({ preventScroll: true })
}

/** 同名的 Agent 已经存在（409 E_CONFLICT）时依次试 `_2`、`_3`…：id 用户看不到，不该让用户处理。 */
const MAX_ID_TRIES = 20
async function createWithFreeId(
  base: string,
  create: (id: string) => Promise<unknown>
): Promise<string> {
  for (let n = 1; ; n += 1) {
    const id = n === 1 ? base : `${base}_${n}`
    try {
      await create(id)
      return id
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code
      if (code !== 'E_CONFLICT' || n >= MAX_ID_TRIES) throw error
    }
  }
}

export function CustomAgentSettings({
  cfg,
  prefill = null,
  onCreated
}: {
  /** null = 新建空态。 */
  cfg: ReportAgentConfig | null
  /** 新建时预填的内容（只在 cfg 为 null 时用）。 */
  prefill?: AgentCreatePrefill | null
  /** 新建保存成功后回调（team-shell 拿它切到新成员）。 */
  onCreated?: (agentId: string) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const { save, isSaving } = useSetConfig()
  const { create: createAgent, isCreating } = useCreateAgent()
  const deleteAgent = useDeferredDeleteAgent()
  const { start, isRunning } = useRunNowWithFeedback(cfg)
  const { models: enabledModels } = useEnabledModels()
  const triggerV2Enabled = useTriggerV2Enabled()
  const calendarTriggerEnabled = useCalendarTriggerEnabled()
  const agentPluginsEnabled = useAgentPluginsEnabled()
  const toolOptionsQuery = useToolOptions(true)
  const toolOptions = toolOptionsQuery.options
  const opennessFlags = useOpennessFlags(true)
  // 🔴 必须同时看 flag：flag off 时 /api/connector 全 409，且与设置页共用 qk.connectors() 缓存。
  const connectorSummaries = useConnectorOptions(opennessFlags.connectorToolsEnabled === true)

  const createPrefill = cfg ? null : prefill
  // 预填的新建单独存草稿：和空白新建互不覆盖，同一条线程再进来接着写。
  const draftKey =
    cfg?.id ?? (createPrefill ? `${CREATE_DRAFT_KEY}${createPrefill.key}` : CREATE_DRAFT_KEY)
  const form = useSettingsForm(
    draftKey,
    createPrefill ? prefilledForm(createPrefill) : readForm(cfg),
    FORM_RULES
  )
  const { values, dirty } = form
  const agentEnabled = useAgentEnabled(
    cfg ?? { id: CREATE_DRAFT_KEY, title: '', enabled: false },
    form.isDirty
  )
  const fieldError = useFieldError<
    TriggerField | 'title' | 'computerUse' | 'maxRunsPerDay' | 'maxRunSeconds'
  >()
  const maxRunsField = fieldError.props('maxRunsPerDay')
  // 「立即运行」因为到了每日上限没执行时，提示里的「调整上限」会带人到这一项；运行超时的记录
  // 里「调整运行时限」带人到单次时限。
  const fieldIntent = useAgentSettingsFieldIntent((state) => state.intent)
  const showFieldError = fieldError.show
  useEffect(() => {
    if (!cfg || fieldIntent?.agentId !== cfg.id || fieldIntent.field === 'trigger') return
    useAgentSettingsFieldIntent.getState().set(null)
    showFieldError(
      fieldIntent.field,
      t(
        fieldIntent.field === 'maxRunSeconds'
          ? 'agents.custom.runs.raiseTimeLimitHint'
          : 'agents.custom.runs.raiseLimitHint'
      )
    )
  }, [cfg, fieldIntent, showFieldError, t])
  const [err, setErr] = useState<string | null>(null)
  const [saveFailed, setSaveFailed] = useState(false)
  const [saveDone, setSaveDone] = useState(false)
  // 能力卡自己留着域名 / 应用的输入原文，放弃修改时要连它一起重置。
  const [discards, setDiscards] = useState(0)

  const selectedTools = values.tools ?? toolOptions.defaults
  const mountedSkills = values.skills ?? DEFAULT_MOUNTED_SKILLS
  // 已存的就是多条格式时，即使读不到开关也按多条处理。
  const multiTrigger = triggerV2Enabled || cfg?.trigger?.v === 2
  const agentOn = cfg ? cfg.enabled : values.enabled
  const manual = whenMode(values.trigger) === 'manual'

  const busy = isSaving || isCreating
  const saveState: StatefulButtonState = busy
    ? 'loading'
    : saveFailed
      ? 'error'
      : saveDone
        ? 'success'
        : 'idle'

  const edit: typeof form.set = (patch) => {
    form.set(patch)
    fieldError.clear()
    setSaveFailed(false)
  }

  // ⌘K「添加触发条件」：加一条新的（正在编辑的那条没填对就不加，免得丢改动），滚到触发区并聚焦。
  const triggerAnchor = useId()
  // 加了新条件时要等它渲染出来再聚焦，记一笔留给下面那个 effect。
  const revealAfterAdd = useRef(false)
  const setTriggerForm = form.set
  useEffect(() => {
    if (!cfg || fieldIntent?.agentId !== cfg.id || fieldIntent.field !== 'trigger') return
    useAgentSettingsFieldIntent.getState().set(null)
    if (multiTrigger && triggerError(values.trigger) === null) {
      revealAfterAdd.current = true
      setTriggerForm({ trigger: addTrigger(values.trigger) })
    } else {
      revealTriggerArea(triggerAnchor)
    }
  }, [cfg, fieldIntent, multiTrigger, values.trigger, setTriggerForm, triggerAnchor])
  useEffect(() => {
    if (!revealAfterAdd.current) return
    revealAfterAdd.current = false
    revealTriggerArea(triggerAnchor)
  }, [values.trigger, triggerAnchor])

  const policyEntries = triggerEntries(values.trigger)
  const policyTriggerKind = policyEntries.some((entry) => entry.kind === 'email_filter')
    ? 'email_filter'
    : (policyEntries[0]?.kind ?? null)

  // 浅校验（必填 / 数值范围 / 触发条件 / 授权范围）。深校验交后端。
  const validate = (): boolean => {
    const trigger = triggerError(values.trigger)
    if (!values.title.trim()) fieldError.show('title', t('agents.custom.errTitleRequired'))
    else if (trigger) fieldError.show(trigger.field, t(trigger.key))
    else if (!isComputerUseScoped(values.computerUse)) {
      fieldError.show('computerUse', t('agents.custom.errComputerUseScope'))
    } else if (values.maxRunsPerDay < 1) {
      fieldError.show('maxRunsPerDay', t('agents.custom.errMaxRunsPerDay'))
    } else if (values.maxRunSeconds < 1 || values.maxRunSeconds > MAX_RUN_SECONDS_CEILING) {
      fieldError.show(
        'maxRunSeconds',
        t('agents.custom.errMaxRunMinutes', { max: MAX_RUN_SECONDS_CEILING / 60 })
      )
    } else {
      fieldError.clear()
      return true
    }
    return false
  }

  /** 从 `stored` 出发只覆盖改过的授权，其余原样带回。 */
  const buildToolPolicy = (stored: CustomAgentToolPolicy | null): CustomAgentToolPolicy => {
    const policy: CustomAgentToolPolicy = {
      ...stored,
      v: 1,
      // 恒显式写：缺这个键时后端会按工具清单推断，可能推成「读全部」。
      grant_sessions: values.sessions
    }
    if (dirty.tools) policy.allowed_tools = selectedTools
    if (dirty.skills) policy.skills = mountedSkills
    if (dirty.exec) policy.grant_exec = values.exec
    if (dirty.web) policy.grant_web = values.web
    if (dirty.connectors || dirty.connectorTools) {
      policy.grant_connectors = values.connectors
      policy.grant_connector_tools = Object.fromEntries(
        Object.entries(values.connectorTools).filter(([id]) => values.connectors[id] !== undefined)
      )
    }
    if (dirty.computerUse) policy.grant_computer_use = values.computerUse
    return policy
  }

  const savedOk = (): void => {
    setSaveDone(true)
    window.setTimeout(() => setSaveDone(false), 1600)
  }
  const requestFailed = (e: unknown): void => {
    setErr(t('agentSettings.saveFailed', { reason: describeError(e, t).message }))
    setSaveFailed(true)
  }

  const onSave = (): void => {
    setErr(null)
    setSaveFailed(false)
    if (!validate()) {
      setSaveFailed(true)
      return
    }
    const title = values.title.trim()
    const trigger = triggerPayload(values.trigger, multiTrigger)
    const budget = {
      v: 1 as const,
      max_runs_per_day: values.maxRunsPerDay,
      max_run_seconds: values.maxRunSeconds
    }
    if (!cfg) {
      const row = {
        title,
        description: values.description.trim() || null,
        enabled: values.enabled,
        prompt: values.prompt.trim() || null
      }
      const ensureCreated: Promise<string> =
        values.createdId !== null
          ? Promise.resolve(values.createdId)
          : createWithFreeId(slugifyTitle(title), (id) =>
              createAgent({ id, type: 'custom', ...row, model: values.model || null })
            ).then((id) => {
              form.set({ createdId: id })
              return id
            })
      void ensureCreated
        .then((id) =>
          save(id, {
            ...row,
            model: values.model,
            trigger,
            // 工具清单没读到时不传 allowed_tools，让后端套默认工具；传空数组会建出一个什么都不能做的 Agent。
            tool_policy: {
              ...buildToolPolicy(null),
              ...(values.tools !== null ||
              (!toolOptionsQuery.isLoading && toolOptionsQuery.error == null)
                ? { allowed_tools: selectedTools }
                : {})
            },
            budget,
            ...(dirty.avatar ? { avatar: values.avatar } : {})
          }).then(() => id)
        )
        .then((id) => {
          clearSettingsDraft(draftKey)
          onCreated?.(id)
          // 用户在表单里关掉了 Agent 或条件时，它不会跟进，就不这么说。
          const following =
            values.enabled && triggerEntries(values.trigger).some((entry) => entry.enabled)
          if (createPrefill && following) announceFollowup(id, title)
        })
        .catch(requestFailed)
      return
    }
    const patch: ReportConfigPatch = {}
    if (dirty.title) patch.title = title
    if (dirty.description) patch.description = values.description.trim() || null
    if (dirty.avatar) patch.avatar = values.avatar
    if (dirty.prompt) patch.prompt = values.prompt
    if (dirty.model) patch.model = values.model
    if (dirty.trigger) patch.trigger = trigger
    if (dirty.maxRunsPerDay || dirty.maxRunSeconds) patch.budget = budget
    if (
      dirty.tools ||
      dirty.skills ||
      dirty.exec ||
      dirty.web ||
      dirty.sessions ||
      dirty.connectors ||
      dirty.connectorTools ||
      dirty.computerUse
    ) {
      patch.tool_policy = buildToolPolicy(cfg.tool_policy ?? null)
    }
    if (Object.keys(patch).length === 0) {
      savedOk()
      return
    }
    void save(cfg.id, patch)
      .then(() => {
        form.markSaved(values)
        savedOk()
      })
      .catch(requestFailed)
  }

  /** 跟进已经开始；8 秒内可以一键停用（⌘Z 同样生效）。 */
  const announceFollowup = (id: string, name: string): void => {
    const stop = (): void => {
      save(id, { enabled: false }).then(
        () => toastSuccess(t('agents.custom.followup.stopped', { name })),
        (error: unknown) =>
          toastFailure({ title: t('agents.custom.followup.stopFailed', { name }), error, t })
      )
    }
    useToastStore.getState().push({
      variant: 'success',
      title: t('agents.custom.followup.started', { name }),
      detail: t('agents.custom.followup.startedDetail'),
      ttlMs: UNDO_WINDOW_MS,
      action: { kind: 'undo', label: t('agents.custom.followup.stop'), onClick: stop }
    })
  }

  const onDelete = (): void => {
    if (!cfg) return
    setErr(null)
    deleteAgent(cfg, { onUndo: () => useAgentsNavigation.getState().openConfig(cfg.id) })
  }

  const onExport = (): void => {
    if (!cfg) return
    exportAgentConfig(cfg).catch((error: unknown) =>
      toastFailure({ title: t('agents.custom.exportFailed', { name: cfg.title }), error, t })
    )
  }

  return (
    <SettingsScaffold
      title={cfg ? values.title || cfg.title : t('agents.custom.newTitle')}
      subtitle={!cfg ? undefined : t('agentSettings.role.custom')}
      banner={
        cfg ? undefined : (
          <div
            style={{
              fontSize: 12.5,
              color: 'rgb(var(--ink-fg-2))',
              padding: '10px 12px',
              borderRadius: 9,
              background: 'rgb(var(--c-accent) / 0.08)',
              border: '1px solid rgb(var(--c-accent) / 0.25)',
              lineHeight: 1.55
            }}
          >
            {t('agentSettings.create.hint')}
          </div>
        )
      }
      error={err}
      enable={
        cfg
          ? agentEnabled
          : { on: values.enabled, onChange: (enabled) => edit({ enabled }), onSave: true }
      }
      // 「不定时」档没有可试的定时行为 → 页头不出现「立即运行」；新建时 agent 尚不存在。
      tryRun={
        cfg && !manual
          ? {
              onRun: start,
              running: isRunning,
              runningLabel: t('agentSettings.header.starting'),
              blockedReason: !cfg.enabled
                ? t('agents.custom.runNeedsEnable')
                : form.isDirty
                  ? t('agents.custom.runNeedsSave')
                  : undefined
            }
          : undefined
      }
      save={{
        state: saveState,
        onSave,
        disabled: busy,
        label: cfg ? undefined : t('agents.custom.create')
      }}
      draft={{
        ...form,
        discard: () => {
          form.discard()
          setDiscards((count) => count + 1)
          fieldError.clear()
          setErr(null)
          setSaveFailed(false)
        }
      }}
      sections={{
        identity: (
          <>
            <Field
              {...fieldError.props('title')}
              label={t('agents.avatar.identityLabel')}
              hint={t('agents.avatar.hint')}
            >
              <AgentIdentityHeader
                agentId={cfg?.id ?? slugifyTitle(values.title)}
                value={values.avatar}
                onChange={(avatar) => edit({ avatar })}
                name={values.title}
                onNameChange={(title) => edit({ title })}
                namePlaceholder={t('agents.custom.titlePlaceholder')}
                // 名字下的一行现成事实：已保存的模型和起跑方式。总开关关着就不会自己跑，
                // 写成「不定时」。model 为空（新建、还没选）就只剩起跑方式，不占位也不编造。
                meta={[
                  cfg?.model,
                  t(
                    `agentSettings.when.${
                      cfg?.enabled ? whenMode(readTriggerForm(cfg.trigger)) : 'manual'
                    }`
                  )
                ]
                  .filter(Boolean)
                  .join(' · ')}
              />
            </Field>
            <Field
              label={t('agents.custom.descriptionLabel')}
              hint={t('agents.custom.descriptionHint')}
            >
              <textarea
                value={values.description}
                maxLength={1000}
                rows={3}
                placeholder={t('agents.custom.descriptionPlaceholder')}
                onChange={(event) => edit({ description: event.target.value })}
                className="scrollbar-thin"
                style={{ ...INPUT_STYLE, resize: 'vertical', lineHeight: 1.5, minHeight: 72 }}
              />
            </Field>
            {cfg?.type === 'custom' && agentPluginsEnabled && (
              <button
                type="button"
                onClick={onExport}
                className="btn-ghost self-start"
                style={{ fontFamily: 'inherit' }}
              >
                {t('agents.custom.export')}
              </button>
            )}
          </>
        ),
        instructions: (
          <Field label={t('agents.custom.promptLabel')} hint={t('agents.custom.promptHint')}>
            <textarea
              value={values.prompt}
              placeholder={t('agents.custom.promptPlaceholder')}
              onChange={(e) => edit({ prompt: e.target.value })}
              rows={8}
              className="scrollbar-thin"
              style={{
                ...INPUT_STYLE,
                resize: 'vertical',
                lineHeight: 1.6,
                fontSize: 13,
                minHeight: 150
              }}
            />
          </Field>
        ),
        model: (
          <ModelGroup
            primary={
              <Select value={values.model || undefined} onValueChange={(model) => edit({ model })}>
                <SelectTrigger aria-label={t('agents.config.model')}>
                  <SelectValue placeholder={t('agents.config.model')} />
                </SelectTrigger>
                <SelectContent className="z-[70]">
                  <ModelSelectItems models={enabledModels} current={values.model || null} />
                </SelectContent>
              </Select>
            }
          />
        ),
        when: (
          <div id={triggerAnchor}>
            <CustomTriggerSection
              form={values.trigger}
              onChange={(trigger) => edit({ trigger })}
              multi={multiTrigger}
              calendarEvents={calendarTriggerEnabled}
              // 新建时什么都还没存，说明一律按「保存后」写。
              changed={dirty.trigger || !cfg}
              agentOn={agentOn}
              fieldError={fieldError}
            />
          </div>
        ),
        capabilities: (
          <>
            <CapabilityCards
              key={discards}
              selectedTools={selectedTools}
              onSelectedToolsChange={(next) =>
                edit((current) => ({
                  tools:
                    typeof next === 'function' ? next(current.tools ?? toolOptions.defaults) : next
                }))
              }
              agentTitle={values.title.trim() || (cfg?.title ?? t('agents.custom.newTitle'))}
              triggerKind={policyTriggerKind}
              grantExec={values.exec}
              onGrantExecChange={(exec) => edit({ exec })}
              grantWeb={values.web}
              onGrantWebChange={(web) => edit({ web })}
              grantSessions={values.sessions}
              onGrantSessionsChange={(sessions) => edit({ sessions })}
              flags={opennessFlags}
              toolOptions={toolOptions}
              toolsLoad={{
                loading: toolOptionsQuery.isLoading,
                error: toolOptionsQuery.error,
                onReload: toolOptionsQuery.refetch
              }}
              connectorOptions={connectorSummaries.map((c) => ({
                id: c.connector_id,
                label: c.display_name,
                status: c.status
              }))}
              grantConnectors={values.connectors}
              onGrantConnectorsChange={(connectors) => edit({ connectors })}
              grantConnectorTools={values.connectorTools}
              onGrantConnectorToolsChange={(connectorTools) => edit({ connectorTools })}
              grantComputerUse={values.computerUse}
              onGrantComputerUseChange={(computerUse) => edit({ computerUse })}
              computerUseScope={fieldError.props('computerUse')}
              summary={!cfg}
            />
            {/* 自动化策略（仅编辑既有 —— 建规归属校验要求 agent 行已存在）。 */}
            {cfg && (
              <AutomationPolicySection
                agentId={cfg.id}
                agentTitle={values.title.trim() || cfg.title}
                triggerKind={policyTriggerKind}
                writeToolChoices={toolOptions.tools
                  .filter((tl) => tl.class === 'domain_write' && selectedTools.includes(tl.name))
                  .map((tl) => tl.name)}
                mountedSkills={mountedSkills}
                skillsMode={values.skills ? 'explicit' : 'defaults'}
                onSkillsChange={(skills) => edit({ skills })}
              />
            )}
          </>
        ),
        specific: (
          <Field label={t('agents.custom.budget.label')} hint={t('agents.custom.budget.hint')}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <SettingRow
                id={maxRunsField.id}
                error={
                  maxRunsField.error ??
                  (values.maxRunsPerDay < 1 ? t('agents.custom.errMaxRunsPerDay') : undefined)
                }
                label={t('agents.custom.budget.maxRunsPerDay')}
              >
                <NumberInput
                  label={t('agents.custom.budget.maxRunsPerDay')}
                  min={1}
                  value={values.maxRunsPerDay}
                  onChange={(maxRunsPerDay) => edit({ maxRunsPerDay })}
                />
              </SettingRow>
              <SettingRow
                {...fieldError.props('maxRunSeconds')}
                label={t('agents.custom.budget.maxRunMinutes', {
                  max: MAX_RUN_SECONDS_CEILING / 60
                })}
              >
                <NumberInput
                  label={t('agents.custom.budget.maxRunMinutes', {
                    max: MAX_RUN_SECONDS_CEILING / 60
                  })}
                  min={1}
                  max={MAX_RUN_SECONDS_CEILING / 60}
                  value={toMinutes(values.maxRunSeconds)}
                  onChange={(minutes) => edit({ maxRunSeconds: Math.round(minutes * 60) })}
                />
              </SettingRow>
            </div>
          </Field>
        ),
        danger: cfg ? (
          <>
            <p className="mb-3 text-aux leading-relaxed text-ink-fg-2">
              {t('agents.custom.deleteConsequence')}
            </p>
            <div className="flex items-center justify-end">
              <button
                type="button"
                onClick={onDelete}
                disabled={busy}
                className="flex items-center"
                style={{
                  gap: 6,
                  fontFamily: 'inherit',
                  fontSize: 13,
                  padding: '8px 14px',
                  borderRadius: 'var(--r-ctl)',
                  cursor: 'pointer',
                  color: 'rgb(var(--c-fail))',
                  background: 'transparent',
                  border: '1px solid rgb(var(--ink-border))',
                  transition: 'transform 120ms cubic-bezier(0.4,0,0.2,1)'
                }}
                {...pressHandlers()}
              >
                <ReportIcon name="x" size={14} />
                {t('agents.search.delete')}
              </button>
            </div>
          </>
        ) : undefined
      }}
    />
  )
}

/** 新建自定义 Agent（team-shell 挂在「+ 新成员」入口；保存成功后才有其他档）。 */
export function CustomAgentCreateView({
  prefill = null,
  onCreated
}: {
  prefill?: AgentCreatePrefill | null
  onCreated?: (agentId: string) => void
}): React.ReactElement {
  return <CustomAgentSettings cfg={null} prefill={prefill} onCreated={onCreated} />
}
