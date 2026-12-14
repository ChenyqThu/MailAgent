// CustomAgentDrawer 拆分（Lane C2 纯机械搬迁）：自动化策略区（per-agent 免卡白名单的唯一
// 创建通道）+ per-agent skill 挂载。原样自 CustomAgentDrawer.tsx 抽出，逻辑逐字节不变。
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { describeError } from '@shared/lib/describeError'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import type { ExecPolicyRule } from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import { patchCache, useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import { formatDate, formatRelativeTime } from '@shared/format'
import { deferCommit, setDeferredHidden, useDeferredHidden } from '@shared/lib/deferredCommit'
import { enumLabel } from '@shared/lib/enumLabel'
import { inOrder } from '@shared/lib/inOrder'
import { ignoreNotFound } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess } from '@shared/state/toast'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { CopyDetailsButton, QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'
import { toolTitle } from '@shared/components/chat/tool_steps'
import { Checkbox } from '@shared/components/ui/checkbox'
import { Switch } from '../primitives'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@shared/components/ui/select'
import { TextButton } from '../settings/controls'
import { deriveHeadlessMode } from './shared'
import { DangerBlock } from './DangerBlock'

// ── 自动化策略（S5 W5b，ADR-004 D5/D6）──────────────────────────────────────
// per-agent 免卡白名单的**唯一**创建通道（模型零建规则工具、岛卡无「总是允许(此 agent)」）。
// 高危形态 = 红样式警示块 + 影响面声明 + 两步确认（先例 = 身份文档编辑器，无 PIN）。
// context_mode 由后端从 agent trigger.kind 派生（表单结构性不可选）；这里只做读侧 dormant
// 对比提示（规则 contextMode ≠ 当前已保存 trigger 的派生值 → 「休眠」，不迁移不删）。

type PolicyArgKind = 'pin' | 'enum' | 'pattern' | 'path_within'
const POLICY_ARG_KINDS: PolicyArgKind[] = ['pin', 'enum', 'pattern', 'path_within']

interface PolicyArgSlot {
  kind: PolicyArgKind
  /** pin=字面值；enum=逗号分隔允许值；pattern=锚定 regex；path_within=绝对前缀。 */
  value: string
}

type ExecArgPart = { kind: 'pin'; value: string } | { kind: 'any' } | { kind: 'arg'; argKind: string }

/** 规则匹配的是什么（只读展示；放宽 = 删旧建新，无原地编辑）。 */
type RuleMatcherView =
  | { kind: 'tool'; name: string }
  | { kind: 'origin'; origin: string }
  | { kind: 'exec'; argv0: string; parts: ExecArgPart[] }
  | { kind: 'other'; raw: string }

function readRuleMatcher(rule: ExecPolicyRule): RuleMatcherView {
  const m = rule.matcher
  if (rule.capability === 'domain_write') {
    return { kind: 'tool', name: typeof m.tool === 'string' ? m.tool : '?' }
  }
  if (rule.capability === 'web') {
    // origin 服务端已归一入库（canonical scheme://host:port，rev3.1 §4.2 ①）→ 直接展示。
    return { kind: 'origin', origin: typeof m.origin === 'string' ? m.origin : '?' }
  }
  if (rule.capability === 'exec') {
    const tmpl = Array.isArray(m.argv_template) ? m.argv_template : []
    return {
      kind: 'exec',
      argv0: typeof m.argv0_realpath === 'string' ? m.argv0_realpath : '?',
      parts: tmpl.map((it): ExecArgPart => {
        const o = it as { pin?: unknown; any?: unknown; arg?: { kind?: unknown } }
        if (typeof o?.pin === 'string') return { kind: 'pin', value: o.pin }
        if (o?.any === true) return { kind: 'any' }
        return { kind: 'arg', argKind: typeof o?.arg?.kind === 'string' ? o.arg.kind : '' }
      })
    }
  }
  return { kind: 'other', raw: JSON.stringify(m) }
}

function execArgText(part: ExecArgPart, t: TFunction): string {
  if (part.kind === 'pin') return part.value
  if (part.kind === 'any') return t('agents.custom.policy.argAny')
  return enumLabel(t, 'agents.custom.policy.argKind', part.argKind, { onUnknown: 'generic' }).text
}

/** 一句话说规则管的是什么：开关的读屏名、失败提示里用。 */
function ruleMatcherText(view: RuleMatcherView, t: TFunction): string {
  if (view.kind === 'tool') return toolTitle(view.name, t).text
  if (view.kind === 'origin') return view.origin
  if (view.kind === 'exec') return [view.argv0, ...view.parts.map((p) => execArgText(p, t))].join(' ')
  return t('agents.custom.policy.otherRule')
}

/** 规则列表里的匹配内容：工具用人话名（原名在悬停提示），脚本参数拆成小块，认不出的规则给复制详情。 */
function RuleMatcher({ view }: { view: RuleMatcherView }): React.ReactElement {
  const { t } = useTranslation()
  if (view.kind === 'tool') {
    return (
      <HoverTip text={view.name}>
        <span className="text-aux text-ink-fg">{toolTitle(view.name, t).text}</span>
      </HoverTip>
    )
  }
  if (view.kind === 'origin') {
    return <span className="break-all font-mono text-meta text-ink-fg">{view.origin}</span>
  }
  if (view.kind === 'exec') {
    return (
      <span className="flex flex-wrap items-center gap-1">
        <span className="break-all font-mono text-meta text-ink-fg">{view.argv0}</span>
        {view.parts.map((part, i) => (
          <span
            key={i}
            className={cn(
              'rounded border border-ink-border-soft bg-ink-2 px-1.5 py-px text-ink-fg-2',
              part.kind === 'pin' ? 'break-all font-mono text-meta' : 'text-aux'
            )}
          >
            {execArgText(part, t)}
          </span>
        ))}
      </span>
    )
  }
  return (
    <span className="flex items-center gap-1.5 text-aux text-ink-fg-2">
      {t('agents.custom.policy.otherRule')}
      <CopyDetailsButton details={view.raw} />
    </span>
  )
}

/** 与设置页的执行策略列表共用：两处列的是同一批规则。 */
const POLICY_RULE_HIDE_SCOPE = 'exec-policy-rule'

export function AutomationPolicySection({
  agentId,
  agentTitle,
  triggerKind,
  writeToolChoices,
  mountedSkills,
  skillsMode,
  onSkillsChange
}: {
  agentId: string
  agentTitle: string
  /** 已保存 trigger 的 kind（dormant 对比基准 + 影响面文案；null = 无触发）。 */
  triggerKind: string | null
  /** domain_write 规则可选工具 = 5 个 domain_write 工具 ∩ 该 agent allowed_tools。 */
  writeToolChoices: string[]
  /** per-agent skill 挂载集（当前 state）+ 两态（defaults=展示默认挂载集，explicit=显式列表）。 */
  mountedSkills: string[]
  skillsMode: 'defaults' | 'explicit'
  /** 覆写挂载集（父层置 skillsDirty + skillsMode='explicit'）。 */
  onSkillsChange: (next: string[]) => void
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const api = useMailApi()
  const qc = useQueryClient()
  const derivedMode = deriveHeadlessMode(triggerKind)

  // skill 挂载多选数据源 = 统一 registry 投影（builtin + installed；owner 全局关掉的 skill 仍列出，
  // 但挂载不能复活它 —— fail 方向恒收窄，见 ADR §5.1）。graceful []（后端不可达 → 空态提示）。
  const skillsListQ = useQuery({
    queryKey: qk.agent.skillsRegistry(),
    queryFn: () => api.chat.listSkills(),
    staleTime: 60_000
  })
  const availableSkills = skillsListQ.data ?? []
  // 挂载多选可选项 = registry skill 名 ∪ 当前挂载集（后者兜住「默认集在 registry 名不同/已卸载
  // skill 仍显式挂载」的可见性 —— 未安装名效果为零但仍可见/可解绑，ADR §5.1 strict-effect）。
  const mountSkillNames = Array.from(
    new Set([...availableSkills.map((s) => s.name), ...mountedSkills])
  )

  const rulesQ = useQuery({
    queryKey: qk.policy.rules(agentId),
    queryFn: () => api.chat.listPolicyRules({ agentId })
  })
  const hidden = useDeferredHidden(POLICY_RULE_HIDE_SCOPE)
  const rules = (rulesQ.data ?? []).filter((rule) => !hidden.has(String(rule.id)))
  const ruleLists = [qk.policy.rules(agentId), qk.execPolicy.rules()]
  const refetchRules = (): Promise<unknown> =>
    Promise.all(ruleLists.map((queryKey) => qc.invalidateQueries({ queryKey })))

  const [formOpen, setFormOpen] = useState(false)
  // 一个都没挂时只留一行入口；点开或动过挂载后保持展开，免得取消最后一个时整块收回去。
  const [mountsOpen, setMountsOpen] = useState(false)
  const showMounts = mountsOpen || mountedSkills.length > 0
  // 没有规则时只留一行入口，说明和空态等点开新建再出现。
  const noRules = !rulesQ.isLoading && !rulesQ.isError && rules.length === 0
  // entrypoint 候选仅建 exec 规则需要；flag off（404）→ []，显示「还没有安装技能」。
  const entryQ = useQuery({
    queryKey: qk.policy.skillEntrypoints(),
    queryFn: () => api.chat.listSkillEntrypoints(),
    enabled: formOpen,
    staleTime: 60_000
  })
  const skills = entryQ.data ?? []

  const [capability, setCapability] = useState<'domain_write' | 'exec' | 'web'>('domain_write')
  const [tool, setTool] = useState('')
  // web 规则：owner 粘贴域名或完整 URL；提交 {v:1, origin} → 服务端归一入库（TS 不自实现归一，
  // rev3.1 D-fix-4 ④）→ 用返回行的 canonical origin 回显（refetchRules 后列表即显归一值）。
  const [origin, setOrigin] = useState('')
  const [skillName, setSkillName] = useState('')
  const [entryFile, setEntryFile] = useState('')
  const [interpreter, setInterpreter] = useState('')
  const [args, setArgs] = useState<PolicyArgSlot[]>([])
  const [pinCwd, setPinCwd] = useState(true)
  const [confirming, setConfirming] = useState(false)
  const [creating, setCreating] = useState(false)
  const [formErr, setFormErr] = useState<string | null>(null)

  const skill = skills.find((s) => s.name === skillName) ?? null
  const entryAbs = skill && entryFile ? `${skill.dir}/${entryFile}` : ''
  const actionSummary =
    capability === 'domain_write'
      ? tool && toolTitle(tool, t).text
      : capability === 'web'
        ? origin.trim()
        : `${interpreter.trim()} ${entryAbs}`.trim()
  const modeLabel = derivedMode
    ? t(`agents.custom.policy.mode.${derivedMode}`)
    : t('agents.custom.policy.mode.none')

  const resetForm = (): void => {
    setCapability('domain_write')
    setTool('')
    setOrigin('')
    setSkillName('')
    setEntryFile('')
    setInterpreter('')
    setArgs([])
    setPinCwd(true)
    setConfirming(false)
    setFormErr(null)
  }

  // 浅校验（必选项 / 绝对路径 / 位值非空 / origin 非空）；canonical origin 深校验（含 IDN/userinfo
  // 拒）在后端 _valid_origin 权威，400/422 detail 原样展示。
  const shallowFormError = (): string | null => {
    if (capability === 'domain_write') {
      return tool ? null : t('agents.custom.policy.errToolRequired')
    }
    if (capability === 'web') {
      return origin.trim() ? null : t('agents.custom.policy.errOriginRequired')
    }
    if (!skill || !entryFile) return t('agents.custom.policy.errEntryRequired')
    if (!interpreter.trim().startsWith('/')) return t('agents.custom.policy.errInterpreterAbs')
    if (args.some((a) => !a.value.trim())) return t('agents.custom.policy.errArgEmpty')
    return null
  }

  // 无 raw {any} 选项：尾位词汇 = pin | enum | pattern | path_within（ADR-004 §4.3）。
  const buildMatcher = (): Record<string, unknown> => {
    if (capability === 'domain_write') return { v: 1, tool }
    // web：提交 owner 输入的 origin/URL 原文，服务端 _normalize_origin 归一入库（TS 不自归一）。
    if (capability === 'web') return { v: 1, origin: origin.trim() }
    const tmpl: Record<string, unknown>[] = [{ pin: entryAbs }]
    for (const a of args) {
      const v = a.value.trim()
      if (a.kind === 'pin') tmpl.push({ pin: v })
      else if (a.kind === 'enum') {
        tmpl.push({
          arg: {
            kind: 'enum',
            values: v
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          }
        })
      } else if (a.kind === 'pattern') tmpl.push({ arg: { kind: 'pattern', regex: v } })
      else tmpl.push({ arg: { kind: 'path_within', prefix: v } })
    }
    const m: Record<string, unknown> = {
      v: 1,
      argv0_realpath: interpreter.trim(),
      argv_template: tmpl
    }
    if (pinCwd && skill) m.cwd_scope = skill.dir
    return m
  }

  const onCreateClick = (): void => {
    const v = shallowFormError()
    if (v) {
      setFormErr(v)
      return
    }
    setFormErr(null)
    setConfirming(true)
  }

  const onConfirmCreate = (): void => {
    setCreating(true)
    api.chat
      .createPolicyRule({ capability, matcher: buildMatcher(), agentId })
      .then(() => {
        setFormOpen(false)
        resetForm()
        void refetchRules()
      })
      .catch((e: unknown) => {
        setConfirming(false)
        setFormErr(t('agents.custom.policy.createFailed', { reason: describeError(e, t).message }))
      })
      .finally(() => setCreating(false))
  }

  const writeEnabled = (id: number, next: boolean): Promise<unknown> =>
    inOrder(`exec-policy-rule:${id}`, () => api.chat.setPolicyRuleEnabled(id, next))
  const withEnabled =
    (id: number, next: boolean) =>
    (current: ExecPolicyRule[]): ExecPolicyRule[] =>
      current.map((rule) => (rule.id === id ? { ...rule, enabled: next } : rule))

  const toggle = useOptimisticMutation({
    mutationFn: ({ rule, next }: { rule: ExecPolicyRule; next: boolean; restoring?: boolean }) =>
      writeEnabled(rule.id, next),
    optimistic: ({ rule, next }) =>
      ruleLists.map((queryKey) =>
        patchCache<ExecPolicyRule[]>(queryKey, withEnabled(rule.id, next))
      ),
    errorTitle: ({ rule, restoring }) =>
      restoring
        ? t('agents.custom.policy.restoreFailed')
        : t('settings.toggleFailed', { name: ruleMatcherText(readRuleMatcher(rule), t) }),
    onSuccess: (_data, { restoring }) => {
      if (restoring) toastSuccess(t('undo.done'))
    }
  })

  // 规则等于免审批，所以点下删除就先停用，撤销窗口内不再放行；窗口结束才真正删掉。
  const onDeleteRule = async (rule: ExecPolicyRule): Promise<void> => {
    const hide = { scope: POLICY_RULE_HIDE_SCOPE, ids: [rule.id] }
    setDeferredHidden(hide.scope, hide.ids, true)
    try {
      await writeEnabled(rule.id, false)
    } catch (error) {
      setDeferredHidden(hide.scope, hide.ids, false)
      toastFailure({ title: t('agents.custom.policy.deleteFailed'), error, t })
      void refetchRules()
      return
    }
    for (const queryKey of ruleLists) {
      qc.setQueryData<ExecPolicyRule[]>(
        queryKey,
        (current) => current && withEnabled(rule.id, false)(current)
      )
    }
    deferCommit({
      title: t('agents.custom.policy.deleted'),
      hide,
      commit: async () => {
        await ignoreNotFound(api.chat.deletePolicyRule(rule.id))
        await refetchRules()
      },
      undo: () => {
        if (rule.enabled) toggle.mutate({ rule, next: true, restoring: true })
        else toastSuccess(t('undo.done'))
      },
      undoneTitle: false,
      onError: (error) =>
        toastFailure({ title: t('agents.custom.policy.deleteFailedDisabled'), error, t })
    })
  }

  const smallBtn: React.CSSProperties = {
    fontFamily: 'inherit',
    fontSize: 12,
    padding: '4px 10px',
    borderRadius: 7,
    cursor: 'pointer',
    color: 'rgb(var(--ink-fg-2))',
    background: 'transparent',
    border: '1px solid rgb(var(--ink-border))'
  }
  const inputStyle: React.CSSProperties = {
    width: '100%',
    fontFamily: 'inherit',
    fontSize: 12.5,
    color: 'rgb(var(--ink-fg))',
    background: 'rgb(var(--ink-1) / 0.55)',
    border: '1px solid rgb(var(--ink-border))',
    borderRadius: 8,
    padding: '7px 10px'
  }

  return (
    <div>
      <div className="flex items-center" style={{ gap: 8, marginBottom: 4 }}>
        <label style={{ fontSize: 13, fontWeight: 500, color: 'rgb(var(--ink-fg))', flex: 1 }}>
          {t('agents.custom.policy.section')}
        </label>
        {!formOpen && (
          <button
            type="button"
            style={smallBtn}
            onClick={() => {
              // 唯一可选写工具 → 预选（省一次下拉；多选项时留空强制显式选择）。
              setTool(writeToolChoices.length === 1 ? writeToolChoices[0] : '')
              setFormOpen(true)
            }}
          >
            {t(noRules ? 'agents.custom.policy.addFirst' : 'agents.custom.policy.add')}
          </button>
        )}
      </div>
      {(formOpen || !noRules) && (
        <div
          style={{
            fontSize: 11.5,
            color: 'rgb(var(--ink-fg-3))',
            marginBottom: 9,
            lineHeight: 1.5
          }}
        >
          {t('agents.custom.policy.hint')}
        </div>
      )}

      {/* 规则列表 */}
      {noRules ? null : rules.length === 0 ? (
        <div
          style={{
            fontSize: 12.5,
            color: 'rgb(var(--ink-fg-3))',
            padding: '11px 13px',
            borderRadius: 9,
            background: 'rgb(var(--ink-1) / 0.5)',
            border: '1px solid rgb(var(--ink-border-soft))'
          }}
        >
          {rulesQ.isError ? (
            <QueryErrorState
              title={t('agents.custom.policy.loadError')}
              error={rulesQ.error}
              retryLabel={t('common.reload')}
              onRetry={() => void rulesQ.refetch()}
            />
          ) : rulesQ.isLoading ? (
            t('agents.custom.policy.loading')
          ) : (
            t('agents.custom.policy.empty')
          )}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {rules.map((rule) => {
            const dormant = rule.contextMode !== derivedMode
            return (
              <div
                key={rule.id}
                style={{
                  padding: '10px 12px',
                  borderRadius: 9,
                  background: 'rgb(var(--ink-1) / 0.5)',
                  border: '1px solid rgb(var(--ink-border-soft))'
                }}
              >
                <div className="flex items-center" style={{ gap: 8 }}>
                  <span
                    style={{
                      fontSize: 11,
                      padding: '2px 8px',
                      borderRadius: 5,
                      whiteSpace: 'nowrap',
                      color: 'rgb(var(--c-warn))',
                      background: 'rgb(var(--c-warn) / 0.12)',
                      border: '1px solid rgb(var(--c-warn) / 0.28)'
                    }}
                  >
                    {
                      enumLabel(t, 'agents.custom.policy.capability', rule.capability, {
                        onUnknown: 'generic'
                      }).text
                    }
                  </span>
                  <span style={{ flex: 1 }} />
                  <Switch
                    on={rule.enabled}
                    ariaLabel={t('agents.custom.policy.toggleAria', {
                      name: ruleMatcherText(readRuleMatcher(rule), t)
                    })}
                    onChange={(next) => toggle.mutate({ rule, next })}
                  />
                  <button
                    type="button"
                    aria-label={t('agents.custom.policy.delete')}
                    onClick={() => void onDeleteRule(rule)}
                    style={{
                      ...smallBtn,
                      color: 'rgb(var(--c-fail))',
                      borderColor: 'rgb(var(--c-fail) / 0.3)'
                    }}
                  >
                    {t('agents.custom.policy.delete')}
                  </button>
                </div>
                <div className="mt-1.5">
                  <RuleMatcher view={readRuleMatcher(rule)} />
                </div>
                <div style={{ fontSize: 11.5, color: 'rgb(var(--ink-fg-3))', marginTop: 3 }}>
                  {t('agents.custom.policy.hits', { n: rule.useCount })}
                  {rule.lastUsedAt && (
                    <span title={formatDate(rule.lastUsedAt, i18n.language)}>
                      {' · '}
                      {t('agents.custom.policy.lastUsed', {
                        time: formatRelativeTime(rule.lastUsedAt, i18n.language)
                      })}
                    </span>
                  )}
                </div>
                {dormant && (
                  <div
                    style={{
                      fontSize: 11.5,
                      color: 'rgb(var(--c-warn))',
                      marginTop: 5,
                      lineHeight: 1.5
                    }}
                  >
                    {t('agents.custom.policy.dormant')}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* 创建表单 */}
      {formOpen && (
        <div
          style={{
            marginTop: 10,
            padding: '12px 13px',
            borderRadius: 10,
            // 与上方规则行同一档控件层（分区卡是 ink-2，这里再用 ink-2 会与卡面同色）。
            background: 'rgb(var(--ink-1) / 0.5)',
            border: '1px solid rgb(var(--ink-border))',
            display: 'flex',
            flexDirection: 'column',
            gap: 10
          }}
        >
          <div className="seg" style={{ width: '100%' }}>
            {(['domain_write', 'exec', 'web'] as const).map((c) => (
              <button
                key={c}
                type="button"
                className={capability === c ? 'on' : ''}
                style={{ flex: 1, justifyContent: 'center' }}
                onClick={() => {
                  setCapability(c)
                  setConfirming(false)
                }}
              >
                {t(`agents.custom.policy.capability.${c}`)}
              </button>
            ))}
          </div>

          {/* context_mode 只读展示（自动派生，表单不可选） */}
          <div style={{ fontSize: 11.5, color: 'rgb(var(--ink-fg-3))', lineHeight: 1.5 }}>
            {t('agents.custom.policy.modeDerived', { mode: modeLabel })}
          </div>

          {capability === 'domain_write' &&
            (writeToolChoices.length === 0 ? (
              <div style={{ fontSize: 12, color: 'rgb(var(--ink-fg-3))', lineHeight: 1.5 }}>
                {t('agents.custom.policy.toolNone')}
              </div>
            ) : (
              <Select value={tool || undefined} onValueChange={setTool}>
                <SelectTrigger>
                  <SelectValue placeholder={t('agents.custom.policy.toolLabel')} />
                </SelectTrigger>
                <SelectContent className="z-[70]">
                  {writeToolChoices.map((name) => (
                    <SelectItem key={name} value={name}>
                      {toolTitle(name, t).text}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ))}

          {capability === 'exec' &&
            (entryQ.isError ? (
              <QueryErrorState
                title={t('settings.skills.loadError')}
                error={entryQ.error}
                retryLabel={t('common.reload')}
                retrying={entryQ.isFetching}
                onRetry={() => void entryQ.refetch()}
                className="py-4"
              />
            ) : entryQ.isPending ? (
              <div style={{ fontSize: 12, color: 'rgb(var(--ink-fg-3))', lineHeight: 1.5 }}>
                {t('common.loading')}
              </div>
            ) : skills.length === 0 ? (
              <div style={{ fontSize: 12, color: 'rgb(var(--ink-fg-3))', lineHeight: 1.5 }}>
                {t('agents.custom.policy.skillNone')}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <Select
                  value={skillName || undefined}
                  onValueChange={(v) => {
                    setSkillName(v)
                    setEntryFile('')
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder={t('agents.custom.policy.skillLabel')} />
                  </SelectTrigger>
                  <SelectContent className="z-[70]">
                    {skills.map((s) => (
                      <SelectItem key={s.name} value={s.name}>
                        {s.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {skill && (
                  <Select value={entryFile || undefined} onValueChange={setEntryFile}>
                    <SelectTrigger>
                      <SelectValue placeholder={t('agents.custom.policy.entryLabel')} />
                    </SelectTrigger>
                    <SelectContent className="z-[70]">
                      {skill.files.map((f) => (
                        <SelectItem key={f} value={f}>
                          {f}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                <input
                  type="text"
                  value={interpreter}
                  placeholder={t('agents.custom.policy.interpreterPlaceholder')}
                  onChange={(e) => setInterpreter(e.target.value)}
                  style={{ ...inputStyle, fontFamily: 'var(--font-mono, monospace)' }}
                />
                <div>
                  <div className="flex items-center" style={{ gap: 8, marginBottom: 6 }}>
                    <span style={{ fontSize: 12, color: 'rgb(var(--ink-fg-2))', flex: 1 }}>
                      {t('agents.custom.policy.argsLabel')}
                    </span>
                    <button
                      type="button"
                      style={smallBtn}
                      onClick={() => setArgs((prev) => [...prev, { kind: 'pattern', value: '' }])}
                    >
                      {t('agents.custom.policy.argAdd')}
                    </button>
                  </div>
                  <div
                    style={{
                      fontSize: 11.5,
                      color: 'rgb(var(--ink-fg-3))',
                      marginBottom: 6,
                      lineHeight: 1.5
                    }}
                  >
                    {t('agents.custom.policy.argsHint')}
                  </div>
                  {args.map((a, i) => (
                    <div key={i} className="flex items-center" style={{ gap: 6, marginBottom: 6 }}>
                      <select
                        value={a.kind}
                        aria-label={t('agents.custom.policy.argsLabel')}
                        onChange={(e) =>
                          setArgs((prev) =>
                            prev.map((x, j) =>
                              j === i ? { ...x, kind: e.target.value as PolicyArgKind } : x
                            )
                          )
                        }
                        style={{ ...inputStyle, width: 110, flexShrink: 0 }}
                      >
                        {POLICY_ARG_KINDS.map((k) => (
                          <option key={k} value={k}>
                            {t(`agents.custom.policy.argKind.${k}`)}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={a.value}
                        placeholder={t(`agents.custom.policy.argPlaceholder.${a.kind}`)}
                        onChange={(e) =>
                          setArgs((prev) =>
                            prev.map((x, j) => (j === i ? { ...x, value: e.target.value } : x))
                          )
                        }
                        style={{ ...inputStyle, fontFamily: 'var(--font-mono, monospace)' }}
                      />
                      <button
                        type="button"
                        style={smallBtn}
                        onClick={() => setArgs((prev) => prev.filter((_, j) => j !== i))}
                      >
                        {t('agents.custom.policy.argRemove')}
                      </button>
                    </div>
                  ))}
                </div>
                <label
                  className="flex items-center"
                  style={{ gap: 8, fontSize: 12, color: 'rgb(var(--ink-fg-2))', cursor: 'pointer' }}
                >
                  <Checkbox checked={pinCwd} onCheckedChange={setPinCwd} />
                  {t('agents.custom.policy.cwdPin')}
                </label>
              </div>
            ))}

          {capability === 'web' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <input
                type="text"
                value={origin}
                placeholder={t('agents.custom.policy.originPlaceholder')}
                onChange={(e) => setOrigin(e.target.value)}
                style={{ ...inputStyle, fontFamily: 'var(--font-mono, monospace)' }}
              />
              <div style={{ fontSize: 11.5, color: 'rgb(var(--ink-fg-3))', lineHeight: 1.5 }}>
                {t('agents.custom.policy.originHint')}
              </div>
            </div>
          )}

          {formErr && (
            <div
              style={{
                fontSize: 12,
                color: 'rgb(var(--c-fail))',
                padding: '8px 10px',
                borderRadius: 8,
                background: 'rgb(var(--c-fail) / 0.10)',
                border: '1px solid rgb(var(--c-fail) / 0.25)',
                wordBreak: 'break-word'
              }}
            >
              {formErr}
            </div>
          )}

          {/* 影响面确认（红样式，两步）：先例 = 身份文档编辑器高危形态，无 PIN。 */}
          {confirming && (
            <DangerBlock>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>
                {t('agents.custom.policy.warnTitle')}
              </div>
              {t('agents.custom.policy.warnBody', {
                agent: agentTitle,
                action: actionSummary,
                mode: modeLabel
              })}
            </DangerBlock>
          )}

          <div className="flex items-center" style={{ gap: 8 }}>
            <span style={{ flex: 1 }} />
            <button
              type="button"
              style={smallBtn}
              onClick={() => {
                setFormOpen(false)
                resetForm()
              }}
            >
              {t('agents.custom.policy.cancel')}
            </button>
            {confirming ? (
              <button
                type="button"
                disabled={creating}
                onClick={onConfirmCreate}
                style={{
                  fontFamily: 'inherit',
                  fontSize: 12.5,
                  fontWeight: 500,
                  padding: '6px 13px',
                  borderRadius: 8,
                  cursor: creating ? 'wait' : 'pointer',
                  color: 'rgb(var(--c-fail))',
                  background: 'rgb(var(--c-fail) / 0.12)',
                  border: '1px solid rgb(var(--c-fail) / 0.4)'
                }}
              >
                {t('agents.custom.policy.confirmCreate')}
              </button>
            ) : (
              <button
                type="button"
                onClick={onCreateClick}
                style={{
                  fontFamily: 'inherit',
                  fontSize: 12.5,
                  fontWeight: 500,
                  padding: '6px 13px',
                  borderRadius: 8,
                  cursor: 'pointer',
                  color: 'rgb(var(--c-cta-fg))',
                  background: 'rgb(var(--c-cta-bg))',
                  border: 0
                }}
              >
                {t('agents.custom.policy.create')}
              </button>
            )}
          </div>
        </div>
      )}

      {/* per-agent skill 挂载（S6 W3-3 §5.1）：多选 registry skill（builtin + installed）。未配置（NULL）
          = 默认挂载集（email/search/report），显式列表（含零挂载）verbatim；挂载不能复活全局关掉的 skill。 */}
      <div style={{ marginTop: 10 }}>
        <div className="flex items-baseline" style={{ gap: 8, marginBottom: 4 }}>
          <label style={{ fontSize: 13, fontWeight: 500, color: 'rgb(var(--ink-fg))' }}>
            {t('agents.custom.policy.mounts.label')}
          </label>
          {skillsMode === 'defaults' && (
            <span style={{ fontSize: 11.5, color: 'rgb(var(--ink-fg-3))' }}>
              {t('agents.custom.policy.mounts.defaultTag')}
            </span>
          )}
        </div>
        {showMounts && (
          <div
            style={{
              fontSize: 11.5,
              color: 'rgb(var(--ink-fg-3))',
              marginBottom: 9,
              lineHeight: 1.5
            }}
          >
            {t('agents.custom.policy.mounts.hint')}
          </div>
        )}
        {skillsListQ.isError && (
          <QueryErrorState
            title={t('agents.custom.policy.mounts.loadError')}
            error={skillsListQ.error}
            retrying={skillsListQ.isFetching}
            onRetry={() => void skillsListQ.refetch()}
            className="mb-2 py-3"
          />
        )}
        {mountSkillNames.length === 0 ? (
          skillsListQ.isError ? null : skillsListQ.isLoading ? (
            <Skeleton rows={1} width="1/2" />
          ) : (
            <div
              style={{
                fontSize: 12.5,
                color: 'rgb(var(--ink-fg-3))',
                padding: '11px 13px',
                borderRadius: 9,
                background: 'rgb(var(--ink-1) / 0.5)',
                border: '1px solid rgb(var(--ink-border-soft))'
              }}
            >
              {t('agents.custom.policy.skillNone')}
            </div>
          )
        ) : !showMounts ? (
          <div className="flex flex-wrap items-center gap-x-3 text-[12.5px] text-ink-fg-3">
            {t('agents.custom.policy.mounts.empty')}
            <TextButton onClick={() => setMountsOpen(true)}>
              {t('agents.custom.policy.mounts.add')}
            </TextButton>
          </div>
        ) : (
          <div className="flex items-center" style={{ gap: 8, flexWrap: 'wrap' }}>
            {mountSkillNames.map((name) => {
              const on = mountedSkills.includes(name)
              return (
                <button
                  key={name}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    setMountsOpen(true)
                    onSkillsChange(
                      on ? mountedSkills.filter((x) => x !== name) : [...mountedSkills, name]
                    )
                  }}
                  style={{
                    padding: '6px 11px',
                    borderRadius: 8,
                    fontFamily: 'var(--font-mono, monospace)',
                    fontSize: 12.5,
                    cursor: 'pointer',
                    color: on ? 'rgb(var(--c-accent))' : 'rgb(var(--ink-fg-2))',
                    background: on ? 'rgb(var(--c-accent) / 0.14)' : 'rgb(var(--ink-1) / 0.5)',
                    border: `1px solid ${on ? 'rgb(var(--c-accent))' : 'rgb(var(--ink-border))'}`
                  }}
                >
                  {name}
                </button>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
