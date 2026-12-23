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
import { Trash2 } from '@shared/components/icons'
import { Row } from '@shared/components/settings/parts/Row'
import { Section } from '@shared/components/settings/parts/Section'
import { SettingSelect } from '@shared/components/settings/parts/SettingSelect'
import { Button } from '@shared/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'
import { Input } from '@shared/components/ui/input'
import { SegmentedControl } from '@shared/components/ui/segmented'
import { Switch } from '@shared/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@shared/components/ui/select'
import { CheckGroup, CheckItem, TextButton } from '../settings/controls'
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

type ExecArgPart =
  | { kind: 'pin'; value: string }
  | { kind: 'any' }
  | { kind: 'arg'; argKind: string }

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
  if (view.kind === 'exec')
    return [view.argv0, ...view.parts.map((p) => execArgText(p, t))].join(' ')
  return t('agents.custom.policy.otherRule')
}

/** 规则列表里的匹配内容：工具用人话名（原名在悬停提示），脚本参数拆成小块，认不出的规则给复制详情。 */
function RuleMatcher({ view }: { view: RuleMatcherView }): React.ReactElement {
  const { t } = useTranslation()
  if (view.kind === 'tool') {
    return (
      <HoverTip text={view.name}>
        <span>{toolTitle(view.name, t).text}</span>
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
              'rounded-[var(--r-small)] bg-ink-fg/5 px-1.5 py-px text-ink-fg-2',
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
  const { t } = useTranslation()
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
        closeForm()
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

  const presetTool = writeToolChoices.length === 1 ? writeToolChoices[0] : ''
  const formDirty =
    tool !== presetTool ||
    origin !== '' ||
    skillName !== '' ||
    interpreter !== '' ||
    args.length > 0
  const closeForm = (): void => {
    setFormOpen(false)
    resetForm()
  }

  return (
    <>
      <section aria-label={t('agents.custom.policy.section')}>
        <Section
          title={t('agents.custom.policy.section')}
          helper={t('agents.custom.policy.hint')}
          meta={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="-mr-2.5"
              onClick={() => {
                // 唯一可选写工具 → 预选（省一次下拉；多选项时留空强制显式选择）。
                setTool(presetTool)
                setFormOpen(true)
              }}
            >
              {t('agents.custom.policy.add')}
            </Button>
          }
        >
          {rulesQ.isError && rules.length === 0 ? (
            <QueryErrorState
              title={t('agents.custom.policy.loadError')}
              error={rulesQ.error}
              retryLabel={t('common.reload')}
              onRetry={() => void rulesQ.refetch()}
            />
          ) : rules.length === 0 ? (
            <p className="py-2.5 text-aux text-ink-fg-2">
              {t(rulesQ.isLoading ? 'agents.custom.policy.loading' : 'agents.custom.policy.empty')}
            </p>
          ) : (
            rules.map((rule) => (
              <RuleRow
                key={rule.id}
                rule={rule}
                dormant={rule.contextMode !== derivedMode}
                onToggle={(next) => toggle.mutate({ rule, next })}
                onDelete={() => void onDeleteRule(rule)}
              />
            ))
          )}
        </Section>
      </section>

      {/* per-agent skill 挂载（S6 W3-3 §5.1）：多选 registry skill（builtin + installed）。未配置（NULL）
          = 默认挂载集（email/search/report），显式列表（含零挂载）verbatim；挂载不能复活全局关掉的 skill。 */}
      <section aria-label={t('agents.custom.policy.mounts.label')}>
        <Section
          title={t('agents.custom.policy.mounts.label')}
          meta={skillsMode === 'defaults' ? t('agents.custom.policy.mounts.defaultTag') : undefined}
          helper={showMounts ? t('agents.custom.policy.mounts.hint') : undefined}
        >
          {skillsListQ.isError && (
            <QueryErrorState
              title={t('agents.custom.policy.mounts.loadError')}
              error={skillsListQ.error}
              retrying={skillsListQ.isFetching}
              onRetry={() => void skillsListQ.refetch()}
              className="py-3"
            />
          )}
          {mountSkillNames.length === 0 ? (
            skillsListQ.isError ? null : skillsListQ.isLoading ? (
              <div className="py-2.5">
                <Skeleton rows={1} width="1/2" />
              </div>
            ) : (
              <p className="py-2.5 text-aux text-ink-fg-2">{t('agents.custom.policy.skillNone')}</p>
            )
          ) : !showMounts ? (
            <div className="flex flex-wrap items-center gap-x-3 py-2.5 text-aux text-ink-fg-2">
              {t('agents.custom.policy.mounts.empty')}
              <TextButton onClick={() => setMountsOpen(true)}>
                {t('agents.custom.policy.mounts.add')}
              </TextButton>
            </div>
          ) : (
            <div className="py-2.5">
              <CheckGroup
                label={t('agents.custom.policy.mounts.label')}
                options={mountSkillNames.map((name) => ({ value: name, label: name }))}
                selected={mountedSkills}
                onChange={(next) => {
                  setMountsOpen(true)
                  onSkillsChange(next)
                }}
              />
            </div>
          )}
        </Section>
      </section>

      <Dialog open={formOpen} onOpenChange={(open) => !open && closeForm()}>
        <DialogContent
          dismiss={{ dirty: formDirty }}
          className="max-h-[85vh] max-w-[580px] grid-rows-[auto_minmax(0,1fr)_auto]"
        >
          <DialogHeader>
            <DialogTitle>{t('agents.custom.policy.addFirst')}</DialogTitle>
            {/* context_mode 只读展示（自动派生，表单不可选） */}
            <DialogDescription>
              {t('agents.custom.policy.modeDerived', { mode: modeLabel })}
            </DialogDescription>
          </DialogHeader>

          <div className="scrollbar-thin -mx-1 flex min-h-0 flex-col gap-4 overflow-y-auto px-1 pb-1">
            <SegmentedControl
              value={capability}
              onChange={(next) => {
                setCapability(next)
                setConfirming(false)
              }}
              ariaLabel={t('agents.custom.policy.kindLabel')}
              options={(['domain_write', 'exec', 'web'] as const).map((value) => ({
                value,
                label: t(`agents.custom.policy.capability.${value}`)
              }))}
              className="self-start"
            />

            {capability === 'domain_write' &&
              (writeToolChoices.length === 0 ? (
                <p className="text-aux text-ink-fg-2">{t('agents.custom.policy.toolNone')}</p>
              ) : (
                <FormField label={t('agents.custom.policy.toolLabel')}>
                  <PickOne
                    label={t('agents.custom.policy.toolLabel')}
                    value={tool}
                    onChange={setTool}
                    options={writeToolChoices.map((name) => ({
                      value: name,
                      label: toolTitle(name, t).text
                    }))}
                  />
                </FormField>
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
                <p className="text-aux text-ink-fg-2">{t('common.loading')}</p>
              ) : skills.length === 0 ? (
                <p className="text-aux text-ink-fg-2">{t('agents.custom.policy.skillNone')}</p>
              ) : (
                <>
                  <FormField label={t('agents.custom.policy.skillLabel')}>
                    <PickOne
                      label={t('agents.custom.policy.skillLabel')}
                      value={skillName}
                      onChange={(v) => {
                        setSkillName(v)
                        setEntryFile('')
                      }}
                      options={skills.map((s) => ({ value: s.name, label: s.name }))}
                    />
                  </FormField>
                  {skill && (
                    <FormField label={t('agents.custom.policy.entryLabel')}>
                      <PickOne
                        label={t('agents.custom.policy.entryLabel')}
                        value={entryFile}
                        onChange={setEntryFile}
                        options={skill.files.map((f) => ({ value: f, label: f }))}
                      />
                    </FormField>
                  )}
                  <FormField label={t('agents.custom.policy.interpreterLabel')}>
                    <Input
                      type="text"
                      value={interpreter}
                      aria-label={t('agents.custom.policy.interpreterLabel')}
                      placeholder={t('agents.custom.policy.interpreterPlaceholder')}
                      onChange={(e) => setInterpreter(e.target.value)}
                      className="font-mono"
                    />
                  </FormField>
                  <FormField
                    label={t('agents.custom.policy.argsLabel')}
                    hint={t('agents.custom.policy.argsHint')}
                  >
                    <div className="flex flex-col items-start gap-2">
                      {args.map((a, i) => (
                        <div key={i} className="flex w-full items-center gap-2">
                          <SettingSelect<PolicyArgKind>
                            value={a.kind}
                            ariaLabel={t('agents.custom.policy.argKindLabel', { n: i + 1 })}
                            onChange={(kind) =>
                              setArgs((prev) => prev.map((x, j) => (j === i ? { ...x, kind } : x)))
                            }
                            options={POLICY_ARG_KINDS.map((k) => ({
                              value: k,
                              label: t(`agents.custom.policy.argKind.${k}`)
                            }))}
                            className="shrink-0"
                          />
                          <Input
                            type="text"
                            value={a.value}
                            aria-label={t('agents.custom.policy.argValueLabel', { n: i + 1 })}
                            placeholder={t(`agents.custom.policy.argPlaceholder.${a.kind}`)}
                            onChange={(e) =>
                              setArgs((prev) =>
                                prev.map((x, j) => (j === i ? { ...x, value: e.target.value } : x))
                              )
                            }
                            className="min-w-0 flex-1 font-mono"
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setArgs((prev) => prev.filter((_, j) => j !== i))}
                          >
                            {t('agents.custom.policy.argRemove')}
                          </Button>
                        </div>
                      ))}
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => setArgs((prev) => [...prev, { kind: 'pattern', value: '' }])}
                      >
                        {t('agents.custom.policy.argAdd')}
                      </Button>
                    </div>
                  </FormField>
                  <CheckItem checked={pinCwd} onChange={setPinCwd}>
                    {t('agents.custom.policy.cwdPin')}
                  </CheckItem>
                </>
              ))}

            {capability === 'web' && (
              <FormField
                label={t('agents.custom.policy.originLabel')}
                hint={t('agents.custom.policy.originHint')}
              >
                <Input
                  type="text"
                  value={origin}
                  aria-label={t('agents.custom.policy.originLabel')}
                  placeholder={t('agents.custom.policy.originPlaceholder')}
                  onChange={(e) => setOrigin(e.target.value)}
                  className="font-mono"
                />
              </FormField>
            )}
          </div>

          <div className="flex flex-col gap-3">
            {formErr && (
              <p role="alert" className="break-words text-aux text-fail">
                {formErr}
              </p>
            )}
            {/* 影响面确认（红样式，两步）：先例 = 身份文档编辑器高危形态，无 PIN。 */}
            {confirming && (
              <DangerBlock>
                <div className="mb-1 font-semibold">{t('agents.custom.policy.warnTitle')}</div>
                {t('agents.custom.policy.warnBody', {
                  agent: agentTitle,
                  action: actionSummary,
                  mode: modeLabel
                })}
              </DangerBlock>
            )}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={closeForm}>
                {t('agents.custom.policy.cancel')}
              </Button>
              {confirming ? (
                <Button
                  type="button"
                  variant="destructive"
                  pending={creating}
                  onClick={onConfirmCreate}
                >
                  {t('agents.custom.policy.confirmCreate')}
                </Button>
              ) : (
                <Button type="button" onClick={onCreateClick}>
                  {t('agents.custom.policy.create')}
                </Button>
              )}
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** 一条规则：第一行管什么，第二行命中次数、上次、是否休眠；右侧开关和删除。 */
function RuleRow({
  rule,
  dormant,
  onToggle,
  onDelete
}: {
  rule: ExecPolicyRule
  dormant: boolean
  onToggle: (next: boolean) => void
  onDelete: () => void
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const view = readRuleMatcher(rule)
  const kind = enumLabel(t, 'agents.custom.policy.capability', rule.capability, {
    onUnknown: 'generic'
  })
  return (
    <Row
      label={
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-aux text-ink-fg-2">{kind.text}</span>
          <RuleMatcher view={view} />
        </span>
      }
      helper={
        <>
          <span className="tabular-nums">
            {t('agents.custom.policy.hits', { n: rule.useCount })}
          </span>
          {rule.lastUsedAt && (
            <span title={formatDate(rule.lastUsedAt, i18n.language)}>
              {' · '}
              {t('agents.custom.policy.lastUsed', {
                time: formatRelativeTime(rule.lastUsedAt, i18n.language)
              })}
            </span>
          )}
          {dormant && ` · ${t('agents.custom.policy.dormant')}`}
        </>
      }
    >
      <div className="flex items-center gap-1">
        <Switch
          checked={rule.enabled}
          aria-label={t('agents.custom.policy.toggleAria', { name: ruleMatcherText(view, t) })}
          onCheckedChange={onToggle}
          className="mr-1"
        />
        <HoverTip asChild text={t('agents.custom.policy.delete')}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="size-7 px-0"
            aria-label={t('agents.custom.policy.delete')}
            onClick={onDelete}
          >
            <Trash2 aria-hidden className="size-3.5" />
          </Button>
        </HoverTip>
      </div>
    </Row>
  )
}

function FormField({
  label,
  hint,
  children
}: {
  label: string
  hint?: string
  children: React.ReactNode
}): React.ReactElement {
  return (
    <div>
      <div className="mb-1.5 text-aux text-ink-fg">{label}</div>
      {children}
      {hint && <p className="mt-1.5 text-aux text-ink-fg-2">{hint}</p>}
    </div>
  )
}

/** 整行宽的下拉，没选时显示「请选择」。 */
function PickOne({
  label,
  value,
  options,
  onChange
}: {
  label: string
  value: string
  options: { value: string; label: string }[]
  onChange: (next: string) => void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={label}>
        <SelectValue placeholder={t('agents.custom.policy.choose')} />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
