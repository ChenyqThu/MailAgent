import * as React from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import { useMailApi } from '@shared/hooks/useMailApi'
import type { AgentPluginImportResult, SkillDraftSummary } from '@shared/api/types'
import { CopyDetailsButton, QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { Loader2 } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { CollapseChevron } from '@shared/components/ui/collapsible'
import { Disclosure } from '@shared/components/ui/Disclosure'
import { StatusText } from '@shared/components/ui/StatusText'
import { Surface } from '@shared/components/ui/Surface'
import { deferCommit, useDeferredHidden } from '@shared/lib/deferredCommit'
import { describeError, errorKindOf } from '@shared/lib/describeError'
import { enumLabel } from '@shared/lib/enumLabel'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { useToastStore } from '@shared/state/toast'
import { AI_TAB_ANCHOR_IDS, scrollToAnchorWhenReady } from '../aiTabAnchors'
import { Section } from '../parts/Section'
import { fetchAgentPluginsEnabled, fetchSkillCreatorEnabled } from './shared'

const SKILL_DRAFT_HIDE_SCOPE = 'skill-draft'
/** 导入结果里每个技能的状态 → settings.skillDrafts.status 下的文案。 */
const PLUGIN_ITEM_STATUS: Record<AgentPluginImportResult['skills'][number]['status'], string> = {
  ready: 'valid',
  invalid: 'invalid',
  unsupported: 'unsupported'
}
const PUBLISHED_TOAST_MS = 8_000

interface DraftIssue {
  key: string
  vars?: Record<string, string>
  /** 出问题的文件或目录；说不清位置时为 null。 */
  location: string | null
}

const TEST_CASE_KEYS: Record<string, string> = {
  positive: 'testsPositive',
  negative: 'testsNegative',
  'expected output': 'testsExpected'
}

/** 后端 validate_draft 的英文错误句 → 一条可读的问题。认不出的句子归为「其他」，原文留在技术详情里。 */
function draftIssue(raw: string): DraftIssue {
  let m: RegExpExecArray | null
  if (raw.startsWith('SKILL.md is required')) return { key: 'skillMdEmpty', location: 'SKILL.md' }
  if (raw.startsWith('manifest validation failed'))
    return { key: 'manifestInvalid', location: 'manifest.json' }
  if ((m = /^draft name conflicts with builtin skill: (.+)$/.exec(raw)))
    return { key: 'builtinConflict', vars: { name: m[1] }, location: 'manifest.json' }
  if (raw === 'manifest.name must equal the draft name')
    return { key: 'nameMismatch', location: 'manifest.json' }
  if ((m = /^script (.+) is missing script_notes\.(\w+)$/.exec(raw)))
    return { key: 'scriptNoteField', vars: { field: m[2] }, location: m[1] }
  if ((m = /^script (.+) is missing script_notes$/.exec(raw)))
    return { key: 'scriptNoteMissing', location: m[1] }
  if ((m = /^tests are missing (.+) case$/.exec(raw)) && TEST_CASE_KEYS[m[1]])
    return { key: TEST_CASE_KEYS[m[1]], location: 'tests/' }
  if (raw.startsWith('content hashing failed')) return { key: 'unreadable', location: null }
  return { key: 'other', location: null }
}

function ValidationSummary({
  validation,
  t
}: {
  validation: Record<string, unknown> | null
  t: TFunction
}): React.ReactElement {
  if (validation === null) {
    return <p className="text-aux text-ink-fg-2">{t('settings.skillDrafts.validation.pending')}</p>
  }
  const errors = Array.isArray(validation.errors)
    ? validation.errors.filter((e): e is string => typeof e === 'string')
    : []
  const raw = JSON.stringify(validation, null, 2)
  return (
    <div className="space-y-1.5">
      <p className={errors.length === 0 ? 'text-aux text-ink-fg' : 'text-aux text-fail'}>
        {errors.length === 0
          ? t('settings.skillDrafts.validation.ready')
          : t('settings.skillDrafts.validation.needsFix', { count: errors.length })}
      </p>
      {errors.length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-aux text-ink-fg">
          {errors.map((error, index) => {
            const issue = draftIssue(error)
            return (
              <li key={index}>
                <span>{t(`settings.skillDrafts.validation.issue.${issue.key}`, issue.vars)}</span>
                {issue.location && (
                  <span className="ml-1.5 font-mono text-ink-fg-2">{issue.location}</span>
                )}
              </li>
            )
          })}
        </ul>
      )}
      <Disclosure title={t('settings.skillDrafts.validation.technical')}>
        <pre className="mb-1 max-h-48 overflow-auto whitespace-pre-wrap rounded-[var(--r-ctl)] bg-ink-fg/[0.04] p-2 font-mono">
          {raw}
        </pre>
        <CopyDetailsButton details={raw} />
      </Disclosure>
    </div>
  )
}

export function SkillDraftsSection(): React.ReactElement | null {
  const { t } = useTranslation()
  const api = useMailApi()
  const qc = useQueryClient()
  const [open, setOpen] = React.useState<string | null>(null)
  const [docs, setDocs] = React.useState<Record<string, string>>({})
  const [details, setDetails] = React.useState<Record<string, SkillDraftSummary>>({})
  const [docErrors, setDocErrors] = React.useState<Record<string, unknown>>({})
  const [detailErrors, setDetailErrors] = React.useState<Record<string, unknown>>({})
  const [importing, setImporting] = React.useState(false)
  const [publishing, setPublishing] = React.useState<ReadonlySet<string>>(() => new Set())
  const [pluginResult, setPluginResult] = React.useState<Awaited<
    ReturnType<typeof api.chat.importAgentPlugin>
  > | null>(null)
  const fileRef = React.useRef<HTMLInputElement>(null)
  const { data: flag } = useQuery({
    queryKey: qk.chat.config('skillCreatorEnabled'),
    queryFn: fetchSkillCreatorEnabled
  })
  const { data: pluginsEnabled } = useQuery({
    queryKey: qk.chat.config('agentPluginsEnabled'),
    queryFn: fetchAgentPluginsEnabled
  })
  const hidden = useDeferredHidden(SKILL_DRAFT_HIDE_SCOPE)
  const draftsQ = useQuery<SkillDraftSummary[]>({
    queryKey: ['skill-drafts'],
    queryFn: () => api.chat.listSkillDrafts(),
    enabled: flag === true
  })
  const allDrafts = draftsQ.data ?? []
  if (flag !== true) return null
  // 丢弃后的草稿后端仍会列出来，但文件已经删了，没有可看的也没有可做的。
  const drafts = allDrafts.filter((d) => d.status !== 'discarded' && !hidden.has(d.id))

  async function importPlugin(file: File): Promise<void> {
    setImporting(true)
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      let binary = ''
      for (const byte of bytes) binary += String.fromCharCode(byte)
      const result = await api.chat.importAgentPlugin(window.btoa(binary))
      setPluginResult(result)
      await qc.invalidateQueries({ queryKey: ['skill-drafts'] })
    } catch (error) {
      toastFailure({ title: t('settings.skillDrafts.pluginImportFailed'), error, t })
    } finally {
      setImporting(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  function without(map: Record<string, unknown>, id: string): Record<string, unknown> {
    if (!(id in map)) return map
    const next = { ...map }
    delete next[id]
    return next
  }

  async function loadDraft(draft: SkillDraftSummary): Promise<void> {
    setDetailErrors((current) => without(current, draft.id))
    setDocErrors((current) => without(current, draft.id))
    try {
      const detail = await api.chat.getSkillDraft(draft.id)
      setDetails((current) => ({ ...current, [draft.id]: detail }))
    } catch (error) {
      // 列表里的那份仍能用来发布或丢弃；只说详情没刷新出来。
      setDetailErrors((current) => ({ ...current, [draft.id]: error }))
    }
    if (docs[draft.id] === undefined) {
      try {
        const content = await api.chat.readSkillDraftFile(draft.id, 'SKILL.md')
        setDocs((current) => ({ ...current, [draft.id]: content }))
      } catch (error) {
        if (errorKindOf(error) === 'notFound') setDocs((current) => ({ ...current, [draft.id]: '' }))
        else setDocErrors((current) => ({ ...current, [draft.id]: error }))
      }
    }
  }

  async function expand(draft: SkillDraftSummary): Promise<void> {
    if (open === draft.id) {
      setOpen(null)
      return
    }
    setOpen(draft.id)
    await loadDraft(draft)
  }

  async function publish(draft: SkillDraftSummary, enabled: boolean): Promise<void> {
    setPublishing((current) => new Set(current).add(draft.id))
    try {
      await api.chat.publishSkillDraft(draft.id, enabled)
      useToastStore.getState().push({
        variant: 'success',
        title: t('settings.skillDrafts.published', { name: draft.name }),
        detail: enabled ? undefined : t('settings.skillDrafts.publishedDisabled'),
        ttlMs: PUBLISHED_TOAST_MS,
        action: {
          label: t('settings.skillDrafts.viewSkill'),
          onClick: () => scrollToAnchorWhenReady(AI_TAB_ANCHOR_IDS.skills)
        }
      })
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['skill-drafts'] }),
        qc.invalidateQueries({ queryKey: ['skills'] })
      ])
    } catch (error) {
      toastFailure({
        title: t('settings.skillDrafts.publishFailed', { name: draft.name }),
        error,
        t
      })
    } finally {
      setPublishing((current) => {
        const next = new Set(current)
        next.delete(draft.id)
        return next
      })
    }
  }

  function discard(draft: SkillDraftSummary): void {
    deferCommit({
      title: t('settings.skillDrafts.discarded', { name: draft.name }),
      hide: { scope: SKILL_DRAFT_HIDE_SCOPE, ids: [draft.id] },
      commit: async () => {
        await api.chat.discardSkillDraft(draft.id)
        await qc.invalidateQueries({ queryKey: ['skill-drafts'] })
      },
      onError: (error) =>
        toastFailure({
          title: t('settings.skillDrafts.discardFailed', { name: draft.name }),
          error,
          t
        })
    })
  }

  return (
    <Section title={t('settings.skillDrafts.title')} helper={t('settings.skillDrafts.desc')}>
      {pluginsEnabled === true ? (
        <div className="py-2.5">
          <input
            ref={fileRef}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0]
              if (file) void importPlugin(file)
            }}
          />
          <Button
            size="sm"
            variant="secondary"
            disabled={importing}
            aria-busy={importing || undefined}
            onClick={() => fileRef.current?.click()}
          >
            {importing && <Loader2 className="animate-spin" />}
            {t('settings.skillDrafts.pluginImport')}
          </Button>
          {pluginResult ? (
            <div className="mt-3 space-y-2 text-aux text-ink-fg">
              <div>{pluginResult.plugin.name}</div>
              {pluginResult.skills.map((item) => (
                <div key={item.path} className="space-y-1">
                  <div className={item.status === 'ready' ? undefined : 'text-fail'}>
                    {t('settings.skillDrafts.pluginItem', {
                      path: item.path,
                      status: t(
                        `settings.skillDrafts.status.${PLUGIN_ITEM_STATUS[item.status]}`
                      )
                    })}
                  </div>
                  {item.status === 'unsupported' ? (
                    <p className="text-aux text-ink-fg-2">
                      {t('settings.skillDrafts.pluginUnsupported')}
                    </p>
                  ) : item.errors?.length ? (
                    <ul className="list-disc space-y-0.5 pl-5 text-aux text-ink-fg">
                      {item.errors.map(draftIssue).map((issue, index) => (
                        <li key={index}>
                          {t(`settings.skillDrafts.validation.issue.${issue.key}`, issue.vars)}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {item.errors?.length ? (
                    <CopyDetailsButton details={item.errors.join('\n')} />
                  ) : null}
                </div>
              ))}
              {pluginResult.mcpServers.length ? (
                <Surface className="text-ink-fg-2">
                  {t('settings.skillDrafts.mcpDetected', {
                    names: pluginResult.mcpServers.map((item) => item.name).join(', ')
                  })}
                </Surface>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {draftsQ.isError && draftsQ.data === undefined ? (
        <QueryErrorState
          title={t('settings.skillDrafts.loadError')}
          error={draftsQ.error}
          retryLabel={t('common.reload')}
          retrying={draftsQ.isFetching}
          onRetry={() => void draftsQ.refetch()}
        />
      ) : draftsQ.isPending ? (
        <div className="flex items-center gap-2 py-2.5 text-aux text-ink-fg-2">
          <Loader2 className="size-3.5 animate-spin" />
          {t('settings.skillDrafts.loading')}
        </div>
      ) : drafts.length === 0 ? (
        <div className="py-2.5 text-aux text-ink-fg-2">{t('settings.skillDrafts.empty')}</div>
      ) : (
        drafts.map((draft) => {
          const detail = details[draft.id] ?? draft
          return (
            <div key={draft.id} className="py-2.5">
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-[var(--r-small)] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
                onClick={() => void expand(draft)}
              >
                <CollapseChevron
                  expanded={open === draft.id}
                  size={14}
                  className="text-ink-fg-2"
                />
                <span className="text-body text-ink-fg">{draft.name}</span>
                <StatusText
                  tone={draft.status === 'invalid' ? 'fail' : 'neutral'}
                  className="ml-auto shrink-0"
                >
                  {
                    enumLabel(t, 'settings.skillDrafts.status', draft.status, {
                      onUnknown: 'generic'
                    }).text
                  }
                </StatusText>
              </button>
              {open === draft.id ? (
                <div className="mt-2.5 space-y-2 text-aux text-ink-fg-2">
                  {docErrors[draft.id] !== undefined ? (
                    <LoadFailureLine
                      title={t('settings.skillDrafts.skillMdLoadError')}
                      error={docErrors[draft.id]}
                      onReload={() => void loadDraft(draft)}
                      t={t}
                    />
                  ) : docs[draft.id] === undefined ? (
                    <div className="flex items-center gap-2 text-aux text-ink-fg-2">
                      <Loader2 className="size-3 animate-spin" />
                      {t('settings.skillDrafts.loading')}
                    </div>
                  ) : (
                    <Surface>
                      <pre className="max-h-48 overflow-auto whitespace-pre-wrap font-mono text-ink-fg-1">
                        {docs[draft.id] || t('settings.skillDrafts.noSkillMd')}
                      </pre>
                    </Surface>
                  )}
                  {detailErrors[draft.id] !== undefined && (
                    <LoadFailureLine
                      title={t('settings.skillDrafts.detailLoadError')}
                      error={detailErrors[draft.id]}
                      onReload={() => void loadDraft(draft)}
                      t={t}
                    />
                  )}
                  <ValidationSummary validation={detail.validation} t={t} />
                  <div>{detail.files?.map((file) => file.path).join(' · ')}</div>
                  <div className="flex gap-2">
                    {draft.status === 'valid' ? (
                      <>
                        <Button
                          size="sm"
                          disabled={publishing.has(draft.id)}
                          onClick={() => void publish(draft, true)}
                        >
                          {t('settings.skillDrafts.publishAndEnable')}
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={publishing.has(draft.id)}
                          onClick={() => void publish(draft, false)}
                        >
                          {t('settings.skillDrafts.publishOnly')}
                        </Button>
                      </>
                    ) : null}
                    {draft.status !== 'published' ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-fail"
                        disabled={publishing.has(draft.id)}
                        onClick={() => discard(draft)}
                      >
                        {t('settings.skillDrafts.discard')}
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>
          )
        })
      )}
    </Section>
  )
}

function LoadFailureLine({
  title,
  error,
  onReload,
  t
}: {
  title: string
  error: unknown
  onReload: () => void
  t: TFunction
}): React.ReactElement {
  const described = describeError(error, t)
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-aux text-fail">
      <span>{title}</span>
      <span className="text-ink-fg-2">{described.message}</span>
      <Button size="sm" variant="secondary" onClick={onReload}>
        {t('common.reload')}
      </Button>
      {described.details !== '' && <CopyDetailsButton details={described.details} />}
    </div>
  )
}
