import { useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { getTeamsApi, type TeamsTranscriptDetailResponse } from '@shared/api/teams'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { BookOpenIcon, FileText } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Chip } from '@shared/components/ui/Chip'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'
import { cn } from '@shared/lib/cn'

import { TeamsSearchInput } from './TeamsSearchInput'
import {
  formatTeamsTimestamp,
  formatTranscriptOffsetMs,
  useOptionalNavigate
} from './teamsMessageHelpers'

export interface TeamsTranscriptViewerProps {
  transcriptId: number | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onOpenLibraryFile?: (fileId: number) => void
}

export function TeamsTranscriptViewer({
  transcriptId,
  open,
  onOpenChange,
  onOpenLibraryFile
}: TeamsTranscriptViewerProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const navigate = useOptionalNavigate()
  const [selectedSpeaker, setSelectedSpeaker] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [activeOrdinal, setActiveOrdinal] = useState<number | null>(null)
  const entryRefs = useRef<Record<number, HTMLDivElement | null>>({})

  const [prevTranscriptId, setPrevTranscriptId] = useState(transcriptId)
  if (prevTranscriptId !== transcriptId) {
    setPrevTranscriptId(transcriptId)
    setSelectedSpeaker(null)
    setSearchQuery('')
    setActiveOrdinal(null)
  }

  const transcriptQ = useQuery<TeamsTranscriptDetailResponse>({
    queryKey: ['teams', 'transcript', transcriptId],
    queryFn: () => getTeamsApi().getTranscript(transcriptId as number),
    enabled: open && transcriptId !== null,
    staleTime: 30_000
  })

  const detail = transcriptQ.data
  const speakers = useMemo(() => {
    if (!detail) return []
    if (detail.speakers && detail.speakers.length > 0) return detail.speakers
    const seen = new Set<string>()
    for (const e of detail.entries) {
      if (e.speakerName) seen.add(e.speakerName)
    }
    return Array.from(seen)
  }, [detail])

  const filteredEntries = useMemo(() => {
    if (!detail) return []
    const q = searchQuery.trim().toLowerCase()
    return detail.entries.filter((entry) => {
      if (selectedSpeaker !== null && entry.speakerName !== selectedSpeaker) return false
      if (!q) return true
      return (
        entry.text.toLowerCase().includes(q) || entry.speakerName.toLowerCase().includes(q)
      )
    })
  }, [detail, searchQuery, selectedSpeaker])

  const handleOpenInLibrary = (): void => {
    if (!detail?.libraryFileId) return
    if (onOpenLibraryFile) {
      onOpenLibraryFile(detail.libraryFileId)
    } else {
      navigate?.({
        to: '/library',
        search: { file: detail.libraryFileId } as never
      })
    }
    onOpenChange(false)
  }

  const handleJumpTimestamp = (ordinal: number): void => {
    setActiveOrdinal(ordinal)
    const el = entryRefs.current[ordinal]
    el?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        dismiss="free"
        data-testid="teams-transcript-viewer"
        className="flex max-h-[82vh] max-w-2xl flex-col"
      >
        <DialogHeader>
          <div className="flex flex-wrap items-start justify-between gap-2 pr-6">
            <div className="min-w-0 flex-1">
              <DialogTitle className="truncate">
                {detail?.meetingTitle || t('teams.transcript.title')}
              </DialogTitle>
              <DialogDescription className="mt-1">
                {detail
                  ? `${formatTeamsTimestamp(detail.recordingStartMs, i18n?.language ?? 'en-US')} · ${t(
                      'teams.meeting.transcriptMeta',
                      {
                        count: detail.entryCount,
                        speakers: speakers.length
                      }
                    )}`
                  : t('teams.transcript.title')}
              </DialogDescription>
            </div>

            {detail?.libraryFileId != null && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                data-testid="teams-transcript-open-library-btn"
                onClick={handleOpenInLibrary}
                className="shrink-0"
              >
                <BookOpenIcon />
                {t('teams.meeting.openInLibrary')}
              </Button>
            )}
          </div>
        </DialogHeader>

        {detail && (
          <div className="space-y-2">
            <TeamsSearchInput
              data-testid="teams-transcript-search-input"
              value={searchQuery}
              onValueChange={setSearchQuery}
              placeholder={t('teams.transcript.searchPlaceholder')}
            />

            {speakers.length > 0 && (
              <div
                data-testid="teams-transcript-speaker-filters"
                className="flex flex-wrap items-center gap-1"
              >
                <Chip
                  data-testid="teams-transcript-speaker-all"
                  pressed={selectedSpeaker === null}
                  onClick={() => setSelectedSpeaker(null)}
                >
                  {t('teams.transcript.allSpeakers')}
                </Chip>
                {speakers.map((sp) => (
                  <Chip
                    key={sp}
                    data-testid="teams-transcript-speaker-chip"
                    pressed={selectedSpeaker === sp}
                    onClick={() => setSelectedSpeaker((cur) => (cur === sp ? null : sp))}
                  >
                    {sp}
                  </Chip>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="-mx-2 min-h-0 flex-1 overflow-y-auto scrollbar-thin">
          {transcriptQ.isLoading ? (
            <Skeleton rows={5} className="p-2" />
          ) : transcriptQ.isError ? (
            <QueryErrorState
              title={t('teams.transcript.loadFailed')}
              onRetry={() => void transcriptQ.refetch()}
            />
          ) : filteredEntries.length === 0 ? (
            <EmptyState
              icon={<FileText size={20} />}
              title={t('teams.transcript.empty')}
            />
          ) : (
            filteredEntries.map((entry) => {
              const active = activeOrdinal === entry.ordinal
              return (
                <div
                  key={entry.ordinal}
                  ref={(el) => {
                    entryRefs.current[entry.ordinal] = el
                  }}
                  data-testid="teams-transcript-entry"
                  className={cn(
                    'border-b px-2 py-2.5 transition-colors [border-color:var(--hairline)] last:border-b-0',
                    active && 'rounded-[var(--r-ctl)] bg-ink-fg/[0.06]'
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-aux font-semibold text-ink-fg">
                      {entry.speakerName || t('teams.transcript.speakerUnknown')}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid="teams-transcript-timestamp-btn"
                      onClick={() => handleJumpTimestamp(entry.ordinal)}
                      className="h-6 shrink-0 px-1.5 font-normal tabular-nums text-ink-fg-2"
                    >
                      {formatTranscriptOffsetMs(entry.startOffsetMs)}
                    </Button>
                  </div>
                  <p className="whitespace-pre-wrap break-words text-body text-ink-fg-1">
                    {entry.text}
                  </p>
                </div>
              )
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
