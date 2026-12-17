import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import {
  AtSign,
  ExternalLink,
  Loader2,
  MessageSquare,
  RefreshCw,
  Search,
  UserPlus,
  Users,
  X
} from 'lucide-react'

import {
  getTeamsApi,
  type TeamsChatType,
  type TeamsConversationMemberDto,
  type TeamsPersonSuggestionDto
} from '@shared/api/teams'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Popover, PopoverContent, PopoverTrigger } from '@shared/components/ui/popover'
import { openExternalUrl } from '@shared/ipc/client'
import { cn } from '@shared/lib/cn'
import { qk } from '@shared/lib/queryKeys'
import { describeError } from '@shared/lib/describeError'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess } from '@shared/state/toast'

import { TeamsAvatar } from './TeamsAvatar'
import { cleanTeamsHumanLabel } from './teamsMessageHelpers'

export interface TeamsMembersPopoverProps {
  conversationId: string
  chatType: TeamsChatType | string
  initialMembers: readonly TeamsConversationMemberDto[]
  memberCount: number
  teamsWebUrl?: string | null
  avatarRefreshNonce?: number
  open: boolean
  onOpenChange: (open: boolean) => void
  onMentionMember: (member: TeamsConversationMemberDto) => void
  onOpenOneOnOne?: (conversationId: string) => void
  children: React.ReactElement
}

function resolveMemberName(member: TeamsConversationMemberDto, fallback: string): string {
  return cleanTeamsHumanLabel(member.displayName) || member.email?.trim() || fallback
}

export function TeamsMembersPopover({
  conversationId,
  chatType,
  initialMembers,
  memberCount,
  teamsWebUrl = null,
  avatarRefreshNonce = 0,
  open,
  onOpenChange,
  onMentionMember,
  onOpenOneOnOne,
  children
}: TeamsMembersPopoverProps): React.ReactElement {
  const { t } = useTranslation()
  const api = getTeamsApi()
  const qc = useQueryClient()

  const [filterText, setFilterText] = useState('')
  const [addMode, setAddMode] = useState(false)
  const [peopleQuery, setPeopleQuery] = useState('')
  const [selectedPeople, setSelectedPeople] = useState<TeamsPersonSuggestionDto[]>([])
  const [shareHistoryAll, setShareHistoryAll] = useState(true)
  const [refreshingMembers, setRefreshingMembers] = useState(false)
  const [openingDmMri, setOpeningDmMri] = useState<string | null>(null)

  const membersQ = useQuery({
    queryKey: ['teams', 'members', conversationId],
    queryFn: () => api.listMembers(conversationId, false),
    enabled: open && typeof api.listMembers === 'function',
    staleTime: 30_000
  })

  const members = membersQ.data?.items ?? initialMembers
  const effectiveCount = membersQ.data?.memberCount ?? (members.length || memberCount)
  const canAddGroupMembers = chatType === 'group' && typeof api.addMembers === 'function'

  const filteredMembers = useMemo(() => {
    const q = filterText.trim().toLowerCase()
    if (!q) return members
    return members.filter((m) => {
      const name = (m.displayName ?? '').toLowerCase()
      const email = (m.email ?? '').toLowerCase()
      return name.includes(q) || email.includes(q)
    })
  }, [members, filterText])

  const memberMris = useMemo(() => new Set(members.map((m) => m.mri)), [members])

  const peopleQ = useQuery({
    queryKey: ['teams', 'people-search', peopleQuery.trim()],
    queryFn: () => api.searchPeople(peopleQuery.trim(), 15),
    enabled:
      open &&
      addMode &&
      canAddGroupMembers &&
      peopleQuery.trim().length > 0 &&
      typeof api.searchPeople === 'function',
    staleTime: 15_000
  })

  const addMutation = useMutation({
    mutationFn: () =>
      api.addMembers(conversationId, {
        mris: selectedPeople.map((p) => p.mri),
        shareHistoryMode: shareHistoryAll ? 'all' : 'none'
      }),
    onSuccess: (res) => {
      qc.setQueryData(['teams', 'members', conversationId], res)
      void qc.invalidateQueries({ queryKey: qk.teams.conversation(conversationId) })
      void qc.invalidateQueries({ queryKey: qk.teams.all() })
      toastSuccess(t('teams.members.addedToast'))
      setSelectedPeople([])
      setPeopleQuery('')
      setAddMode(false)
    },
    onError: (error) => {
      toastFailure({ title: t('teams.members.addFailed'), error, t })
    }
  })

  const handleRefreshRoster = async (): Promise<void> => {
    if (refreshingMembers || typeof api.listMembers !== 'function') return
    setRefreshingMembers(true)
    try {
      const fresh = await api.listMembers(conversationId, true)
      qc.setQueryData(['teams', 'members', conversationId], fresh)
      void qc.invalidateQueries({ queryKey: qk.teams.conversation(conversationId) })
    } catch (error) {
      toastFailure({ title: t('teams.members.addFailed'), error, t })
    } finally {
      setRefreshingMembers(false)
    }
  }

  const handleStartDm = async (member: TeamsConversationMemberDto): Promise<void> => {
    if (openingDmMri || typeof api.ensureOneOnOne !== 'function') return
    setOpeningDmMri(member.mri)
    try {
      const res = await api.ensureOneOnOne({
        mri: member.mri,
        email: member.email ?? undefined,
        displayName: member.displayName ?? undefined
      })
      onOpenChange(false)
      onOpenOneOnOne?.(res.conversationId)
      toastSuccess(t('teams.members.dmOpenedToast'))
    } catch (error) {
      toastFailure({ title: t('teams.members.dmFailed'), error, t })
    } finally {
      setOpeningDmMri(null)
    }
  }

  const toggleSelectPerson = (person: TeamsPersonSuggestionDto): void => {
    if (memberMris.has(person.mri)) return
    setSelectedPeople((prev) =>
      prev.some((p) => p.mri === person.mri)
        ? prev.filter((p) => p.mri !== person.mri)
        : [...prev, person]
    )
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent
        align="end"
        data-testid="teams-members-popover"
        className="w-80 p-0"
      >
        <div className="flex items-center justify-between border-b border-ink-border-soft px-3 py-2">
          <div className="flex items-center gap-1.5">
            <Users size={13} className="text-coral" aria-hidden="true" />
            <span className="text-body font-semibold text-ink-fg">
              {t('teams.members.title', { count: effectiveCount })}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <HoverTip asChild text={t('teams.members.refreshTip')}>
              <button
                type="button"
                data-testid="teams-members-refresh-btn"
                aria-label={t('teams.members.refreshTip')}
                disabled={refreshingMembers}
                onClick={() => {
                  void handleRefreshRoster()
                }}
                className="inline-flex h-6 w-6 items-center justify-center rounded text-ink-fg-2 transition-colors hover:bg-ink-3 hover:text-ink-fg disabled:opacity-50"
              >
                <RefreshCw
                  size={12}
                  aria-hidden="true"
                  className={cn(refreshingMembers && 'animate-spin')}
                />
              </button>
            </HoverTip>
            {canAddGroupMembers && (
              <Button
                type="button"
                size="sm"
                variant={addMode ? 'secondary' : 'ghost'}
                data-testid="teams-members-add-toggle"
                onClick={() => setAddMode((v) => !v)}
                className="h-6 gap-1 px-2 text-aux"
              >
                <UserPlus size={11} aria-hidden="true" />
                <span>{t('teams.members.addMemberToggle')}</span>
              </Button>
            )}
          </div>
        </div>

        {addMode && canAddGroupMembers ? (
          <div className="space-y-2 p-3" data-testid="teams-members-add-panel">
            <div className="relative flex items-center">
              <Search
                size={12}
                className="pointer-events-none absolute left-2.5 text-ink-fg-3"
                aria-hidden="true"
              />
              <input
                type="text"
                value={peopleQuery}
                onChange={(e) => setPeopleQuery(e.target.value)}
                placeholder={t('teams.members.addSearchPlaceholder')}
                data-testid="teams-members-add-search-input"
                className="h-8 w-full rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 pl-7 pr-7 text-aux text-ink-fg placeholder:text-ink-fg-3 focus:border-coral/50 focus:outline-none"
              />
              {peopleQuery && (
                <button
                  type="button"
                  aria-label={t('common.clear')}
                  onClick={() => setPeopleQuery('')}
                  className="absolute right-2 rounded p-0.5 text-ink-fg-3 hover:text-ink-fg"
                >
                  <X size={11} />
                </button>
              )}
            </div>

            {selectedPeople.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {selectedPeople.map((p) => (
                  <span
                    key={p.mri}
                    className="inline-flex items-center gap-1 rounded bg-coral/15 px-1.5 py-0.5 text-aux text-coral"
                  >
                    <span className="max-w-[120px] truncate">{p.displayName}</span>
                    <button
                      type="button"
                      aria-label={t('common.remove')}
                      onClick={() => toggleSelectPerson(p)}
                      className="rounded hover:bg-coral/20"
                    >
                      <X size={10} />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className="max-h-48 space-y-1 overflow-y-auto scrollbar-thin">
              {peopleQuery.trim().length === 0 ? null : peopleQ.isPending || peopleQ.isFetching ? (
                <div className="flex items-center gap-1.5 px-2 py-2 text-aux text-ink-fg-3">
                  <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                  <span>{t('common.loading')}</span>
                </div>
              ) : peopleQ.isError ? (
                <div className="flex items-center justify-between gap-2 px-2 py-2">
                  <span className="min-w-0 flex-1 text-aux text-fail">
                    {describeError(peopleQ.error, t).message}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void peopleQ.refetch()}
                  >
                    {t('common.reload')}
                  </Button>
                </div>
              ) : (peopleQ.data?.items.length ?? 0) === 0 ? (
                <p className="px-2 py-2 text-aux text-ink-fg-3">
                  {t('teams.members.addSearchEmpty')}
                </p>
              ) : (
                (peopleQ.data?.items ?? []).map((person) => {
                  const alreadyIn = memberMris.has(person.mri)
                  const selected = selectedPeople.some((p) => p.mri === person.mri)
                  return (
                    <button
                      key={person.mri}
                      type="button"
                      disabled={alreadyIn}
                      data-testid="teams-members-person-candidate"
                      onClick={() => toggleSelectPerson(person)}
                      className={cn(
                        'flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left transition-colors',
                        alreadyIn
                          ? 'cursor-not-allowed opacity-50'
                          : selected
                            ? 'bg-coral/15 text-ink-fg'
                            : 'hover:bg-ink-3'
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-aux font-medium text-ink-fg">
                          {person.displayName}
                        </div>
                        {person.email && (
                          <div className="truncate text-micro text-ink-fg-3">{person.email}</div>
                        )}
                      </div>
                      {alreadyIn && (
                        <span className="shrink-0 text-aux text-ink-fg-3">
                          {t('teams.members.alreadyMember')}
                        </span>
                      )}
                    </button>
                  )
                })
              )}
            </div>

            {selectedPeople.length > 0 && (
              <div className="space-y-2 border-t border-ink-border-soft pt-2">
                <label className="flex cursor-pointer items-center gap-2 text-aux text-ink-fg-2">
                  <input
                    type="checkbox"
                    checked={shareHistoryAll}
                    onChange={(e) => setShareHistoryAll(e.target.checked)}
                  />
                  <span>
                    {shareHistoryAll
                      ? t('teams.members.shareHistoryAll')
                      : t('teams.members.shareHistoryNone')}
                  </span>
                </label>
                <Button
                  type="button"
                  size="sm"
                  data-testid="teams-members-add-confirm-btn"
                  pending={addMutation.isPending}
                  onClick={() => addMutation.mutate()}
                  className="h-7 w-full text-aux"
                >
                  {t('teams.members.addConfirm', { count: selectedPeople.length })}
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-2 p-2.5">
            <div className="relative flex items-center">
              <Search
                size={12}
                className="pointer-events-none absolute left-2.5 text-ink-fg-3"
                aria-hidden="true"
              />
              <input
                type="text"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder={t('teams.members.filterPlaceholder')}
                data-testid="teams-members-filter-input"
                className="h-7 w-full rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 pl-7 pr-2 text-aux text-ink-fg placeholder:text-ink-fg-3 focus:border-coral/50 focus:outline-none"
              />
            </div>

            <div className="max-h-64 space-y-1 overflow-y-auto scrollbar-thin">
              {membersQ.isLoading && members.length === 0 ? (
                <div className="flex items-center gap-1.5 px-2 py-2 text-aux text-ink-fg-3">
                  <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                  <span>{t('common.loading')}</span>
                </div>
              ) : filteredMembers.length === 0 ? (
                <p className="px-2 py-2 text-aux text-ink-fg-3">{t('teams.members.empty')}</p>
              ) : (
                filteredMembers.map((m) => {
                  const name = resolveMemberName(m, t('teams.message.unknownSender'))
                  return (
                    <div
                      key={m.mri}
                      data-testid="teams-members-row"
                      className="group flex items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-ink-3/70"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <TeamsAvatar
                          name={name}
                          mri={m.mri}
                          refreshNonce={avatarRefreshNonce}
                          size="xs"
                        />
                        <div className="min-w-0">
                          <div className="truncate text-aux font-medium text-ink-fg">{name}</div>
                          {m.email && (
                            <div className="truncate text-micro text-ink-fg-3">{m.email}</div>
                          )}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <HoverTip asChild text={t('teams.members.mentionAction')}>
                          <button
                            type="button"
                            data-testid="teams-members-mention-btn"
                            aria-label={t('teams.members.mentionAction')}
                            onClick={() => {
                              onMentionMember(m)
                              onOpenChange(false)
                            }}
                            className="inline-flex h-6 w-6 items-center justify-center rounded text-ink-fg-2 transition-colors hover:bg-coral/15 hover:text-coral"
                          >
                            <AtSign size={12} />
                          </button>
                        </HoverTip>
                        {chatType !== 'oneOnOne' && onOpenOneOnOne && (
                          <HoverTip asChild text={t('teams.members.dmAction')}>
                            <button
                              type="button"
                              data-testid="teams-members-dm-btn"
                              aria-label={t('teams.members.dmAction')}
                              disabled={openingDmMri === m.mri}
                              onClick={() => {
                                void handleStartDm(m)
                              }}
                              className="inline-flex h-6 w-6 items-center justify-center rounded text-ink-fg-2 transition-colors hover:bg-ink-4 hover:text-ink-fg disabled:opacity-50"
                            >
                              {openingDmMri === m.mri ? (
                                <Loader2 size={12} className="animate-spin" />
                              ) : (
                                <MessageSquare size={12} />
                              )}
                            </button>
                          </HoverTip>
                        )}
                      </div>
                    </div>
                  )
                })
              )}
            </div>

            {!canAddGroupMembers && teamsWebUrl && (
              <div className="border-t border-ink-border-soft pt-2">
                <button
                  type="button"
                  onClick={() => openExternalUrl(teamsWebUrl)}
                  className="inline-flex items-center gap-1 text-aux text-ink-fg-2 hover:text-ink-fg"
                >
                  <ExternalLink size={11} aria-hidden="true" />
                  <span>{t('teams.members.manageInTeams')}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
