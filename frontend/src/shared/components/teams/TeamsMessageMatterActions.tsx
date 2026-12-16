import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Check, Link2, Loader2, Search } from 'lucide-react'

import type { TeamsConversationMemberDto } from '@shared/api/teams'
import type { Matter, MatterCreateInput, MatterDuplicateCandidate } from '@shared/api/types/matter'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { MatterCreateDialog } from '@shared/components/matters/MatterCreateDialog'
import { useMattersApi } from '@shared/components/matters/hooks'
import {
  listMatterTagsSafely,
  MATTER_TAGS_QUERY_KEY
} from '@shared/components/matters/matterTags'
import { isMatterStaleError, useMatterMutation } from '@shared/components/matters/matterMutation'
import { useMatterNavigation } from '@shared/components/matters/navigation'
import { toastMatterFailure } from '@shared/components/matters/matterWriteErrorText'
import { useMatterUndoToast } from '@shared/components/matters/useMatterUndoToast'
import { Button } from '@shared/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'
import { useDebouncedValue } from '@shared/hooks/useDebouncedValue'
import { enumLabel } from '@shared/lib/enumLabel'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { useToastStore } from '@shared/state/toast'

import { cleanTeamsHumanLabel, useOptionalNavigate } from './teamsMessageHelpers'

export interface TeamsMatterActionTarget {
  conversationId: string
  conversationTitle: string
  messageId: number
  senderMri?: string | null
  senderName?: string | null
  contentText: string
  subject?: string | null
  teamsWebUrl?: string | null
}

function summarizeForMatterTitle(target: TeamsMatterActionTarget): string {
  const raw = (target.subject || target.contentText || target.conversationTitle || '').replace(
    /\s+/g,
    ' '
  ).trim()
  if (!raw) return target.conversationTitle || target.conversationId
  return raw.length > 72 ? `${raw.slice(0, 69)}...` : raw
}

function matchSenderMember(
  target: TeamsMatterActionTarget,
  members: readonly TeamsConversationMemberDto[]
): { displayName: string | null; email: string | null } {
  const mriLower = (target.senderMri ?? '').trim().toLowerCase()
  const matched = mriLower
    ? members.find((m) => m.mri.trim().toLowerCase() === mriLower)
    : undefined
  const displayName =
    cleanTeamsHumanLabel(matched?.displayName) ?? cleanTeamsHumanLabel(target.senderName) ?? null
  const email = matched?.email?.trim().toLowerCase() || null
  return { displayName, email }
}

export function TeamsCreateMatterFromMessageDialog({
  target,
  members = [],
  onClose
}: {
  target: TeamsMatterActionTarget | null
  members?: readonly TeamsConversationMemberDto[]
  onClose: () => void
}): React.ReactElement | null {
  const { t } = useTranslation()
  const mattersApi = useMattersApi()
  const qc = useQueryClient()
  const openMatter = useMatterNavigation((s) => s.open)
  const navigate = useOptionalNavigate()
  const [busy, setBusy] = useState(false)

  const tagsQ = useQuery({
    queryKey: MATTER_TAGS_QUERY_KEY,
    queryFn: () => listMatterTagsSafely(mattersApi),
    enabled: target !== null,
    staleTime: 60_000
  })

  if (!target) return null

  const suggestedTitle = summarizeForMatterTitle(target)
  const externalKey = `msg:${target.conversationId}/${target.messageId}`
  const matchedContact = matchSenderMember(target, members)

  const handleCreate = async (
    input: MatterCreateInput,
    clearDraft: () => Promise<void>
  ): Promise<void> => {
    setBusy(true)
    try {
      const senderLabel = matchedContact.displayName || cleanTeamsHumanLabel(target.senderName)
      const fallbackBg = [
        target.conversationTitle ? `[Teams] ${target.conversationTitle}` : '[Teams]',
        senderLabel ? `${senderLabel}: ${target.contentText}` : target.contentText
      ]
        .filter(Boolean)
        .join('\n')
      const created = await mattersApi.create({
        ...input,
        background: input.background?.trim() ? input.background : fallbackBg
      })
      const createdMatter = created.matter
      if (!createdMatter) {
        throw new Error('Created matter payload missing')
      }
      let latestVersion = createdMatter.version
      const linkRes = await mattersApi.linkResource(
        createdMatter.public_id,
        {
          provider: 'msteams',
          external_key: externalKey,
          kind: 'doc',
          canonical_url: target.teamsWebUrl || null,
          title: `${target.conversationTitle || target.conversationId} #${target.messageId}`,
          confirmed: true
        },
        { expectedVersion: latestVersion, reason: 'user_created_matter_from_teams' }
      )
      latestVersion = linkRes.matter?.version ?? latestVersion + 1

      if (matchedContact.email || matchedContact.displayName) {
        const personKey = matchedContact.email || matchedContact.displayName || ''
        if (personKey) {
          await mattersApi
            .createStakeholder(
              createdMatter.public_id,
              {
                person_key: personKey,
                display_name: matchedContact.displayName ?? undefined,
                email: matchedContact.email ?? undefined
              },
              { expectedVersion: latestVersion, reason: 'teams_sender_stakeholder' }
            )
            .catch(() => {})
        }
      }

      await clearDraft()
      void qc.invalidateQueries({ queryKey: qk.matters.all() })
      void qc.invalidateQueries({ queryKey: qk.matters.resourceLookup('msteams', [externalKey]) })
      useToastStore.getState().push({
        variant: 'success',
        title: t('teams.matterLink.createdToast', { title: createdMatter.title }),
        action: {
          label: t('matters.capture.open'),
          onClick: () => {
            openMatter(createdMatter.public_id)
            navigate?.({ to: '/matters' })
          }
        }
      })
      onClose()
    } catch (error) {
      toastFailure({ title: t('teams.matterLink.createFailed'), error, t })
    } finally {
      setBusy(false)
    }
  }

  const handleUseExisting = async (candidate: MatterDuplicateCandidate): Promise<void> => {
    setBusy(true)
    try {
      const detail = await mattersApi.get(candidate.matter.public_id)
      await mattersApi.linkResource(
        candidate.matter.public_id,
        {
          provider: 'msteams',
          external_key: externalKey,
          kind: 'doc',
          canonical_url: target.teamsWebUrl || null,
          title: `${target.conversationTitle || target.conversationId} #${target.messageId}`,
          confirmed: true
        },
        { expectedVersion: detail.matter.version, reason: 'user_linked_teams_message_to_existing' }
      )
      void qc.invalidateQueries({ queryKey: qk.matters.all() })
      void qc.invalidateQueries({ queryKey: qk.matters.resourceLookup('msteams', [externalKey]) })
      useToastStore.getState().push({
        variant: 'success',
        title: t('teams.matterLink.linkedToast', { title: candidate.matter.title })
      })
      onClose()
    } catch (error) {
      toastFailure({ title: t('teams.matterLink.linkFailed'), error, t })
    } finally {
      setBusy(false)
    }
  }

  return (
    <MatterCreateDialog
      open
      busy={busy}
      defaults={{ title: suggestedTitle }}
      tagDefinitions={tagsQ.data?.items}
      onClose={onClose}
      onCreate={(input, clearDraft) => {
        void handleCreate(input, clearDraft)
      }}
      onUseExisting={handleUseExisting}
    />
  )
}

export function TeamsLinkMessageToMatterDialog({
  target,
  onClose
}: {
  target: TeamsMatterActionTarget | null
  onClose: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <Dialog open={target !== null} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        dismiss="free"
        data-testid="teams-link-existing-matter-dialog"
        className="w-[480px]"
      >
        <DialogHeader>
          <DialogTitle>{t('teams.matterLink.linkExistingTitle')}</DialogTitle>
          <DialogDescription>
            {target
              ? t('teams.matterLink.linkExistingDesc', {
                  name: summarizeForMatterTitle(target)
                })
              : ''}
          </DialogDescription>
        </DialogHeader>
        {target ? <LinkExistingBody target={target} onDone={onClose} /> : null}
      </DialogContent>
    </Dialog>
  )
}

function LinkExistingBody({
  target,
  onDone
}: {
  target: TeamsMatterActionTarget
  onDone: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const api = useMattersApi()
  const qc = useQueryClient()
  const pushUndoToast = useMatterUndoToast()
  const [search, setSearch] = useState('')
  const q = useDebouncedValue(search.trim(), 200)

  const externalKey = `msg:${target.conversationId}/${target.messageId}`
  const lookupKeys = useMemo(() => [externalKey], [externalKey])

  const lookupQ = useQuery({
    queryKey: qk.matters.resourceLookup('msteams', lookupKeys),
    queryFn: () => api.lookupResourceLinks('msteams', lookupKeys),
    staleTime: 10_000,
    meta: { optional: '已关联徽章为增强提示，读取失败时仍可直接关联' }
  })

  const mattersQ = useQuery({
    queryKey: qk.matters.captureCandidates(q),
    queryFn: () => api.list({ q: q || undefined, limit: q ? 20 : 12 }),
    staleTime: 15_000
  })

  const linkedIds = new Set(
    (lookupQ.data?.results[externalKey] ?? []).map((hit) => hit.public_id)
  )
  const candidates = (mattersQ.data?.items ?? []).filter(
    (m) => !['done', 'canceled'].includes(m.status)
  )

  const linkMutation = useMatterMutation({
    matterId: (matter: Matter) => matter.public_id,
    mutationFn: async (matter: Matter) => {
      const input = {
        provider: 'msteams',
        kind: 'doc' as const,
        external_key: externalKey,
        canonical_url: target.teamsWebUrl || null,
        title: `${target.conversationTitle || target.conversationId} #${target.messageId}`,
        confirmed: true
      }
      try {
        return await api.linkResource(matter.public_id, input, {
          expectedVersion: matter.version,
          reason: 'user_linked_teams_message'
        })
      } catch (error) {
        if (!isMatterStaleError(error)) throw error
        const latest = (await api.get(matter.public_id)).matter.version
        return api.linkResource(matter.public_id, input, {
          expectedVersion: latest,
          reason: 'user_linked_teams_message'
        })
      }
    },
    onSuccess: (result, matter) => {
      void qc.invalidateQueries({ queryKey: qk.matters.resourceLookup('msteams', lookupKeys) })
      void qc.invalidateQueries({ queryKey: qk.matters.all() })
      pushUndoToast(
        t('teams.matterLink.linkedToast', { title: matter.title }),
        result,
        matter.public_id
      )
      onDone()
    },
    onError: (error, matter) => {
      toastMatterFailure(t('matters.picker.linkFailed', { title: matter.title }), error, t)
    }
  })

  return (
    <div className="space-y-2.5">
      <label className="flex h-8 items-center gap-2 rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-2.5">
        <Search size={13} aria-hidden="true" className="shrink-0 text-ink-fg-3" />
        <input
          data-autofocus
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t('teams.matterLink.searchPlaceholder')}
          className="min-w-0 flex-1 bg-transparent text-aux text-ink-fg outline-none placeholder:text-ink-fg-3"
        />
      </label>

      {mattersQ.isPending ? (
        <div className="flex justify-center py-6">
          <Loader2 size={14} className="animate-spin text-ink-fg-3" />
        </div>
      ) : mattersQ.isError ? (
        <QueryErrorState
          title={t('matters.capture.candidatesFailed')}
          error={mattersQ.error}
          onRetry={() => void mattersQ.refetch()}
        />
      ) : candidates.length === 0 ? (
        <p className="py-6 text-center text-aux text-ink-fg-3">{t('teams.matterLink.empty')}</p>
      ) : (
        <div className="max-h-64 space-y-1 overflow-y-auto scrollbar-thin">
          {candidates.map((matter) => {
            const isLinked = linkedIds.has(matter.public_id)
            const isLinkingThis =
              linkMutation.isPending && linkMutation.variables?.public_id === matter.public_id
            return (
              <div
                key={matter.public_id}
                className="flex items-center justify-between gap-2 rounded-[var(--r-ctl)] px-2.5 py-2 hover:bg-ink-3"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <span className="shrink-0 rounded-full bg-ink-4 px-1.5 py-0.5 text-aux text-ink-fg-2">
                    {enumLabel(t, 'matters.status', matter.status, { onUnknown: 'generic' }).text}
                  </span>
                  <span className="min-w-0 truncate text-aux text-ink-fg">{matter.title}</span>
                </div>
                {isLinked ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded bg-ok/15 px-1.5 py-0.5 text-aux text-ok">
                    <Check size={11} aria-hidden="true" />
                    <span>{t('teams.matterLink.linkedBadge')}</span>
                  </span>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    data-testid="teams-link-existing-matter-submit"
                    pending={isLinkingThis}
                    onClick={() => linkMutation.mutate(matter)}
                    className="h-6 shrink-0 gap-1 px-2 text-aux"
                  >
                    <Link2 size={11} aria-hidden="true" />
                    <span>{t('teams.matterLink.linkAction')}</span>
                  </Button>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
