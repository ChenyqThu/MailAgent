import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { FileText, MessagesSquare } from 'lucide-react'

import { request } from '@shared/api/http_client'
import type { LibraryFileDetail } from '@shared/api/types/library'
import { useTeamsEnabled } from '@shared/components/teams/hooks'
import { cleanTeamsHumanLabel } from '@shared/components/teams/teamsMessageHelpers'
import { TeamsTranscriptViewer } from '@shared/components/teams/TeamsTranscriptViewer'
import { Button } from '@shared/components/ui/button'
import { resolveApiBaseUrl } from '@shared/lib/apiBaseUrl'
import { useTeamsWorkspace } from '@shared/state/teams'

export interface TeamsLibraryRefProvenance {
  kind: 'attachment' | 'transcript'
  sourceRef: string
  conversationId: string
  conversationTitle: string
  chatType: string
  messageId: number | null
  transcriptId: number | null
  attachmentId: number | null
}

export interface TeamsLibraryRefResponse {
  provenance: TeamsLibraryRefProvenance | null
}

function getTeamsSourceRef(file: LibraryFileDetail): string | null {
  const raw =
    (file as { source_ref?: string | null; sourceRef?: string | null }).source_ref ??
    (file as { sourceRef?: string | null }).sourceRef ??
    null
  if (typeof raw !== 'string') return null
  if (raw.startsWith('msteams:transcript:') || raw.startsWith('msteams:attachment:')) {
    return raw
  }
  return null
}

export function TeamsProvenanceBar({
  file
}: {
  file: LibraryFileDetail
}): ReactElement | null {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const teamsEnabled = useTeamsEnabled()
  const [transcriptOpen, setTranscriptOpen] = useState(false)

  const sourceRef = getTeamsSourceRef(file)
  const shouldFetch = teamsEnabled && sourceRef !== null

  const refQuery = useQuery<TeamsLibraryRefResponse>({
    queryKey: ['teams', 'library-ref', sourceRef] as const,
    queryFn: () =>
      request<TeamsLibraryRefResponse>(resolveApiBaseUrl(), 'GET', '/teams/library-ref', {
        query: { sourceRef: sourceRef as string }
      }),
    enabled: shouldFetch,
    staleTime: 30_000
  })

  if (!shouldFetch) return null
  const provenance = refQuery.data?.provenance ?? null
  if (provenance === null) return null

  const displayTitle =
    cleanTeamsHumanLabel(provenance.conversationTitle) ??
    t('library.teamsProvenance.fallbackTitle')
  const kindLabel =
    provenance.kind === 'transcript'
      ? t('library.teamsProvenance.sourceTranscript')
      : t('library.teamsProvenance.sourceAttachment')

  const handleOpenConversation = (): void => {
    useTeamsWorkspace.getState().selectConversation(provenance.conversationId, {
      title: displayTitle,
      focusMessageId: provenance.messageId ?? undefined
    })
    void navigate({ to: '/teams' })
  }

  return (
    <>
      <div
        data-testid="library-teams-provenance"
        className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-3 py-2 text-aux"
      >
        <div className="flex min-w-0 items-center gap-2">
          <MessagesSquare size={14} strokeWidth={1.9} className="shrink-0 text-coral" aria-hidden />
          <span className="truncate font-medium text-ink-fg">{displayTitle}</span>
          <span className="shrink-0 text-ink-fg-3">·</span>
          <span className="shrink-0 text-ink-fg-2">{kindLabel}</span>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {provenance.kind === 'transcript' && provenance.transcriptId != null ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid="library-teams-view-transcript"
              onClick={() => setTranscriptOpen(true)}
            >
              <FileText size={12} aria-hidden />
              {t('library.teamsProvenance.viewTranscript')}
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            data-testid="library-teams-open-conversation"
            onClick={handleOpenConversation}
          >
            <MessagesSquare size={12} aria-hidden />
            {t('library.teamsProvenance.openConversation')}
          </Button>
        </div>
      </div>
      {transcriptOpen && provenance.kind === 'transcript' && provenance.transcriptId != null ? (
        <TeamsTranscriptViewer
          transcriptId={provenance.transcriptId}
          open={transcriptOpen}
          onOpenChange={setTranscriptOpen}
        />
      ) : null}
    </>
  )
}
