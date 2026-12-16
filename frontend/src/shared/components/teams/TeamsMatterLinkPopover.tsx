import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Check, Link2, Search, X } from 'lucide-react'

import { useMattersApi } from '@shared/components/matters/hooks'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { Button } from '@shared/components/ui/button'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess } from '@shared/state/toast'

import { buildTeamsNativeAnchor } from './teamsMessageHelpers'

export interface TeamsMatterLinkPopoverProps {
  conversationId: string
  conversationTitle: string
  teamsWebUrl: string
  focusMessageId?: number | null
  focusThreadRootId?: number | null
  onClose: () => void
}

export function TeamsMatterLinkPopover({
  conversationId,
  conversationTitle,
  teamsWebUrl,
  focusMessageId = null,
  focusThreadRootId = null,
  onClose
}: TeamsMatterLinkPopoverProps): React.ReactElement {
  const { t } = useTranslation()
  const mattersApi = useMattersApi()
  const qc = useQueryClient()
  const [search, setSearch] = useState('')
  const hasSpecificAnchor = Boolean(focusMessageId || focusThreadRootId)
  const [scope, setScope] = useState<'conv' | 'focused'>('conv')

  const externalKey = buildTeamsNativeAnchor({
    conversationId,
    focusMessageId,
    focusThreadRootId,
    scope
  })

  const lookupQ = useQuery({
    queryKey: qk.matters.resourceLookup('msteams', [externalKey]),
    queryFn: () => mattersApi.lookupResourceLinks('msteams', [externalKey]),
    staleTime: 10_000,
    meta: { optional: '已关联徽章为增强提示，读取失败时仍可关联事项' }
  })

  const mattersQ = useQuery({
    queryKey: qk.matters.captureCandidates(search.trim()),
    queryFn: () =>
      mattersApi.list({ q: search.trim() || undefined, limit: search.trim() ? 15 : 8 }),
    staleTime: 15_000
  })

  const linkedPublicIds = new Set(
    (lookupQ.data?.results[externalKey] ?? []).map((hit) => hit.public_id)
  )

  const matters = (mattersQ.data?.items ?? []).filter(
    (m) => !['done', 'canceled'].includes(m.status)
  )

  const linkMutation = useMutation({
    mutationFn: (matter: { public_id: string; version: number; title: string }) =>
      mattersApi.linkResource(
        matter.public_id,
        {
          provider: 'msteams',
          external_key: externalKey,
          kind: externalKey.startsWith('msg:') ? 'doc' : 'thread',
          canonical_url: teamsWebUrl || null,
          title: conversationTitle || conversationId,
          confirmed: true
        },
        { expectedVersion: matter.version }
      ),
    onSuccess: (_res, matter) => {
      toastSuccess(t('teams.matterLink.linkedToast', { title: matter.title }))
      void qc.invalidateQueries({ queryKey: qk.matters.resourceLookup('msteams', [externalKey]) })
      void qc.invalidateQueries({ queryKey: qk.matters.all() })
    },
    onError: (error) => {
      toastFailure({ title: t('teams.matterLink.linkFailed'), error, t })
    }
  })

  return (
    <div
      data-testid="teams-matter-link-popover"
      className="rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 p-2.5"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-aux font-medium text-ink-fg">
          <Link2 size={12} className="text-coral" aria-hidden="true" />
          <span>{t('teams.matterLink.title')}</span>
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('common.close')}
          className="rounded p-0.5 text-ink-fg-3 hover:bg-ink-3 hover:text-ink-fg"
        >
          <X size={13} />
        </button>
      </div>

      {hasSpecificAnchor && (
        <div className="mb-2 flex gap-1">
          <button
            type="button"
            onClick={() => setScope('conv')}
            className={`rounded px-2 py-0.5 text-aux ${
              scope === 'conv' ? 'bg-coral/15 text-coral' : 'bg-ink-3 text-ink-fg-2'
            }`}
          >
            {t('teams.matterLink.anchorConv')}
          </button>
          <button
            type="button"
            onClick={() => setScope('focused')}
            className={`rounded px-2 py-0.5 text-aux ${
              scope === 'focused' ? 'bg-coral/15 text-coral' : 'bg-ink-3 text-ink-fg-2'
            }`}
          >
            {t('teams.matterLink.anchorMsg', { id: focusMessageId ?? focusThreadRootId ?? 0 })}
          </button>
        </div>
      )}

      <div className="relative mb-2">
        <Search
          size={12}
          className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-ink-fg-3"
        />
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t('teams.matterLink.searchPlaceholder')}
          className="w-full rounded-[var(--r-ctl)] border border-ink-border bg-ink-3 py-1 pl-7 pr-2 text-aux text-ink-fg placeholder:text-ink-fg-3 focus:border-coral focus:outline-none"
        />
      </div>

      <div className="max-h-40 space-y-1 overflow-y-auto scrollbar-thin">
        {mattersQ.isPending ? (
          <p className="py-2 text-center text-aux text-ink-fg-3">{t('common.loading')}</p>
        ) : mattersQ.isError ? (
          <QueryErrorState
            title={t('matters.capture.candidatesFailed')}
            error={mattersQ.error}
            onRetry={() => void mattersQ.refetch()}
          />
        ) : matters.length === 0 ? (
          <p className="py-2 text-center text-aux text-ink-fg-3">{t('teams.matterLink.empty')}</p>
        ) : (
          matters.map((matter) => {
            const isLinked = linkedPublicIds.has(matter.public_id)
            const isLinkingThis =
              linkMutation.isPending && linkMutation.variables?.public_id === matter.public_id
            return (
              <div
                key={matter.public_id}
                className="flex items-center justify-between gap-2 rounded px-2 py-1 text-aux hover:bg-ink-3"
              >
                <span className="min-w-0 truncate text-ink-fg-1">{matter.title}</span>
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
                    data-testid="teams-matter-link-submit"
                    pending={isLinkingThis}
                    onClick={() => linkMutation.mutate(matter)}
                    className="h-6 shrink-0 px-2 text-aux"
                  >
                    {t('teams.matterLink.linkAction')}
                  </Button>
                )}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
