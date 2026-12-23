import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import {
  getTeamsApi,
  type TeamsConversationListResponse,
  type TeamsMeetingByEventResponse
} from '@shared/api/teams'
import type { CalendarEventOccurrence } from '@shared/api/types'
import { TeamsConversationView } from '@shared/components/teams/TeamsConversationView'
import { TeamsTranscriptViewer } from '@shared/components/teams/TeamsTranscriptViewer'
import { formatTeamsTimestamp } from '@shared/components/teams/teamsMessageHelpers'
import {
  BookOpenIcon,
  FileText,
  Link2,
  MessageSquare,
  RefreshCwIcon,
  SearchIcon,
  ShieldAlert,
  Unlink,
  X
} from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Input } from '@shared/components/ui/input'
import { Surface } from '@shared/components/ui/Surface'
import { enumLabel } from '@shared/lib/enumLabel'
import { toastFailure } from '@shared/lib/toastFailure'
import { useTeamsWorkspace } from '@shared/state/teams'
import { toastSuccess } from '@shared/state/toast'

import { DetailSection } from './detail/DetailSection'
import { useBlockCalendarKeys } from './hooks/useCalendarShortcuts'

export interface CalendarTeamsSectionProps {
  occurrence: CalendarEventOccurrence
  /** 去了别的页面，收起日程详情。 */
  onCloseDetail: () => void
}

export function CalendarTeamsSection({
  occurrence,
  onCloseDetail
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

  const chatOpen = chatDrawerOpen && link !== null
  useBlockCalendarKeys(chatOpen || activeTranscriptId !== null)
  const chatRef = useRef<HTMLDivElement>(null)
  const pickerButtonRef = useRef<HTMLButtonElement>(null)
  // 焦点不一定在聊天窗里（用鼠标点开时还在按钮上），所以在窗口上听。
  useEffect(() => {
    if (!chatOpen) return
    const onKey = (evt: KeyboardEvent): void => {
      if (evt.key !== 'Escape' || evt.defaultPrevented || evt.isComposing) return
      const layer = evt.target instanceof Element ? evt.target.closest('[role="dialog"]') : null
      if (layer !== null && layer !== chatRef.current) return
      evt.preventDefault()
      setChatDrawerOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [chatOpen])

  return (
    <div data-testid="calendar-teams-section">
      {meetingQ.isLoading ? (
        <span className="skel mb-5" style={{ width: '40%' }} />
      ) : isLinked && link ? (
        <DetailSection title={t('teams.meeting.sectionLabel', 'Teams 会议')}>
          <div className="space-y-3 leading-6">
            <div>
              <p data-testid="calendar-teams-chat-title" className="truncate text-ink-fg">
                {data?.conversation?.displayName || link.threadId}
              </p>
              <p className="text-ink-fg-2">
                {
                  enumLabel(t, 'teams.meeting.linkSource', link.linkSource, {
                    onUnknown: 'generic'
                  }).text
                }
              </p>
              {isForbidden && (
                <p
                  data-testid="calendar-teams-external-forbidden"
                  className="flex items-start gap-1.5 text-warn"
                >
                  <span className="flex h-6 shrink-0 items-center">
                    <ShieldAlert size={14} strokeWidth={2} aria-hidden />
                  </span>
                  <span>{t('teams.meeting.externalForbidden')}</span>
                </p>
              )}
              <div className="mt-1 flex flex-wrap items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  data-testid="calendar-teams-open-chat-btn"
                  onClick={() => setChatDrawerOpen(true)}
                >
                  <MessageSquare />
                  <span>{t('teams.meeting.openChat')}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  data-testid="calendar-teams-unlink-btn"
                  pending={unlinkMutation.isPending}
                  onClick={() => unlinkMutation.mutate(link.threadId)}
                >
                  <Unlink />
                  <span>{t('teams.meeting.unlink')}</span>
                </Button>
              </div>
            </div>

            {/* Recordings & Transcripts */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-ink-fg-2">{t('teams.meeting.transcriptsTitle')}</span>
                {!isForbidden && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    data-testid="calendar-teams-sync-transcripts-btn"
                    pending={syncTranscriptsMutation.isPending}
                    onClick={() => syncTranscriptsMutation.mutate(link.threadId)}
                    className="-mr-2.5"
                  >
                    <RefreshCwIcon />
                    <span>{t('teams.meeting.syncTranscripts')}</span>
                  </Button>
                )}
              </div>

              {data?.transcripts.map((tr) => (
                <div key={tr.id} data-testid="calendar-teams-transcript-row">
                  <p className="truncate text-ink-fg">
                    {tr.meetingTitle ||
                      formatTeamsTimestamp(tr.recordingStartMs, i18n?.language ?? 'en-US')}
                  </p>
                  <p className="text-ink-fg-2">
                    {t('teams.meeting.transcriptMeta', {
                      count: tr.entryCount,
                      speakers: tr.speakers.length
                    })}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      data-testid="calendar-teams-view-transcript-btn"
                      onClick={() => setActiveTranscriptId(tr.id)}
                    >
                      <FileText />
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
                          onCloseDetail()
                        }}
                      >
                        <BookOpenIcon />
                        <span>{t('teams.meeting.openInLibrary')}</span>
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </DetailSection>
      ) : (
        <div
          className="mb-5 text-aux"
          onKeyDown={(evt) => {
            if (!pickerOpen || evt.key !== 'Escape' || evt.nativeEvent.isComposing) return
            evt.preventDefault()
            setPickerOpen(false)
            pickerButtonRef.current?.focus()
          }}
        >
          <Button
            ref={pickerButtonRef}
            type="button"
            size="sm"
            variant="ghost"
            className="-ml-2.5 font-normal text-ink-fg-2"
            data-testid="calendar-teams-link-picker-btn"
            aria-expanded={pickerOpen}
            onClick={() => setPickerOpen((v) => !v)}
          >
            <Link2 />
            <span>{t('teams.meeting.linkChat')}</span>
          </Button>

          {pickerOpen && (
            <Surface data-testid="calendar-teams-link-picker" className="mt-1 space-y-1.5 p-2">
              <div className="relative">
                <SearchIcon
                  size={14}
                  active={false}
                  className="pointer-events-none absolute inset-y-0 left-2.5 my-auto text-ink-fg-2"
                />
                <Input
                  type="search"
                  data-testid="calendar-teams-picker-search"
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                  placeholder={t('teams.meeting.linkPickerPlaceholder')}
                  className="pl-8 pr-2"
                />
              </div>

              <div className="scrollbar-thin max-h-40 overflow-y-auto">
                {pickerQ.isPending ? (
                  <p className="py-1.5 text-center text-ink-fg-2">{t('common.loading')}</p>
                ) : pickerQ.isError ? (
                  <p className="py-1.5 text-center text-fail">{t('teams.meeting.linkFailed')}</p>
                ) : (pickerQ.data?.items ?? []).length === 0 ? (
                  <p className="py-1.5 text-center text-ink-fg-2">
                    {t('teams.meeting.linkPickerEmpty')}
                  </p>
                ) : (
                  (pickerQ.data?.items ?? []).map((conv) => (
                    <div
                      key={conv.conversationId}
                      data-testid="calendar-teams-picker-item"
                      className="flex items-center justify-between gap-2 rounded-[var(--r-ctl)] pl-2 hover:bg-ink-fg/[0.04]"
                    >
                      <span className="min-w-0 truncate">
                        {conv.displayName || conv.conversationId}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        data-testid="calendar-teams-picker-select-btn"
                        pending={
                          linkMutation.isPending && linkMutation.variables === conv.conversationId
                        }
                        onClick={() => linkMutation.mutate(conv.conversationId)}
                      >
                        {t('teams.meeting.linkAction')}
                      </Button>
                    </div>
                  ))
                )}
              </div>
            </Surface>
          )}
        </div>
      )}

      {/* Shared Dual-Host Teams Drawer */}
      {chatDrawerOpen &&
        link &&
        createPortal(
          <div data-testid="calendar-teams-chat-drawer" className="fixed inset-0 z-50">
            {/* eslint-disable-next-line mailagent/no-raw-control -- 遮罩：铺满整屏的点击区，没有控件外观 */}
            <button
              type="button"
              tabIndex={-1}
              aria-label={t('common.close')}
              onClick={() => setChatDrawerOpen(false)}
              className="absolute inset-0 cursor-default bg-black/40"
            />
            <div
              ref={chatRef}
              role="dialog"
              aria-modal="true"
              aria-label={t('teams.drawer.evidenceTitle')}
              className="absolute inset-y-0 right-0 flex w-[480px] max-w-[92vw] flex-col border-l border-[var(--hairline)] bg-ink-2 text-body [box-shadow:var(--pop-shadow)]"
            >
              <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--hairline)] pl-4 pr-2.5">
                <h2 className="text-body font-semibold text-ink-fg">
                  {t('teams.drawer.evidenceTitle')}
                </h2>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={t('common.close')}
                  onClick={() => setChatDrawerOpen(false)}
                  className="w-7 shrink-0 px-0 text-ink-fg-2"
                >
                  <X />
                </Button>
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
                    onCloseDetail()
                  }}
                />
              </div>
            </div>
          </div>,
          document.body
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
          onCloseDetail()
        }}
      />
    </div>
  )
}
