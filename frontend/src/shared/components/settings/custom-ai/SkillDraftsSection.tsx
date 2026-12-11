import * as React from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { useMailApi } from '@shared/hooks/useMailApi'
import type { SkillDraftSummary } from '@shared/api/types'
import { Button } from '@shared/components/ui/button'
import { deferCommit, useDeferredHidden } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { useToastStore } from '@shared/state/toast'
import { AI_TAB_ANCHOR_IDS, scrollToAnchorWhenReady } from '../aiTabAnchors'
import { Section } from '../parts/Section'
import { fetchAgentPluginsEnabled, fetchSkillCreatorEnabled } from './shared'

const SKILL_DRAFT_HIDE_SCOPE = 'skill-draft'
const PUBLISHED_TOAST_MS = 8_000

export function SkillDraftsSection(): React.ReactElement | null {
  const { t } = useTranslation()
  const api = useMailApi()
  const qc = useQueryClient()
  const [open, setOpen] = React.useState<string | null>(null)
  const [docs, setDocs] = React.useState<Record<string, string>>({})
  const [details, setDetails] = React.useState<Record<string, SkillDraftSummary>>({})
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
  const { data: allDrafts = [] } = useQuery<SkillDraftSummary[]>({
    queryKey: ['skill-drafts'],
    queryFn: () => api.chat.listSkillDrafts(),
    enabled: flag === true
  })
  if (flag !== true) return null
  // 丢弃后的草稿后端仍会列出来，但文件已经删了，没有可看的也没有可做的。
  const drafts = allDrafts.filter((d) => d.status !== 'discarded' && !hidden.has(d.id))

  async function importPlugin(file: File): Promise<void> {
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
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  async function expand(draft: SkillDraftSummary): Promise<void> {
    if (open === draft.id) {
      setOpen(null)
      return
    }
    setOpen(draft.id)
    try {
      const detail = await api.chat.getSkillDraft(draft.id)
      setDetails((current) => ({ ...current, [draft.id]: detail }))
    } catch {
      // the row remains usable for discard even when detail refresh fails
    }
    if (!docs[draft.id]) {
      try {
        const content = await api.chat.readSkillDraftFile(draft.id, 'SKILL.md')
        setDocs((current) => ({ ...current, [draft.id]: content }))
      } catch {
        setDocs((current) => ({ ...current, [draft.id]: '' }))
      }
    }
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
        <div className="border-b border-ink-border-soft px-4 py-3">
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
          <button
            type="button"
            className="rounded-md border border-ink-border px-3 py-1.5 text-meta"
            onClick={() => fileRef.current?.click()}
          >
            {t('settings.skillDrafts.pluginImport')}
          </button>
          {pluginResult ? (
            <div className="mt-3 space-y-2 text-meta">
              <div>{pluginResult.plugin.name}</div>
              {pluginResult.skills.map((item) => (
                <div
                  key={item.path}
                  className={item.status === 'ready' ? 'text-success' : 'text-fail'}
                >
                  {t('settings.skillDrafts.pluginItem', {
                    path: item.path,
                    status: t(
                      `settings.skillDrafts.status.${item.status === 'ready' ? 'valid' : 'invalid'}`
                    )
                  })}
                  {item.errors?.length ? ` — ${item.errors.join('; ')}` : ''}
                </div>
              ))}
              {pluginResult.mcpServers.length ? (
                <div className="rounded-md bg-ink-2 p-2 text-ink-fg-2">
                  {t('settings.skillDrafts.mcpDetected', {
                    names: pluginResult.mcpServers.map((item) => item.name).join(', ')
                  })}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {drafts.length === 0 ? (
        <div className="px-4 py-3 text-aux text-ink-fg-3">{t('settings.skillDrafts.empty')}</div>
      ) : (
        drafts.map((draft) => {
          const detail = details[draft.id] ?? draft
          return (
            <div
              key={draft.id}
              className="border-b border-ink-border-soft px-4 py-3 last:border-b-0"
            >
              <button
                type="button"
                className="flex w-full items-center gap-2 text-left"
                onClick={() => void expand(draft)}
              >
                {open === draft.id ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <span className="font-medium">{draft.name}</span>
                <span className="rounded-full bg-ink-3 px-2 py-0.5 text-aux">
                  {t(`settings.skillDrafts.status.${draft.status}`, { defaultValue: draft.status })}
                </span>
              </button>
              {open === draft.id ? (
                <div className="mt-3 space-y-2 text-meta text-ink-fg-2">
                  <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-ink-2 p-2">
                    {docs[draft.id] || t('settings.skillDrafts.noSkillMd')}
                  </pre>
                  <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-ink-2 p-2">
                    {JSON.stringify(detail.validation, null, 2)}
                  </pre>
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
                        variant="outline"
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
