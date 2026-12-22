// Sprint 3 §2.3 — collapsible thread sibling panel.
//
// Lives inside the EmailDetail scroll container, above the body, below the
// AI fields block. Why this placement: the email's own thread context is a
// reading aid for the *current* mail; putting it in the side panel column
// (Sprint 4 will host the AI Chat there) would force the user to look away
// from the prose they're trying to read. Sticking with the 820px-wide
// reading column keeps the eye on track.
//
// Empty-state contract:
//   thread_id === null  → render nothing (no empty box; sibling-less mail
//                         shouldn't carry extra visual chrome)
//   thread_id set, 1 hit → render with just the current message, "1 封" count
//                         (gives the user a fact: this email is the whole thread)
//   thread_id set, N hits → standard list
//
// Click semantics: clicking a non-current sibling switches the active email
// (useActiveEmail.setActive). The current email is rendered with the same
// visual weight but is `aria-current="true"` and ignores clicks.

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { qk } from '@shared/lib/queryKeys'
import { useTranslation } from 'react-i18next'

import { cn } from '@shared/lib/cn'
import { CollapseChevron } from '@shared/components/ui/collapsible'
import { StatusText } from '@shared/components/ui/StatusText'
import { Surface } from '@shared/components/ui/Surface'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useActiveEmail } from '@shared/state/active-email'
import { formatRelativeTime } from '@shared/format'
import { parseSender } from '@shared/lib/mail_parse'
import type { EmailMeta } from '@shared/api/types'

interface Props {
  threadId: string | null
  /** Currently active email — highlighted as `aria-current`. */
  currentInternalId: number
}

function SiblingRow({
  email,
  isCurrent,
  onSelect
}: {
  email: EmailMeta
  isCurrent: boolean
  onSelect(): void
}): React.ReactElement {
  const { t } = useTranslation()
  const parsed = parseSender(email.sender)
  const senderName = email.sender_name || parsed.name || email.sender
  const time = email.date_received ? formatRelativeTime(email.date_received) : ''
  return (
    <button
      type="button"
      onClick={isCurrent ? undefined : onSelect}
      aria-current={isCurrent ? 'true' : undefined}
      disabled={isCurrent}
      className={cn(
        'flex w-full items-baseline gap-2 px-3 py-1.5 text-left text-aux',
        'border-t transition-colors duration-fast [border-color:var(--hairline)]',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70',
        isCurrent ? 'cursor-default' : 'cursor-pointer hover:bg-ink-fg/[0.04]'
      )}
    >
      <span
        className={cn(
          'flex-1 truncate',
          isCurrent ? 'text-ink-fg font-medium' : 'text-ink-fg-1',
          !email.is_read && !isCurrent && 'font-semibold text-ink-fg'
        )}
      >
        {senderName}
      </span>
      {isCurrent && <span className="shrink-0 text-ink-fg-2">{t('thread.current')}</span>}
      <span className="shrink-0 tabular-nums text-ink-fg-2">{time}</span>
    </button>
  )
}

export function ThreadSidebar({ threadId, currentInternalId }: Props): React.ReactElement | null {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const [expanded, setExpanded] = useState(true)

  const q = useQuery({
    queryKey: qk.email.thread(threadId),
    queryFn: () => mailApi.email.listByThread(threadId),
    enabled: typeof threadId === 'string' && threadId.length > 0,
    staleTime: 30_000
  })

  // No thread_id at all → render nothing (intentional empty-state choice).
  if (typeof threadId !== 'string' || threadId.length === 0) return null
  if (q.isLoading) {
    return (
      <section aria-label="thread-sidebar">
        <Surface className="px-3 py-2 text-aux text-ink-fg-2">{t('thread.title')}…</Surface>
      </section>
    )
  }
  if (q.isError) {
    return (
      <section aria-label="thread-sidebar">
        <Surface className="px-3 py-2">
          <StatusText tone="fail">{t('thread.loadFailed')}</StatusText>
        </Surface>
      </section>
    )
  }
  const siblings = q.data ?? []
  if (siblings.length === 0) return null
  const setActive = useActiveEmail.getState().setActive

  return (
    <section aria-label="thread-sidebar">
      <Surface padding="none">
        <header
          role="button"
          tabIndex={0}
          onClick={() => setExpanded((p) => !p)}
          onKeyDown={(evt) => {
            if (evt.key === 'Enter' || evt.key === ' ') {
              evt.preventDefault()
              setExpanded((p) => !p)
            }
          }}
          className="flex cursor-pointer items-center gap-1.5 px-3 py-2 text-aux transition-colors duration-fast hover:bg-ink-fg/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70"
        >
          <CollapseChevron expanded={expanded} />
          <span className="font-medium text-ink-fg">{t('thread.title')}</span>
          <span className="tabular-nums text-ink-fg-2">
            {t('thread.count', { n: siblings.length })}
          </span>
        </header>
        {expanded && (
          <div>
            {siblings.map((s) => (
              <SiblingRow
                key={s.internal_id}
                email={s}
                isCurrent={s.internal_id === currentInternalId}
                onSelect={() => setActive(s.internal_id)}
              />
            ))}
          </div>
        )}
      </Surface>
    </section>
  )
}
