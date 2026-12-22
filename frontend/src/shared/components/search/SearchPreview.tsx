// 右栏预览。标题、来源、日期来自结果本身，立刻显示；正文另取，切换选中项时稍等一下再请求，
// 按住方向键不会发出一串请求。

import { memo, useEffect, useState } from 'react'
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { Check, Paperclip } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import type {
  SearchFileItem,
  SearchItem,
  SearchMailItem,
  SearchMatterItem,
  SearchPersonItem,
  SearchTeamsItem
} from '@shared/api/types/search'
import { getTeamsApi } from '@shared/api/teams'
import { useContactDetail, useContactMails } from '@shared/components/contacts/hooks'
import { fetchText, libQk, useLibraryApi } from '@shared/components/library/hooks'
import { useMattersApi } from '@shared/components/matters/hooks'
import { matterDetailQueryOptions } from '@shared/components/matters/matterDetailQuery'
import { useMailApi } from '@shared/hooks/useMailApi'
import { cn } from '@shared/lib/cn'
import { qk } from '@shared/lib/queryKeys'

import { Avatar, Segments } from './SearchRow'
import { fullDay, markTerms, plainText, textBlocks } from './searchText'
import type { OpenSearchItem } from './useOpenSearchItem'

const FETCH_DELAY_MS = 120
const CONTEXT_MESSAGES = 7
const RECENT_MAILS = 5
const STALE_MS = 60_000

function Marked({ text, terms }: { text: string; terms: readonly string[] }): React.ReactElement {
  return <Segments parts={markTerms(text, terms)} strong />
}

/** 正文没读出来时的一行说明；还在读时先显示命中的片段。 */
function Loaded<T>({
  query,
  pending,
  children
}: {
  query: Pick<UseQueryResult<T>, 'data' | 'isError' | 'refetch'>
  pending?: React.ReactNode
  children(data: T): React.ReactNode
}): React.ReactElement {
  const { t } = useTranslation()
  if (query.data !== undefined) return <>{children(query.data)}</>
  if (!query.isError) return <>{pending}</>
  return (
    <p className="mt-4 text-body text-ink-fg-2">
      {t('search.preview.failed')}
      <button
        type="button"
        onClick={() => void query.refetch()}
        className="ml-3 text-ink-fg hover:underline"
      >
        {t('common.reload')}
      </button>
    </p>
  )
}

function Text({
  markdown,
  terms
}: {
  markdown: string
  terms: readonly string[]
}): React.ReactElement {
  return (
    <div className="mt-4 space-y-2">
      {textBlocks(markdown).map((block, i) =>
        block.kind === 'text' ? (
          <p key={i} className="break-words text-body leading-[23px] text-ink-fg-1">
            <Marked text={block.text} terms={terms} />
          </p>
        ) : (
          <table key={i} className="w-full border-collapse sx-note tabular-nums">
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r} className={r === 0 ? 'text-ink-fg-2' : 'text-ink-fg-1'}>
                  {row.map((cell, c) => (
                    <td
                      key={c}
                      className={cn(
                        'border-b border-ink-border-soft py-1.5 pr-3',
                        c > 0 && 'text-right'
                      )}
                    >
                      <Marked text={cell} terms={terms} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )
      )}
    </div>
  )
}

interface BodyProps<T extends SearchItem> {
  item: T
  terms: readonly string[]
  ready: boolean
}

function SnippetText({ item }: { item: SearchItem }): React.ReactElement | null {
  if (item.snippet.length === 0) return null
  return (
    <p className="mt-4 text-body leading-[23px] text-ink-fg-1">
      <Segments parts={item.snippet} strong />
    </p>
  )
}

function MailBody({ item, terms, ready }: BodyProps<SearchMailItem>): React.ReactElement {
  const api = useMailApi()
  const id = item.ref.internal_id
  const body = useQuery({
    queryKey: qk.email.body(id, 'markdown'),
    queryFn: () => api.email.body(id, { format: 'markdown' }),
    staleTime: STALE_MS,
    enabled: ready
  })
  const attachments = useQuery({
    queryKey: qk.attachment.list(id),
    queryFn: () => api.attachment.list(id),
    staleTime: STALE_MS,
    enabled: ready,
    meta: { optional: '附件名只是补充，没读到就不列' }
  })
  const inAttachment =
    (item.matched === 'attachment' || item.matched === 'filename') && Boolean(item.filename)
  return (
    <>
      {/* 命中在附件里时，正文找不到搜索词，先说清命中的是哪个附件。 */}
      {inAttachment && (
        <>
          <AttachmentName name={item.filename ?? ''} terms={terms} />
          {item.matched === 'attachment' && (
            <p className="mt-2 sx-note text-ink-fg-2">
              <Segments parts={item.snippet} strong />
            </p>
          )}
        </>
      )}
      <Loaded query={body} pending={inAttachment ? null : <SnippetText item={item} />}>
        {(data) => <Text markdown={data?.content ?? ''} terms={terms} />}
      </Loaded>
      {!inAttachment &&
        attachments.data
          ?.filter((one) => !one.is_inline)
          .map((one) => <AttachmentName key={one.id} name={one.filename} terms={terms} />)}
    </>
  )
}

function AttachmentName({
  name,
  terms
}: {
  name: string
  terms: readonly string[]
}): React.ReactElement {
  return (
    <p className="mt-3 flex items-center gap-1.5 sx-note text-ink-fg-1">
      <Paperclip size={13} strokeWidth={1.8} className="shrink-0 text-ink-fg-2" aria-hidden />
      <span className="truncate">
        <Marked text={name} terms={terms} />
      </span>
    </p>
  )
}

function TeamsBody({ item, terms, ready }: BodyProps<SearchTeamsItem>): React.ReactElement {
  const { t } = useTranslation()
  const { conversation_id: conversationId, message_id: messageId } = item.ref
  const messages = useQuery({
    queryKey: [...qk.teams.messages(conversationId, messageId), 'preview'],
    queryFn: () =>
      getTeamsApi().listMessages(conversationId, {
        around: messageId,
        limit: CONTEXT_MESSAGES,
        localOnly: true
      }),
    staleTime: STALE_MS,
    enabled: ready
  })
  return (
    <Loaded
      query={messages}
      pending={
        <p className="mt-4 text-body text-ink-fg-1">
          <Segments parts={item.title} strong />
        </p>
      }
    >
      {(data) => (
        <div className="mt-4 space-y-3">
          {[...data.items]
            .filter((message) => message.contentText.trim() !== '')
            .sort((a, b) => a.sentAtMs - b.sentAtMs)
            .map((message) => {
              const name = message.senderName ?? t('search.unknownSender')
              return (
                <div key={message.messageId} className="flex gap-2.5">
                  <Avatar name={name} size={24} />
                  <div className="min-w-0">
                    <div className="sx-note text-ink-fg-2">{name}</div>
                    <div className="break-words text-body text-ink-fg-1">
                      <Marked text={message.contentText} terms={terms} />
                    </div>
                  </div>
                </div>
              )
            })}
        </div>
      )}
    </Loaded>
  )
}

function MatterBody({ item, terms, ready }: BodyProps<SearchMatterItem>): React.ReactElement {
  const api = useMattersApi()
  const detail = useQuery({
    ...matterDetailQueryOptions(api, item.ref.public_id),
    enabled: ready
  })
  return (
    <Loaded query={detail} pending={<SnippetText item={item} />}>
      {({ matter, items = [] }) => (
        <>
          <Text markdown={matter.current_summary || matter.background} terms={terms} />
          <ul className="mt-4 space-y-2">
            {items
              .filter((one) => one.status !== null && one.status !== 'canceled')
              .map((one) => {
                const done = one.status === 'done'
                return (
                  <li
                    key={one.id}
                    className={cn(
                      'flex items-center gap-2.5 text-body',
                      done ? 'text-ink-fg-2' : 'text-ink-fg-1'
                    )}
                  >
                    <span
                      className={cn(
                        'grid h-4 w-4 shrink-0 place-items-center rounded-full border',
                        done ? 'border-transparent bg-ink-fg/[0.14]' : 'border-ink-fg-3'
                      )}
                    >
                      {done && <Check size={10} strokeWidth={2.6} aria-hidden />}
                    </span>
                    <span className="min-w-0">
                      <Marked text={one.title} terms={terms} />
                    </span>
                  </li>
                )
              })}
          </ul>
        </>
      )}
    </Loaded>
  )
}

function FileBody({ item, terms, ready }: BodyProps<SearchFileItem>): React.ReactElement {
  const api = useLibraryApi()
  const ref = { id: item.ref.file_id }
  const text = useQuery({
    queryKey: libQk.text(ref),
    queryFn: () => fetchText(api, ref),
    staleTime: STALE_MS,
    enabled: ready
  })
  return (
    <Loaded query={text} pending={<SnippetText item={item} />}>
      {(data) =>
        data.markdown ? (
          <Text markdown={data.markdown} terms={terms} />
        ) : (
          <SnippetText item={item} />
        )
      }
    </Loaded>
  )
}

function PersonBody({
  item,
  onOpenMail
}: {
  item: SearchPersonItem
  onOpenMail: OpenSearchItem['openMail']
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const mails = useContactMails(item.ref.contact_id, 'all')
  return (
    <Loaded query={mails}>
      {({ pages }) => {
        const recent = pages.flatMap((page) => page.items).slice(0, RECENT_MAILS)
        return recent.length === 0 ? null : (
          <div className="mt-5">
            <h3 className="mb-1 sx-note text-ink-fg-2">{t('search.preview.recentMails')}</h3>
            {recent.map((mail) => (
              <button
                key={mail.internal_id}
                type="button"
                onClick={() => onOpenMail(mail.internal_id, mail.mailbox)}
                className="-mx-2 flex w-[calc(100%+16px)] items-baseline justify-between gap-3 rounded-md px-2 py-1.5 text-left text-body text-ink-fg-1 hover:bg-ink-fg/[0.05]"
              >
                <span className="truncate">{mail.subject}</span>
                <span className="shrink-0 text-meta tabular-nums text-ink-fg-2">
                  {mail.date_received && fullDay(mail.date_received, i18n.language)}
                </span>
              </button>
            ))}
          </div>
        )
      }}
    </Loaded>
  )
}

function PersonMeta({ item, ready }: { item: SearchPersonItem; ready: boolean }): string {
  const detail = useContactDetail(item.ref.contact_id, ready).data
  return [detail?.role_title, detail?.organization ?? item.org, item.email]
    .filter(Boolean)
    .join(' · ')
}

export const SearchPreview = memo(function SearchPreview({
  item,
  terms,
  actions
}: {
  item: SearchItem
  terms: readonly string[]
  actions: OpenSearchItem
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setReady(true), FETCH_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [])
  const second = actions.second(item)
  const chat = item.kind === 'teams'
  return (
    <article className="flex min-h-0 flex-1 flex-col" aria-label={t('search.preview.label')}>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-4 pt-5 scrollbar-thin">
        {item.kind === 'person' && (
          <div className="mb-3">
            <Avatar name={plainText(item.title)} size={44} />
          </div>
        )}
        <h2 className="text-balance text-[17px] font-semibold leading-6 text-ink-fg">
          {chat ? item.chat_title || item.who : <Segments parts={item.title} strong />}
        </h2>
        <p className="mt-1 sx-note text-ink-fg-2">
          {item.kind === 'person' ? (
            <PersonMeta item={item} ready={ready} />
          ) : item.kind === 'file' ? (
            (item.folder ?? item.who)
          ) : (
            item.who
          )}
          {item.date && (
            <span className="ml-3 tabular-nums">{fullDay(item.date, i18n.language)}</span>
          )}
        </p>
        {item.kind === 'mail' && <MailBody item={item} terms={terms} ready={ready} />}
        {item.kind === 'teams' && <TeamsBody item={item} terms={terms} ready={ready} />}
        {item.kind === 'matter' && <MatterBody item={item} terms={terms} ready={ready} />}
        {item.kind === 'file' && <FileBody item={item} terms={terms} ready={ready} />}
        {item.kind === 'person' && ready && (
          <PersonBody item={item} onOpenMail={actions.openMail} />
        )}
      </div>
      <div className="flex shrink-0 gap-2 px-6 pb-4">
        <button type="button" className="sx-btn" onClick={() => actions.open(item)}>
          {t('search.preview.open')}
        </button>
        {second && (
          <button
            type="button"
            className="sx-btn !bg-transparent !text-ink-fg-1 hover:!bg-ink-fg/[0.07]"
            onClick={second.run}
          >
            {second.label}
          </button>
        )}
      </div>
    </article>
  )
})
