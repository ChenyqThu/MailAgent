import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import {
  BookOpen,
  FileText,
  Link2,
  Link2Off,
  MessageSquare,
  RefreshCw,
  Search,
  ShieldAlert,
  X
} from 'lucide-react'

import {
  getTeamsApi,
  type TeamsConversationListResponse,
  type TeamsMeetingByEventResponse
} from '@shared/api/teams'
import type { CalendarEventOccurrence } from '@shared/api/types'
import { TeamsConversationView } from '@shared/components/teams/TeamsConversationView'
import { TeamsTranscriptViewer } from '@shared/components/teams/TeamsTranscriptViewer'
import { formatTeamsTimestamp } from '@shared/components/teams/teamsMessageHelpers'
import { Button } from '@shared/components/ui/button'
import { enumLabel } from '@shared/lib/enumLabel'
import { toastFailure } from '@shared/lib/toastFailure'
import { useTeamsWorkspace } from '@shared/state/teams'
import { toastSuccess } from '@shared/state/toast'

export interface CalendarTeamsSectionProps {
  occurrence: CalendarEventOccurrence
  onCloseParentDrawer: () => void
}

export function CalendarTeamsSection({
  occurrence,
  onCloseParentDrawer
}: CalendarTeamsSectionProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const api = getTeamsApi()

  const [chatDrawerOpen, setChatDrawerOpen] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerQuery, setPickerQuery] = useState('')
  const [activeTranscriptId, setActiveTranscriptId] = useState<number | null>(null)

  const icalUid = occurrence.ical_uid
  const meetingQueryKey = ['teams', 'meetingByEvent', icalUid] as const

  const meetingQ = useQuery<TeamsMeetingByEventResponse>({
    queryKey: meetingQueryKey,
    queryFn: () => api.getMeetingByEvent(icalUid),
    enabled: Boolean(icalUid),
    staleTime: 20_000,
    retry: false
  })

  const pickerQ = useQuery<TeamsConversationListResponse>({
    queryKey: ['teams', 'meetingLinkPicker', pickerQuery],
    queryFn: () =>
      api.listConversations({
        filter: 'all',
        q: pickerQuery.trim() || undefined,
        limit: 25
      }),
    enabled: pickerOpen,
    staleTime: 15_000
  })

  const linkMutation = useMutation({
    mutationFn: (threadId: string) =>
      api.linkMeeting({
        icalUid,
        threadId,
        joinUrl: occurrence.url || null
      }),
    onSuccess: () => {
      setPickerOpen(false)
      toastSuccess(t('teams.meeting.linkedToast'))
      void qc.invalidateQueries({ queryKey: meetingQueryKey })
    },
    onError: (error) => {
      toastFailure({ title: t('teams.meeting.linkFailed'), error, t })
    }
  })

  const unlinkMutation = useMutation({
    mutationFn: (threadId: string) => api.unlinkMeeting({ icalUid, threadId }),
    onSuccess: () => {
      setChatDrawerOpen(false)
      toastSuccess(t('teams.meeting.unlinkedToast'))
      void qc.invalidateQueries({ queryKey: meetingQueryKey })
    },
    onError: (error) => {
      toastFailure({ title: t('teams.meeting.unlinkFailed'), error, t })
    }
  })

  const syncTranscriptsMutation = useMutation({
    mutationFn: (threadId: string) => api.syncTranscripts(threadId),
    onSuccess: () => {
      toastSuccess(t('teams.meeting.transcriptSyncedToast'))
      void qc.invalidateQueries({ queryKey: meetingQueryKey })
    },
    onError: (error) => {
      toastFailure({ title: t('teams.meeting.transcriptSyncFailed'), error, t })
    }
  })

  const data = meetingQ.data
  const link = data?.link ?? null
  const isLinked = Boolean(data?.linked && link)
  const isForbidden = link?.accessStatus === 'external_forbidden'

  return (
    <div data-testid="calendar-teams-section" className="space-y-2.5">
      {meetingQ.isLoading ? (
        <span className="skel" style={{ width: '65%' }} />
      ) : isLinked && link ? (
        <>
          <div className="rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <p
                  data-testid="calendar-teams-chat-title"
                  className="truncate text-aux font-medium text-ink-fg"
                >
                  {data?.conversation?.displayName || link.threadId}
                </p>
                <p className="text-aux text-ink-fg-3">
                  {
                    enumLabel(t, 'teams.meeting.linkSource', link.linkSource, {
                      onUnknown: 'generic'
                    }).text
                  }
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  data-testid="calendar-teams-open-chat-btn"
                  onClick={() => setChatDrawerOpen(true)}
                  className="h-7 gap-1 px-2.5 text-aux"
                >
                  <MessageSquare size={12} aria-hidden="true" />
                  <span>{t('teams.meeting.openChat')}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  data-testid="calendar-teams-unlink-btn"
                  pending={unlinkMutation.isPending}
                  onClick={() => unlinkMutation.mutate(link.threadId)}
                  className="h-7 gap-1 px-2 text-aux text-ink-fg-2"
                >
                  <Link2Off size={12} aria-hidden="true" />
                  <span>{t('teams.meeting.unlink')}</span>
                </Button>
              </div>
            </div>

            {isForbidden && (
              <div
                data-testid="calendar-teams-external-forbidden"
                className="mt-2 flex items-center gap-1.5 rounded bg-warn/12 px-2 py-1.5 text-aux text-warn"
              >
                <ShieldAlert size={13} aria-hidden="true" />
                <span>{t('teams.meeting.externalForbidden')}</span>
              </div>
            )}
          </div>

          {/* Recordings & Transcripts */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-aux font-medium text-ink-fg-2">
                {t('teams.meeting.transcriptsTitle')}
              </span>
              {!isForbidden && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  data-testid="calendar-teams-sync-transcripts-btn"
                  pending={syncTranscriptsMutation.isPending}
                  onClick={() => syncTranscriptsMutation.mutate(link.threadId)}
                  className="h-6 gap-1 px-2 text-aux text-ink-fg-2"
                >
                  <RefreshCw size={11} aria-hidden="true" />
                  <span>{t('teams.meeting.syncTranscripts')}</span>
                </Button>
              )}
            </div>

            {data?.transcripts.map((tr) => (
              <div
                key={tr.id}
                data-testid="calendar-teams-transcript-row"
                className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-ctl)] border border-ink-border-soft bg-ink-2/70 px-2.5 py-2"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-aux font-medium text-ink-fg">
                    {tr.meetingTitle ||
                      formatTeamsTimestamp(tr.recordingStartMs, i18n?.language ?? 'en-US')}
                  </p>
                  <p className="text-aux text-ink-fg-3">
                    {t('teams.meeting.transcriptMeta', {
                      count: tr.entryCount,
                      speakers: tr.speakers.length
                    })}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    data-testid="calendar-teams-view-transcript-btn"
                    onClick={() => setActiveTranscriptId(tr.id)}
                    className="h-6 gap-1 px-2 text-aux"
                  >
                    <FileText size={11} aria-hidden="true" />
                    <span>{t('teams.meeting.viewTranscript')}</span>
                  </Button>
                  {tr.libraryFileId != null && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      data-testid="calendar-teams-library-btn"
                      onClick={() => {
                        void navigate({
                          to: '/library',
                          search: { file: tr.libraryFileId } as never
                        })
                        onCloseParentDrawer()
                      }}
                      className="h-6 gap-1 px-2 text-aux text-coral"
                    >
                      <BookOpen size={11} aria-hidden="true" />
                      <span>{t('teams.meeting.openInLibrary')}</span>
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="empty-field text-aux">{t('teams.meeting.notLinked')}</span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid="calendar-teams-link-picker-btn"
              onClick={() => setPickerOpen((v) => !v)}
              className="h-7 gap-1 px-2.5 text-aux"
            >
              <Link2 size={12} aria-hidden="true" />
              <span>{t('teams.meeting.linkChat')}</span>
            </Button>
          </div>

          {pickerOpen && (
            <div
              data-testid="calendar-teams-link-picker"
              className="rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 p-2.5"
            >
              <div className="relative mb-2">
                <Search
                  size={12}
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-fg-3"
                />
                <input
                  type="search"
                  data-testid="calendar-teams-picker-search"
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                  placeholder={t('teams.meeting.linkPickerPlaceholder')}
                  className="w-full rounded-[var(--r-ctl)] border border-ink-border bg-ink-3 py-1 pl-7 pr-2 text-aux text-ink-fg placeholder:text-ink-fg-3 focus:border-coral focus:outline-none"
                />
              </div>

              <div className="max-h-40 space-y-1 overflow-y-auto scrollbar-thin">
                {pickerQ.isPending ? (
                  <p className="py-2 text-center text-aux text-ink-fg-3">{t('common.loading')}</p>
                ) : pickerQ.isError ? (
                  <p className="py-2 text-center text-aux text-fail">
                    {t('teams.meeting.linkFailed')}
                  </p>
                ) : (pickerQ.data?.items ?? []).length === 0 ? (
                  <p className="py-2 text-center text-aux text-ink-fg-3">
                    {t('teams.meeting.linkPickerEmpty')}
                  </p>
                ) : (
                  (pickerQ.data?.items ?? []).map((conv) => (
                    <div
                      key={conv.conversationId}
                      data-testid="calendar-teams-picker-item"
                      className="flex items-center justify-between gap-2 rounded px-2 py-1 text-aux hover:bg-ink-3"
                    >
                      <span className="min-w-0 truncate text-ink-fg-1">
                        {conv.displayName || conv.conversationId}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        data-testid="calendar-teams-picker-select-btn"
                        pending={
                          linkMutation.isPending && linkMutation.variables === conv.conversationId
                        }
                        onClick={() => linkMutation.mutate(conv.conversationId)}
                        className="h-6 shrink-0 px-2 text-aux"
                      >
                        {t('teams.meeting.linkAction')}
                      </Button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Shared Dual-Host Teams Drawer */}
      {chatDrawerOpen && link && (
        <div
          data-testid="calendar-teams-chat-drawer"
          className="fixed inset-0 z-50"
          onKeyDown={(evt) => {
            if (evt.key === 'Escape') {
              evt.stopPropagation()
              setChatDrawerOpen(false)
            }
          }}
        >
          <button
            type="button"
            tabIndex={-1}
            aria-label={t('common.close')}
            onClick={() => setChatDrawerOpen(false)}
            className="absolute inset-0 bg-black/35"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('teams.drawer.evidenceTitle')}
            className="absolute inset-y-0 right-0 flex w-[480px] max-w-[92vw] flex-col border-l border-[var(--hairline)] bg-ink-2 shadow-md"
          >
            <header className="flex items-center justify-between gap-2 border-b border-ink-border-soft px-4 py-3">
              <h2 className="text-body font-semibold text-ink-fg">
                {t('teams.drawer.evidenceTitle')}
              </h2>
              <button
                type="button"
                aria-label={t('common.close')}
                onClick={() => setChatDrawerOpen(false)}
                className="rounded-[var(--r-ctl)] p-1.5 hover:bg-ink-3"
              >
                <X size={15} />
              </button>
            </header>
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-thin">
              <TeamsConversationView
                host="drawer"
                conversationId={link.threadId}
                focusMessageId={link.rootMessageId}
                onOpenInTab={(convId, msgId) => {
                  useTeamsWorkspace.getState().selectConversation(convId, {
                    title: data?.conversation?.displayName || undefined,
                    focusMessageId: msgId ?? null
                  })
                  void navigate({ to: '/teams' })
                  setChatDrawerOpen(false)
                  onCloseParentDrawer()
                }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Structured Transcript Viewer */}
      <TeamsTranscriptViewer
        transcriptId={activeTranscriptId}
        open={activeTranscriptId !== null}
        onOpenChange={(next) => {
          if (!next) setActiveTranscriptId(null)
        }}
        onOpenLibraryFile={(fileId) => {
          void navigate({ to: '/library', search: { file: fileId } as never })
          setActiveTranscriptId(null)
          onCloseParentDrawer()
        }}
      />
    </div>
  )
}
