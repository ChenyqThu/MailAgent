// Skills toggle list — react-query fetches the RESOLVED SkillSummary[] from the
// backend (GET /api/agent/skills: manifest ⋈ agent_config.db enable overrides).
// Toggling calls api.chat.setSkillEnabled (POST /api/agent/skills/{name}/enabled);
// the gateway re-reads /chat/config on a 15s TTL so the next chat turn sees the
// updated tool catalog. A one-time mount effect migrates any leftover localStorage overrides
// to the backend (PR5 — enablement SSoT moved off per-surface localStorage).

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'

import { Loader2 } from '@shared/components/icons'

import { useMailApi } from '@shared/hooks/useMailApi'
import { readSkillOverrides, writeSkillOverrides } from '@shared/lib/skill_overrides'
import { useSkillToggle } from '@shared/hooks/useSkillToggle'
import { cn } from '@shared/lib/cn'
import { offerUndo } from '@shared/lib/deferredCommit'
import { enumLabel } from '@shared/lib/enumLabel'
import { asWriteError } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { skillProblemText } from '@shared/lib/skillProblemText'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess } from '@shared/state/toast'
import type { MailApi, SkillSummary, SkillTrustRule } from '@shared/api/types'
import { CopyDetailsButton, QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@shared/components/ui/select'
import { Surface } from '@shared/components/ui/Surface'
import { Switch } from '@shared/components/ui/switch'
import { CollapseChevron, CollapsibleRegion } from '@shared/components/ui/collapsible'

import { Section } from '../parts/Section'
import { useSettingsDraft } from '../parts/pageDraft'
import { Row } from '../parts/Row'
import { NotionAgentSkillConfig } from './NotionAgentSkillConfig'
import { fetchAgentPluginsEnabled, fetchSkillCreatorEnabled, resolveApiBaseUrl, useEnvFlagIntent } from './shared'

// task 07-21 — skills that carry an inline per-skill config panel in their row's expand area. Today
// only notion_agent (bind agent / default model / doctor, moved out of 设置-AI). A row NOT listed
// here renders as a plain toggle Row (unchanged).
const CONFIG_PANELS: Record<string, () => React.ReactElement> = {
  notion_agent: NotionAgentSkillConfig
}

// PR5 — one-time migration of leftover localStorage skill overrides to the backend
// agent_config.db. The runtime now reads backend overrides (localStorage is only a
// transitional fallback in buildEngine); push each leftover toggle to the backend, then
// clear localStorage so it stops shadowing. Best-effort per skill (an unknown/renamed
// skill is skipped); cleared unconditionally afterward to avoid a re-push loop.
async function migrateLocalSkillOverrides(
  api: MailApi,
  invalidateSkills: () => Promise<unknown>
): Promise<void> {
  const local = readSkillOverrides()
  const names = Object.keys(local)
  if (names.length === 0) return
  for (const name of names) {
    try {
      await api.chat.setSkillEnabled(name, local[name])
    } catch {
      /* unknown skill / transient — skip; the clear below prevents a re-push loop */
    }
  }
  writeSkillOverrides({})
  await invalidateSkills()
}

const TRUST_STATE_KEYS: Record<SkillTrustRule['state'], string> = {
  trusted: 'settings.skills.trustState.trusted',
  stale: 'settings.skills.trustState.stale',
  revoked: 'settings.skills.trustState.revoked'
}

/** 权限范围代码（`email:read`）→ 人话；第三方技能自己声明的范围认不出时原样显示。 */
function scopeName(code: string, t: TFunction): string {
  // 「:」是 i18next 的命名空间分隔符，键里换成「_」。
  const label = enumLabel(t, 'settings.skills.scopeNames', code.replace(/:/g, '_'), {
    onUnknown: 'raw'
  })
  return label.known ? label.text : code
}

/** 技能行的标题，可展开和不可展开的行共用。 */
function SkillTitle({ skill }: { skill: SkillSummary }): React.ReactElement {
  return <span className={skill.available ? '' : 'opacity-60'}>{skill.title}</span>
}

/** 技能的问题说明，`details` 是后端给的原文。 */
function SkillProblem({
  kind,
  details,
  className
}: {
  kind: 'unavailable' | 'lastError'
  details: string
  className?: string
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <span className={cn('flex flex-wrap items-center gap-1.5', className)}>
      {skillProblemText(kind, details, t)}
      <CopyDetailsButton details={details} />
    </span>
  )
}

function UnavailableNote({ skill }: { skill: SkillSummary }): React.ReactElement | null {
  if (skill.available || !skill.unavailableReason) return null
  return <SkillProblem kind="unavailable" details={skill.unavailableReason} />
}

function LastErrorNote({ skill }: { skill: SkillSummary }): React.ReactElement | null {
  if (!skill.lastError) return null
  return <SkillProblem kind="lastError" details={skill.lastError} className="text-fail" />
}

/** 技能行标题下面的部分。`extraNote` 是个别技能的补充说明。可展开的行把它放在按钮里，
 *  按钮里不能再套「复制详情」，所以问题说明由那一行放到按钮外面（`problemsBelow`）。 */
function SkillDetail({
  skill,
  extraNote,
  problemsBelow = false
}: {
  skill: SkillSummary
  extraNote?: React.ReactNode
  problemsBelow?: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  const facts = [
    t('settings.skills.toolCount', { n: skill.toolCount }),
    skill.scopes.length > 0
      ? `${t('settings.skills.scopes')}: ${skill.scopes.map((code) => scopeName(code, t)).join(', ')}`
      : null,
    skill.sourceType === 'builtin'
      ? t('settings.skills.sourceBuiltin')
      : skill.sourceType === 'user_created'
        ? t('settings.skills.sourceUserCreated')
        : t('settings.skills.sourceThirdParty'),
    skill.sourceType !== 'builtin'
      ? t(
          skill.trustState
            ? TRUST_STATE_KEYS[skill.trustState]
            : 'settings.skills.trustState.none'
        )
      : null
  ].filter((fact): fact is string => Boolean(fact))
  return (
    <span className="flex flex-col gap-0.5">
      <span>{skill.description}</span>
      {problemsBelow ? null : <UnavailableNote skill={skill} />}
      {extraNote ? <span>{extraNote}</span> : null}
      <span className="flex flex-wrap items-center gap-x-1.5">
        {facts.map((fact, index) => (
          <React.Fragment key={index}>
            {index > 0 ? <span aria-hidden>·</span> : null}
            <span>{fact}</span>
          </React.Fragment>
        ))}
      </span>
      {problemsBelow ? null : <LastErrorNote skill={skill} />}
    </span>
  )
}

function parseList(value: string): string[] {
  return value
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean)
}

async function exportSkillPackage(name: string, format: 'skill' | 'plugin'): Promise<void> {
  const response = await fetch(
    `${resolveApiBaseUrl()}/agent/skills/${encodeURIComponent(name)}/export?format=${format}`,
    { credentials: 'include' }
  )
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: { code?: string; message?: string }
    } | null
    throw Object.assign(new Error(body?.error?.message ?? `export failed (${response.status})`), {
      code: body?.error?.code,
      httpStatus: response.status
    })
  }
  const url = URL.createObjectURL(await response.blob())
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `${name}-${format}.zip`
  anchor.click()
  URL.revokeObjectURL(url)
}

const PACKAGE_CHANGED = 'E_PACKAGE_CHANGED'
const TRUST_TEXTAREA_CLASS =
  'mt-1 w-full rounded-[var(--r-ctl)] border border-ink-border input-surface px-3 py-1.5 text-aux text-ink-fg transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 focus-visible:border-coral/60'

interface TrustForm {
  /** 空 = 用技能包里的第一个脚本。 */
  entrypoint: string
  argvPattern: string
  /** 空 = 用技能目录。 */
  cwdScope: string
  readScopes: string
  writeScopes: string
  networkMode: 'off' | 'gated'
  secretNames: string
}

const EMPTY_TRUST_FORM: TrustForm = {
  entrypoint: '',
  argvPattern: '',
  cwdScope: '',
  readScopes: '',
  writeScopes: '',
  networkMode: 'off',
  secretNames: ''
}

const NONE_EXPANDED: ReadonlySet<string> = new Set()

function SkillTrustPanel({ skill }: { skill: SkillSummary }): React.ReactElement | null {
  const { t } = useTranslation()
  const api = useMailApi()
  const qc = useQueryClient()
  const networkLabelId = React.useId()
  const { data: enabled } = useQuery({
    queryKey: qk.chat.config('skillCreatorEnabled'),
    queryFn: fetchSkillCreatorEnabled
  })
  const { data: pluginsEnabled } = useQuery({
    queryKey: qk.chat.config('agentPluginsEnabled'),
    queryFn: fetchAgentPluginsEnabled
  })
  const entrypointsQ = useQuery({
    queryKey: qk.policy.skillEntrypoints(),
    queryFn: () => api.chat.listSkillEntrypoints(),
    enabled: enabled === true
  })
  const trustQuery = useQuery({
    queryKey: qk.skillTrust(skill.name),
    queryFn: () => api.chat.listSkillTrust(skill.name),
    enabled: enabled === true && skill.sourceType !== 'builtin'
  })
  const trust = trustQuery.data
  const candidates = entrypointsQ.data?.find((item) => item.name === skill.name)
  const [form, setForm] = useSettingsDraft(`skill-trust/${skill.name}`, EMPTY_TRUST_FORM)
  const { argvPattern, cwdScope, readScopes, writeScopes, networkMode, secretNames } = form
  const patchForm = (patch: Partial<TrustForm>): void =>
    setForm((current) => ({ ...current, ...patch }))
  /** 正在进行的动作；同一时间只做一件，其余按钮先停用。 */
  const [busy, setBusy] = React.useState<string | null>(null)
  if (enabled !== true || skill.sourceType === 'builtin') return null
  const entrypoint =
    form.entrypoint || (candidates?.files[0] ? `${candidates.dir}/${candidates.files[0]}` : '')

  async function refreshTrust(): Promise<void> {
    await Promise.all([
      qc.invalidateQueries({ queryKey: qk.skillTrust(skill.name) }),
      qc.invalidateQueries({ queryKey: qk.skills() })
    ])
  }

  async function run(action: string, failedTitle: string, work: () => Promise<void>): Promise<void> {
    setBusy(action)
    try {
      await work()
    } catch (error) {
      toastFailure({ title: failedTitle, error, t })
    } finally {
      setBusy(null)
    }
  }

  function grant(): void {
    void run('grant', t('settings.skills.trustFailed', { name: skill.title }), async () => {
      await api.chat.grantSkillTrust(skill.name, entrypoint, {
        argvPattern: parseList(argvPattern),
        cwdScope: parseList(cwdScope || candidates?.dir || ''),
        readScopes: parseList(readScopes),
        writeScopes: parseList(writeScopes),
        networkMode,
        secretNames: parseList(secretNames)
      })
      toastSuccess(t('settings.skills.trustGranted', { name: skill.title }))
      await refreshTrust()
    })
  }

  // 重新授权会绑定当时的技能包内容，所以只在内容没变时才能撤销：授权前核对一次，授权后再核对
  // 绑定到的是不是原来那一版，不是就立刻收回。
  async function restoreTrust(item: SkillTrustRule): Promise<void> {
    const packageChanged = (): Error =>
      Object.assign(new Error('skill package changed'), { code: PACKAGE_CHANGED })
    const latest = await api.chat.listSkillTrust(skill.name)
    if (latest.currentPackageHash !== item.packageHash) throw packageChanged()
    // 取消之后又授权过的话，以新的授权范围为准。
    const regranted = latest.trusts.some(
      (other) => other.state === 'trusted' && other.entrypoint === item.entrypoint
    )
    if (regranted) return
    const restored = await api.chat.grantSkillTrust(skill.name, item.entrypoint, item.policy)
    if (restored.packageHash !== item.packageHash) {
      await api.chat.revokeSkillTrust(skill.name, restored.id)
      throw packageChanged()
    }
  }

  function revoke(item: SkillTrustRule): void {
    void run(item.id, t('settings.skills.revokeFailed', { name: skill.title }), async () => {
      await api.chat.revokeSkillTrust(skill.name, item.id)
      const title = t('settings.skills.trustRevoked', { name: skill.title })
      if (item.state === 'trusted' && item.packageHash === trust?.currentPackageHash) {
        offerUndo({
          title,
          undo: () => restoreTrust(item),
          onUndone: () => void refreshTrust(),
          onUndoError: (error) => {
            toastFailure({
              title: t('settings.skills.trustRestoreFailed', { name: skill.title }),
              error,
              t,
              detail:
                asWriteError(error).code === PACKAGE_CHANGED
                  ? t('settings.skills.trustRestoreStale')
                  : undefined
            })
            void refreshTrust()
          }
        })
      } else {
        toastSuccess(title)
      }
      await refreshTrust()
    })
  }

  function download(format: 'skill' | 'plugin'): void {
    void run(format, t('settings.skills.exportFailed', { name: skill.title }), async () => {
      await exportSkillPackage(skill.name, format)
      toastSuccess(t('settings.skills.exported', { name: skill.title }))
    })
  }

  return (
    <Surface className="mb-2.5 space-y-2.5 text-aux">
      {pluginsEnabled === true && skill.installDir ? (
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="secondary"
            pending={busy === 'skill'}
            disabled={busy !== null && busy !== 'skill'}
            onClick={() => download('skill')}
          >
            {t('settings.skills.exportSkill')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            pending={busy === 'plugin'}
            disabled={busy !== null && busy !== 'plugin'}
            onClick={() => download('plugin')}
          >
            {t('settings.skills.exportPlugin')}
          </Button>
        </div>
      ) : null}
      <div>
        {t('settings.skills.currentHash')}:{' '}
        {trustQuery.isPending ? (
          <span className="text-ink-fg-2">{t('settings.skills.loading')}</span>
        ) : (
          <PackageHash hash={trust?.currentPackageHash ?? null} />
        )}
      </div>
      {entrypointsQ.isError ? (
        <div className="flex items-center justify-between gap-2 text-fail">
          <span>{t('settings.skills.entrypointLoadError')}</span>
          <Button size="sm" variant="secondary" onClick={() => void entrypointsQ.refetch()}>
            {t('common.reload')}
          </Button>
        </div>
      ) : null}
      <Select value={entrypoint} onValueChange={(value) => patchForm({ entrypoint: value })} disabled={!candidates?.files.length}>
        <SelectTrigger aria-label={t('settings.skills.entrypoint')}>
          <SelectValue
            placeholder={
              entrypointsQ.isPending
                ? t('settings.skills.loading')
                : entrypointsQ.isError
                  ? t('settings.skills.entrypointLoadError')
                  : t('settings.skills.noEntrypoint')
            }
          />
        </SelectTrigger>
        <SelectContent>
          {(candidates?.files ?? []).map((file) => {
            const value = `${candidates?.dir}/${file}`
            return (
              <SelectItem key={value} value={value}>
                {file}
              </SelectItem>
            )
          })}
        </SelectContent>
      </Select>
      <div className="grid gap-2 sm:grid-cols-2">
        <label>
          {t('settings.skills.argvPattern')}
          <textarea
            value={argvPattern}
            onChange={(event) => patchForm({ argvPattern: event.target.value })}
            className={TRUST_TEXTAREA_CLASS}
          />
        </label>
        <label>
          {t('settings.skills.cwdScope')}
          <Input
            value={cwdScope || candidates?.dir || ''}
            onChange={(event) => patchForm({ cwdScope: event.target.value })}
            className="mt-1"
          />
        </label>
        <label>
          {t('settings.skills.readScopes')}
          <Input
            value={readScopes}
            onChange={(event) => patchForm({ readScopes: event.target.value })}
            className="mt-1"
          />
        </label>
        <label>
          {t('settings.skills.writeScopes')}
          <Input
            value={writeScopes}
            onChange={(event) => patchForm({ writeScopes: event.target.value })}
            className="mt-1"
          />
        </label>
        <div>
          <span id={networkLabelId}>{t('settings.skills.networkMode')}</span>
          <Select
            value={networkMode}
            onValueChange={(value) => patchForm({ networkMode: value as 'off' | 'gated' })}
          >
            <SelectTrigger aria-labelledby={networkLabelId} className="mt-1">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="off">{t('settings.skills.networkModeOff')}</SelectItem>
              <SelectItem value="gated">{t('settings.skills.networkModeGated')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <label>
          {t('settings.skills.secretNames')}
          <Input
            value={secretNames}
            onChange={(event) => patchForm({ secretNames: event.target.value })}
            className="mt-1"
          />
        </label>
      </div>
      <p className="text-ink-fg-2">{t('settings.skills.trustScopeNote')}</p>
      <Button
        size="sm"
        variant="secondary"
        disabled={!entrypoint || busy !== null}
        onClick={grant}
      >
        {busy === 'grant' ? <Loader2 className="animate-spin" /> : null}
        {t('settings.skills.trustVersion')}
      </Button>
      {trustQuery.isError ? (
        <div className="flex items-center justify-between gap-2 text-fail">
          <span>{t('settings.skills.trustLoadError')}</span>
          <Button size="sm" variant="secondary" onClick={() => void trustQuery.refetch()}>
            {t('common.reload')}
          </Button>
        </div>
      ) : null}
      {trust && trust.trusts.length > 0 ? (
        <div className="divide-y divide-[var(--hairline)]">
          {trust.trusts.map((item) => (
            <div key={item.id} className="flex items-center justify-between gap-2 py-1.5">
              <span className="min-w-0 break-all">
                {t(TRUST_STATE_KEYS[item.state])} · <PackageHash hash={item.packageHash} /> ·{' '}
                <span className="font-mono">{item.entrypoint}</span>
              </span>
              {item.revokedAt == null ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-fail"
                  pending={busy === item.id}
                  disabled={busy !== null && busy !== item.id}
                  onClick={() => revoke(item)}
                >
                  {t('settings.skills.revokeTrust')}
                </Button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </Surface>
  )
}

/** 包哈希只露前 12 位，完整值在提示里。 */
function PackageHash({ hash }: { hash: string | null }): React.ReactElement {
  if (!hash) return <code>—</code>
  return (
    <HoverTip text={hash} portal className="inline-flex">
      <code>{hash.slice(0, 12)}</code>
    </HoverTip>
  )
}

/** task 07-22 — per-skill clarification note (null for skills without one):
 *  · calendar: the toggle governs the outward Skill Delivery API + advertisedSkills only; the 5
 *    chat calendar tools are controlled by the calendar env flag (系统能力 区), NOT this toggle.
 *  · notion_agent: when the master flag MAILAGENT_NOTION_AGENT_TOOL is off, the gateway won't
 *    register notion_agent_chat even if the skill toggle is on (灭活标注).
 *  · skill_creator / custom_agent: the pill counts Skill Delivery API tools; their gateway chat
 *    tool approval profiles live in the Connectors console. */
function useSkillExtraNote(): (skill: SkillSummary) => React.ReactNode {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const notionMasterEnabled = useEnvFlagIntent('MAILAGENT_NOTION_AGENT_TOOL', true)
  function skillExtraNote(skill: SkillSummary): React.ReactNode {
    if (skill.name === 'calendar') return t('settings.skills.calendarChatNote')
    if (skill.name === 'notion_agent' && !notionMasterEnabled)
      return t('settings.skills.notionAgentMasterOff')
    if (skill.name === 'skill_creator')
      return (
        <button
          type="button"
          className="rounded-[var(--r-small)] text-left underline decoration-ink-border underline-offset-2 hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/60"
          onClick={() => void navigate({ to: '/connectors', search: { item: 'builtin:supply' } })}
        >
          {t('settings.skills.skillCreatorChatNote')}
        </button>
      )
    if (skill.name === 'custom_agent')
      return (
        <button
          type="button"
          className="rounded-[var(--r-small)] text-left underline decoration-ink-border underline-offset-2 hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/60"
          onClick={() => void navigate({ to: '/connectors', search: { item: 'builtin:agents' } })}
        >
          {t('settings.skills.customAgentChatNote')}
        </button>
      )
    return null
  }
  return skillExtraNote
}

export function SkillsSection(): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const qc = useQueryClient()
  const extraNoteFor = useSkillExtraNote()

  const {
    data: skills,
    isLoading,
    isLoadingError,
    error,
    refetch
  } = useQuery<SkillSummary[]>({
    queryKey: qk.skills(),
    queryFn: () => api.chat.listSkills()
  })

  // 信任面板只在技能创建开着时才有内容（SkillTrustPanel 里同一个查询）。
  const { data: creatorEnabled } = useQuery({
    queryKey: qk.chat.config('skillCreatorEnabled'),
    queryFn: fetchSkillCreatorEnabled,
    meta: { optional: '只决定行上要不要给展开箭头；读不到就不给，信任面板本来也不显示' }
  })

  // task 07-21 — which config-panel rows are expanded (only rows in CONFIG_PANELS get a chevron).
  const [expanded, setExpanded] = useSettingsDraft('skills-expanded', NONE_EXPANDED)

  // Run the one-time localStorage→backend override migration once on mount.
  React.useEffect(() => {
    void migrateLocalSkillOverrides(api, () => qc.invalidateQueries({ queryKey: qk.skills() }))
  }, [api, qc])

  // S3 — the gateway re-reads /chat/config on a 15s TTL, so the toggle reaches the
  // tool catalog without any client-side engine invalidation.
  const toggle = useSkillToggle()

  function toggleExpanded(name: string): void {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }

  const rows: React.ReactNode = (() => {
    if (isLoading) {
      return (
        <div className="flex items-center gap-2 py-2.5 text-aux text-ink-fg-2">
          <Loader2 className="size-3.5 animate-spin shrink-0" />
          {t('settings.skills.loading')}
        </div>
      )
    }
    // 只在手上没有列表时换成失败态；已经显示着的列表，后台重读失败（比如拨完开关的那次重读）不收走。
    if (isLoadingError) {
      return (
        <QueryErrorState
          title={t('settings.skills.loadError')}
          error={error}
          retryLabel={t('common.reload')}
          onRetry={() => void refetch()}
        />
      )
    }
    if (!skills) return null
    return skills.map((skill) => {
      const ConfigPanel = CONFIG_PANELS[skill.name]
      const extraNote = extraNoteFor(skill)
      // 出错信息在行内说明里，不在展开区：只有配置面板或信任面板时才给展开箭头。
      const hasDetails =
        Boolean(ConfigPanel) || (skill.sourceType !== 'builtin' && creatorEnabled === true)
      if (!hasDetails) {
        // Plain toggle row (unchanged) — no config panel for this skill.
        return (
          <Row
            key={skill.name}
            label={<SkillTitle skill={skill} />}
            helper={<SkillDetail skill={skill} extraNote={extraNote} />}
          >
            <Switch
              checked={skill.enabled}
              onCheckedChange={(next) => toggle(skill, next)}
              aria-label={t('settings.skills.toggleAria', { name: skill.title })}
            />
          </Row>
        )
      }
      // Expandable row: a chevron-toggle header (label/helper) + the Switch, with the per-skill
      // config panel in the collapsible body. The header's label area is the toggle button; the
      // Switch stays a sibling (never nested inside the button).
      const isOpen = expanded.has(skill.name)
      const bodyId = `skill-config-${skill.name}`
      return (
        <div key={skill.name}>
          <div className="flex items-center gap-4 py-2.5">
            <div className="min-w-0 flex-1">
              <button
                type="button"
                onClick={() => toggleExpanded(skill.name)}
                aria-expanded={isOpen}
                aria-controls={bodyId}
                className="-my-1 flex w-full items-start gap-2 rounded-[var(--r-small)] py-1 text-left transition-colors duration-fast hover:bg-ink-fg/[0.025] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/60"
              >
                <CollapseChevron expanded={isOpen} size={16} className="mt-0.5 text-ink-fg-2" />
                <span className="min-w-0 flex-1">
                  <span className="block text-body text-ink-fg">
                    <SkillTitle skill={skill} />
                  </span>
                  <span className="block text-aux text-ink-fg-2">
                    <SkillDetail skill={skill} extraNote={extraNote} problemsBelow />
                  </span>
                </span>
              </button>
              <div className="mt-1.5 flex flex-col gap-0.5 pl-6 text-aux text-ink-fg-2 empty:hidden">
                <UnavailableNote skill={skill} />
                <LastErrorNote skill={skill} />
              </div>
            </div>
            <div className="shrink-0">
              <Switch
                checked={skill.enabled}
                onCheckedChange={(next) => toggle(skill, next)}
                aria-label={t('settings.skills.toggleAria', { name: skill.title })}
              />
            </div>
          </div>
          <CollapsibleRegion expanded={isOpen} id={bodyId}>
            {ConfigPanel ? <ConfigPanel /> : null}
            <SkillTrustPanel skill={skill} />
          </CollapsibleRegion>
        </div>
      )
    })
  })()

  return (
    <Section helper={t('settings.skills.desc')}>{rows}</Section>
  )
}
