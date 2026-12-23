import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'

import { request } from '@shared/api/http_client'
import type { LibraryFileDetail } from '@shared/api/types/library'
import { useTeamsEnabled } from '@shared/components/teams/hooks'
import { cleanTeamsHumanLabel } from '@shared/components/teams/teamsMessageHelpers'
import { TeamsTranscriptViewer } from '@shared/components/teams/TeamsTranscriptViewer'
import { Button } from '@shared/components/ui/button'
import { resolveApiBaseUrl } from '@shared/lib/apiBaseUrl'
import { useTeamsWorkspace } from '@shared/state/teams'

import { Notice } from './parts'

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

export function TeamsProvenanceBar({ file }: { file: LibraryFileDetail }): ReactElement | null {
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
    cleanTeamsHumanLabel(provenance.conversationTitle) ?? t('library.teamsProvenance.fallbackTitle')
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
      <div data-testid="library-teams-provenance">
        <Notice
          actions={
            <>
              {provenance.kind === 'transcript' && provenance.transcriptId != null ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  data-testid="library-teams-view-transcript"
                  onClick={() => setTranscriptOpen(true)}
                >
                  {t('library.teamsProvenance.viewTranscript')}
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-testid="library-teams-open-conversation"
                onClick={handleOpenConversation}
              >
                {t('library.teamsProvenance.openConversation')}
              </Button>
            </>
          }
        >
          {kindLabel} · {displayTitle}
        </Notice>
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
