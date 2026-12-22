import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import {
  getTeamsApi,
  type TeamsChatType,
  type TeamsConversationMemberDto,
  type TeamsPersonSuggestionDto
} from '@shared/api/teams'
import {
  AtSign,
  ExternalLinkIcon,
  Loader2,
  MessageSquare,
  RefreshCwIcon,
  UserPlusIcon
} from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Checkbox } from '@shared/components/ui/checkbox'
import { Chip } from '@shared/components/ui/Chip'
import { ListRow } from '@shared/components/ui/ListRow'
import { Popover, PopoverContent, PopoverTrigger } from '@shared/components/ui/popover'
import { StatusText } from '@shared/components/ui/StatusText'
import { openExternalUrl } from '@shared/ipc/client'
import { cn } from '@shared/lib/cn'
import { qk } from '@shared/lib/queryKeys'
import { describeError } from '@shared/lib/describeError'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess } from '@shared/state/toast'

import { TeamsAvatar } from './TeamsAvatar'
import { TeamsIconButton } from './TeamsIconButton'
import { TeamsSearchInput } from './TeamsSearchInput'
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
        <div className="flex items-center justify-between gap-2 pb-1 pl-3 pr-2 pt-2">
          <span className="text-body font-semibold text-ink-fg">
            {t('teams.members.title', { count: effectiveCount })}
          </span>
          <div className="flex items-center gap-1">
            <TeamsIconButton
              data-testid="teams-members-refresh-btn"
              label={t('teams.members.refreshTip')}
              disabled={refreshingMembers}
              onClick={() => {
                void handleRefreshRoster()
              }}
            >
              {refreshingMembers ? <Loader2 className="animate-spin" /> : <RefreshCwIcon />}
            </TeamsIconButton>
            {canAddGroupMembers && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-testid="teams-members-add-toggle"
                onClick={() => setAddMode((v) => !v)}
                className={cn('px-2 text-ink-fg-2', addMode && 'bg-ink-fg/[0.08] text-ink-fg')}
              >
                <UserPlusIcon />
                {t('teams.members.addMemberToggle')}
              </Button>
            )}
          </div>
        </div>

        {addMode && canAddGroupMembers ? (
          <div className="space-y-2 px-3 pb-3 pt-1" data-testid="teams-members-add-panel">
            <TeamsSearchInput
              type="text"
              data-testid="teams-members-add-search-input"
              value={peopleQuery}
              onValueChange={setPeopleQuery}
              placeholder={t('teams.members.addSearchPlaceholder')}
            />

            {selectedPeople.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {selectedPeople.map((p) => (
                  <Chip
                    key={p.mri}
                    onRemove={() => toggleSelectPerson(p)}
                    removeLabel={t('teams.members.removeSelected', { name: p.displayName })}
                    className="max-w-[160px]"
                  >
                    {p.displayName}
                  </Chip>
                ))}
              </div>
            )}

            <div className="-mx-1 max-h-48 overflow-y-auto scrollbar-thin">
              {peopleQuery.trim().length === 0 ? null : peopleQ.isPending || peopleQ.isFetching ? (
                <StatusText icon={<Loader2 className="animate-spin" />} className="px-2 py-2">
                  {t('common.loading')}
                </StatusText>
              ) : peopleQ.isError ? (
                <div className="flex items-center justify-between gap-2 px-2 py-2">
                  <span className="min-w-0 flex-1 text-aux text-fail">
                    {describeError(peopleQ.error, t).message}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => void peopleQ.refetch()}
                  >
                    {t('common.reload')}
                  </Button>
                </div>
              ) : (peopleQ.data?.items.length ?? 0) === 0 ? (
                <p className="px-2 py-2 text-aux text-ink-fg-2">
                  {t('teams.members.addSearchEmpty')}
                </p>
              ) : (
                (peopleQ.data?.items ?? []).map((person) => {
                  const alreadyIn = memberMris.has(person.mri)
                  const selected = selectedPeople.some((p) => p.mri === person.mri)
                  return (
                    <ListRow
                      key={person.mri}
                      data-testid="teams-members-person-candidate"
                      title={person.displayName}
                      description={person.email || undefined}
                      // 已在群里的不能选，留出勾选框的宽度，名字才和上下行对齐。
                      leading={<span />}
                      checked={alreadyIn ? undefined : selected}
                      meta={alreadyIn ? t('teams.members.alreadyMember') : undefined}
                      onOpen={() => {
                        if (!alreadyIn) toggleSelectPerson(person)
                      }}
                      buttonProps={{ disabled: alreadyIn }}
                      className={cn('px-2 py-1.5', alreadyIn && 'opacity-50')}
                    />
                  )
                })
              )}
            </div>

            {selectedPeople.length > 0 && (
              <div className="space-y-2 pt-1">
                <label className="flex cursor-pointer items-center gap-2 text-aux text-ink-fg-2">
                  <Checkbox
                    checked={shareHistoryAll}
                    onCheckedChange={(checked) => setShareHistoryAll(checked === true)}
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
                  className="w-full"
                >
                  {t('teams.members.addConfirm', { count: selectedPeople.length })}
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-2 px-3 pb-2 pt-1">
            <TeamsSearchInput
              type="text"
              data-testid="teams-members-filter-input"
              value={filterText}
              onValueChange={setFilterText}
              placeholder={t('teams.members.filterPlaceholder')}
            />

            <div className="-mx-1 max-h-64 overflow-y-auto scrollbar-thin">
              {membersQ.isLoading && members.length === 0 ? (
                <StatusText icon={<Loader2 className="animate-spin" />} className="px-2 py-2">
                  {t('common.loading')}
                </StatusText>
              ) : filteredMembers.length === 0 ? (
                <p className="px-2 py-2 text-aux text-ink-fg-2">{t('teams.members.empty')}</p>
              ) : (
                filteredMembers.map((m) => {
                  const name = resolveMemberName(m, t('teams.message.unknownSender'))
                  return (
                    <ListRow
                      key={m.mri}
                      data-testid="teams-members-row"
                      className="px-2 py-1.5"
                      leading={
                        <TeamsAvatar
                          name={name}
                          mri={m.mri}
                          refreshNonce={avatarRefreshNonce}
                          size="xs"
                        />
                      }
                      title={name}
                      description={m.email || undefined}
                      trailing={
                        <span className="flex items-center gap-0.5">
                          <TeamsIconButton
                            data-testid="teams-members-mention-btn"
                            label={t('teams.members.mentionAction')}
                            onClick={() => {
                              onMentionMember(m)
                              onOpenChange(false)
                            }}
                          >
                            <AtSign />
                          </TeamsIconButton>
                          {chatType !== 'oneOnOne' && onOpenOneOnOne && (
                            <TeamsIconButton
                              data-testid="teams-members-dm-btn"
                              label={t('teams.members.dmAction')}
                              pending={openingDmMri === m.mri}
                              onClick={() => {
                                void handleStartDm(m)
                              }}
                            >
                              <MessageSquare />
                            </TeamsIconButton>
                          )}
                        </span>
                      }
                    />
                  )
                })
              )}
            </div>

            {!canAddGroupMembers && teamsWebUrl && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => openExternalUrl(teamsWebUrl)}
                className="-ml-1 px-2 text-ink-fg-2"
              >
                <ExternalLinkIcon />
                {t('teams.members.manageInTeams')}
              </Button>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
