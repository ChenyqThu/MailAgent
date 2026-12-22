import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { useMattersApi } from '@shared/components/matters/hooks'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { Check, SearchIcon, X } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Chip } from '@shared/components/ui/Chip'
import { Input } from '@shared/components/ui/input'
import { StatusText } from '@shared/components/ui/StatusText'
import { Surface } from '@shared/components/ui/Surface'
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
    <Surface padding="none" data-testid="teams-matter-link-popover" className="px-3 pb-2 pt-1.5">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-aux font-medium text-ink-fg">
          {t('teams.matterLink.title')}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onClose}
          aria-label={t('common.close')}
          className="-mr-1.5 w-7 shrink-0 px-0 text-ink-fg-2"
        >
          <X aria-hidden />
        </Button>
      </div>

      {hasSpecificAnchor && (
        <div className="mb-2 flex flex-wrap gap-1">
          <Chip pressed={scope === 'conv'} onClick={() => setScope('conv')}>
            {t('teams.matterLink.anchorConv')}
          </Chip>
          <Chip pressed={scope === 'focused'} onClick={() => setScope('focused')}>
            {t('teams.matterLink.anchorMsg', { id: focusMessageId ?? focusThreadRootId ?? 0 })}
          </Chip>
        </div>
      )}

      <div className="relative mb-2">
        <SearchIcon
          size={14}
          active={false}
          className="pointer-events-none absolute inset-y-0 left-2.5 my-auto text-ink-fg-2"
        />
        <Input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t('teams.matterLink.searchPlaceholder')}
          className="pl-8"
        />
      </div>

      <div className="max-h-40 overflow-y-auto scrollbar-thin">
        {mattersQ.isPending ? (
          <p className="py-1 text-aux text-ink-fg-2">{t('common.loading')}</p>
        ) : mattersQ.isError ? (
          <QueryErrorState
            title={t('matters.capture.candidatesFailed')}
            error={mattersQ.error}
            onRetry={() => void mattersQ.refetch()}
          />
        ) : matters.length === 0 ? (
          <p className="py-1 text-aux text-ink-fg-2">{t('teams.matterLink.empty')}</p>
        ) : (
          matters.map((matter) => {
            const isLinked = linkedPublicIds.has(matter.public_id)
            const isLinkingThis =
              linkMutation.isPending && linkMutation.variables?.public_id === matter.public_id
            return (
              <div
                key={matter.public_id}
                className="flex min-h-8 items-center justify-between gap-2 text-aux"
              >
                <span className="min-w-0 truncate text-ink-fg">{matter.title}</span>
                {isLinked ? (
                  <StatusText icon={<Check />} className="shrink-0 px-2.5">
                    {t('teams.matterLink.linkedBadge')}
                  </StatusText>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    data-testid="teams-matter-link-submit"
                    pending={isLinkingThis}
                    onClick={() => linkMutation.mutate(matter)}
                    className="shrink-0"
                  >
                    {t('teams.matterLink.linkAction')}
                  </Button>
                )}
              </div>
            )
          })
        )}
      </div>
    </Surface>
  )
}
