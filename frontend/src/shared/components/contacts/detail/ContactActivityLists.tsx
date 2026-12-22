import { useMemo } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { CONTACT_MAIL_DIRECTIONS } from '@shared/api/types/contact'
import type { ContactMailDirection } from '@shared/api/types/contact'
import type { MatterStatus } from '@shared/api/types/matter'
import { MATTER_STATUS_ICONS } from '@shared/components/matters/matterVocab'
import { useMatterNavigation } from '@shared/components/matters/navigation'
import { useTeamsEnabled } from '@shared/components/teams/hooks'
import {
  cleanTeamsHumanLabel,
  redactTeamsSensitiveUrls
} from '@shared/components/teams/teamsMessageHelpers'
import { Button } from '@shared/components/ui/button'
import { ListRow } from '@shared/components/ui/ListRow'
import { SegmentedControl } from '@shared/components/ui/segmented'
import { StatusText } from '@shared/components/ui/StatusText'
import { useNowTick } from '@shared/hooks/useNowTick'
import { enumLabel } from '@shared/lib/enumLabel'
import { formatMatterAgo } from '@shared/lib/matterDerive'
import { useActiveEmail } from '@shared/state/active-email'
import { useTeamsWorkspace } from '@shared/state/teams'

import { useContactMails, useContactMatters, useContactTeamsActivity } from '../hooks'
import { Bar } from '../ContactSkeleton'
import { InlineLoadError, SecHead } from '../parts'

function ActivitySkeleton(): React.ReactElement {
  return (
    <div aria-hidden className="flex flex-col gap-3 px-2.5 py-2.5">
      <Bar w="64%" />
      <Bar w="52%" />
      <Bar w="58%" />
    </div>
  )
}

function EmptyLine({ children }: { children: React.ReactNode }): React.ReactElement {
  return <p className="text-aux text-ink-fg-2">{children}</p>
}

// ── 关联邮件 ──────────────────────────────────────────────────────────────────

/** 🔴 `direction` 由 `ContactDetail` 持有（waterfall 拆解）：顶层要用同一个方向声明同一条
 *  查询，两处的 queryKey 才是同一个 —— 状态留在这里的话顶层只能猜一个方向，猜错就是白发一次。 */
export function ContactMailList({
  contactId,
  direction,
  onDirectionChange
}: {
  contactId: number
  direction: ContactMailDirection
  onDirectionChange(direction: ContactMailDirection): void
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const setActiveEmail = useActiveEmail((state) => state.setActive)
  const now = useNowTick()
  const query = useContactMails(contactId, direction)
  const items = useMemo(() => (query.data?.pages ?? []).flatMap((page) => page.items), [query.data])
  const total = query.data?.pages[0]?.total ?? 0
  const remaining = Math.max(0, total - items.length)
  return (
    <section>
      <SecHead
        title={t('contacts.section.mails')}
        count={query.data ? total : undefined}
        right={
          <SegmentedControl<ContactMailDirection>
            size="sm"
            ariaLabel={t('contacts.section.mails')}
            value={direction}
            onChange={(next) => onDirectionChange(next)}
            options={CONTACT_MAIL_DIRECTIONS.map((value) => ({
              value,
              label: t(`contacts.mail.filter.${value}`)
            }))}
          />
        }
      />
      {query.isPending ? (
        <ActivitySkeleton />
      ) : query.isError && items.length === 0 ? (
        <InlineLoadError
          text={t('contacts.mail.loadFailed')}
          onReload={() => void query.refetch()}
        />
      ) : items.length === 0 ? (
        <EmptyLine>{t('contacts.mail.empty')}</EmptyLine>
      ) : (
        <div className="-mx-4">
          {items.map((mail) => {
            // 方向由后端给；cc 只作次要标记，不参与方向判定。
            const ccOnly =
              mail.direction !== 'from_them' &&
              mail.roles.includes('cc') &&
              !mail.roles.includes('to')
            const direction = t(`contacts.mail.filter.${mail.direction}`)
            return (
              <ListRow
                key={mail.internal_id}
                unread={!mail.is_read}
                title={mail.subject || '—'}
                meta={
                  mail.seen_at != null
                    ? formatMatterAgo(mail.seen_at, now, i18n.language || 'zh-CN')
                    : ''
                }
                description={ccOnly ? `${direction} · ${t('contacts.mail.ccMark')}` : direction}
                onOpen={() => {
                  // 往来邮件大多在收件箱列表当前加载的范围之外，不带 navTarget 会被列表抢回第一封。
                  setActiveEmail(mail.internal_id, { navTarget: true })
                  void navigate({ to: '/' })
                }}
              />
            )
          })}
        </div>
      )}
      {query.isFetchNextPageError ? (
        <InlineLoadError
          text={t('contacts.mail.loadFailed')}
          onReload={() => void query.fetchNextPage()}
        />
      ) : query.hasNextPage ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          pending={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
          className="-ml-2.5 mt-1"
        >
          {t('contacts.mail.more', { n: remaining })}
        </Button>
      ) : null}
    </section>
  )
}

// ── 关联事项 ──────────────────────────────────────────────────────────────────

export function ContactMatterList({ contactId }: { contactId: number }): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const openMatter = useMatterNavigation((state) => state.open)
  const query = useContactMatters(contactId, true)
  const items = query.data?.items ?? []
  return (
    <section>
      <SecHead
        title={t('contacts.section.matters')}
        count={query.data ? items.length : undefined}
      />
      {query.isPending ? (
        <ActivitySkeleton />
      ) : query.isError && query.data === undefined ? (
        <InlineLoadError
          text={t('contacts.matters.loadFailed')}
          onReload={() => void query.refetch()}
        />
      ) : items.length === 0 ? (
        <EmptyLine>{t('contacts.matters.empty')}</EmptyLine>
      ) : (
        <div className="-mx-4">
          {items.map((matter) => {
            const StatusIcon = MATTER_STATUS_ICONS[matter.status as MatterStatus]
            return (
              <ListRow
                key={matter.matter_id}
                title={matter.title}
                meta={
                  <StatusText icon={StatusIcon ? <StatusIcon /> : null}>
                    {enumLabel(t, 'matters.status', matter.status, { onUnknown: 'generic' }).text}
                  </StatusText>
                }
                description={matter.role || undefined}
                onOpen={() => {
                  openMatter(matter.public_id)
                  void navigate({ to: '/matters' })
                }}
              />
            )
          })}
        </div>
      )}
    </section>
  )
}

// ── Teams 往来 ────────────────────────────────────────────────────────────────

export function ContactTeamsList({ contactId }: { contactId: number }): React.ReactElement | null {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const teamsEnabled = useTeamsEnabled()
  const now = useNowTick()
  const query = useContactTeamsActivity(contactId, teamsEnabled)

  if (!teamsEnabled) return null

  const conversations = query.data?.conversations ?? []
  const totalMsgCount = query.data?.totalMessageCount ?? 0

  return (
    <section data-testid="contact-teams-section">
      <SecHead
        title={t('contacts.section.teams')}
        count={query.data ? conversations.length : undefined}
        right={
          totalMsgCount > 0 ? (
            <span className="text-aux tabular-nums text-ink-fg-2">
              {t('contacts.teams.totalMessages', { count: totalMsgCount })}
            </span>
          ) : undefined
        }
      />
      {query.isPending ? (
        <ActivitySkeleton />
      ) : query.isError && query.data === undefined ? (
        <InlineLoadError
          text={t('contacts.teams.loadFailed')}
          onReload={() => void query.refetch()}
        />
      ) : conversations.length === 0 ? (
        <EmptyLine>{t('contacts.teams.empty')}</EmptyLine>
      ) : (
        <div className="-mx-4">
          {conversations.map((conv) => {
            const title =
              cleanTeamsHumanLabel(conv.displayName) ||
              t(`teams.untitled.${conv.chatType}`, {
                defaultValue: t('teams.untitled.default')
              })
            const kind = enumLabel(t, 'teams.chatType', conv.chatType, {
              onUnknown: 'generic'
            }).text
            const count =
              conv.messageCount > 0
                ? t('contacts.teams.convMessages', { count: conv.messageCount })
                : null
            const preview = conv.lastMessagePreview
              ? redactTeamsSensitiveUrls(conv.lastMessagePreview)
              : null
            return (
              <ListRow
                key={conv.conversationId}
                data-testid="contact-teams-conv-row"
                title={title}
                meta={
                  conv.lastMessageAtMs != null
                    ? formatMatterAgo(conv.lastMessageAtMs, now, i18n.language || 'zh-CN')
                    : ''
                }
                description={[kind, count, preview].filter(Boolean).join(' · ')}
                onOpen={() => {
                  useTeamsWorkspace.getState().selectConversation(conv.conversationId, { title })
                  void navigate({ to: '/teams' })
                }}
              />
            )
          })}
        </div>
      )}
    </section>
  )
}
