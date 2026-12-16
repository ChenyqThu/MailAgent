import { useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { BookOpen, Clock, FileText, Search, Users } from 'lucide-react'

import { getTeamsApi, type TeamsTranscriptDetailResponse } from '@shared/api/teams'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { Button } from '@shared/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'
import { cn } from '@shared/lib/cn'

import { formatTeamsTimestamp, formatTranscriptOffsetMs } from './teamsMessageHelpers'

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
  const navigate = useNavigate()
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
      void navigate({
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
              <DialogTitle className="flex items-center gap-2">
                <FileText size={15} className="shrink-0 text-coral" aria-hidden="true" />
                <span className="truncate">
                  {detail?.meetingTitle || t('teams.transcript.title')}
                </span>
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
                className="h-7 shrink-0 gap-1.5 px-2.5 text-aux"
              >
                <BookOpen size={12} aria-hidden="true" />
                <span>{t('teams.meeting.openInLibrary')}</span>
              </Button>
            )}
          </div>
        </DialogHeader>

        {detail && (
          <div className="space-y-2 border-b border-ink-border-soft pb-2.5">
            <div className="relative">
              <Search
                size={12}
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-fg-3"
              />
              <input
                type="search"
                data-testid="teams-transcript-search-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('teams.transcript.searchPlaceholder')}
                className="w-full rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 py-1.5 pl-8 pr-3 text-aux text-ink-fg placeholder:text-ink-fg-3 focus:border-coral focus:outline-none"
              />
            </div>

            {speakers.length > 0 && (
              <div
                data-testid="teams-transcript-speaker-filters"
                className="flex flex-wrap items-center gap-1"
              >
                <Users size={12} className="mr-1 text-ink-fg-3" aria-hidden="true" />
                <button
                  type="button"
                  data-testid="teams-transcript-speaker-all"
                  onClick={() => setSelectedSpeaker(null)}
                  className={cn(
                    'rounded-full px-2 py-0.5 text-aux transition-colors',
                    selectedSpeaker === null
                      ? 'bg-coral/15 font-medium text-coral'
                      : 'bg-ink-3 text-ink-fg-2 hover:text-ink-fg'
                  )}
                >
                  {t('teams.transcript.allSpeakers')}
                </button>
                {speakers.map((sp) => (
                  <button
                    key={sp}
                    type="button"
                    data-testid="teams-transcript-speaker-chip"
                    onClick={() => setSelectedSpeaker((cur) => (cur === sp ? null : sp))}
                    className={cn(
                      'rounded-full px-2 py-0.5 text-aux transition-colors',
                      selectedSpeaker === sp
                        ? 'bg-coral/15 font-medium text-coral'
                        : 'bg-ink-3 text-ink-fg-2 hover:text-ink-fg'
                    )}
                  >
                    {sp}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto py-2 scrollbar-thin">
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
                    'rounded-[var(--r-ctl)] border px-3 py-2 transition-colors',
                    active
                      ? 'border-coral bg-coral/[0.08]'
                      : 'border-ink-border-soft bg-ink-2/70'
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-aux font-semibold text-ink-fg">
                      {entry.speakerName || t('teams.transcript.speakerUnknown')}
                    </span>
                    <button
                      type="button"
                      data-testid="teams-transcript-timestamp-btn"
                      onClick={() => handleJumpTimestamp(entry.ordinal)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-micro text-coral hover:bg-coral/12"
                    >
                      <Clock size={10} aria-hidden="true" />
                      <span>{formatTranscriptOffsetMs(entry.startOffsetMs)}</span>
                    </button>
                  </div>
                  <p className="mt-1 whitespace-pre-wrap break-words text-body text-ink-fg-1">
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
