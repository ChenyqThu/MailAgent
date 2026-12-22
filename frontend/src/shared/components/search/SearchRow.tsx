// 搜索结果的一行。时间线、最佳匹配、意思相近、AI 依据、最近打开都用它。

import { memo } from 'react'
import { Briefcase, ChevronRight, FileText, Mail, MessageSquare } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import type { SearchItem, SearchKind, SearchSegment } from '@shared/api/types/search'
import { cn } from '@shared/lib/cn'

import { fullDay } from './searchText'

const ICON = { mail: Mail, teams: MessageSquare, matter: Briefcase, file: FileText } as const

export function Segments({
  parts,
  strong
}: {
  parts: readonly SearchSegment[]
  /** 预览里用底色标出命中，列表里只变颜色。 */
  strong?: boolean
}): React.ReactElement {
  return (
    <>
      {parts.map(({ t, hit }, i) =>
        hit ? (
          <mark key={i} className={strong ? 'sx-mark' : 'sx-hit bg-transparent'}>
            {t}
          </mark>
        ) : (
          t
        )
      )}
    </>
  )
}

export function Avatar({ name, size = 20 }: { name: string; size?: number }): React.ReactElement {
  return (
    <span
      className="inline-grid shrink-0 place-items-center rounded-full bg-ink-fg/[0.12] font-medium text-ink-fg-1"
      style={{ width: size, height: size, fontSize: size * 0.46 }}
      aria-hidden
    >
      {name.slice(0, 1)}
    </span>
  )
}

export function KindIcon({ kind, name }: { kind: SearchKind; name: string }): React.ReactElement {
  const { t } = useTranslation()
  if (kind === 'person') return <Avatar name={name} />
  const Icon = ICON[kind]
  return <Icon size={15} strokeWidth={1.7} aria-label={t(`search.kind.${kind}`)} />
}

/** 行里标题后面的文字：聊天放群名，其余放命中的片段；命中在附件里时写明是哪个附件。 */
function sideOf(item: SearchItem): SearchSegment[] {
  if (item.kind === 'teams') return item.chat_title ? [{ t: item.chat_title }] : []
  if (item.kind === 'mail' && item.filename) {
    if (item.matched === 'attachment') return [{ t: `${item.filename}：` }, ...item.snippet]
    if (item.matched === 'filename' && item.snippet.length === 0) return [{ t: item.filename }]
  }
  return item.snippet
}

/** 行上的动作。所有行共用同一份，滚动和移动选中时没变的行才不用重画。 */
export interface SearchRowActions {
  select(rowKey: string): void
  open(item: SearchItem): void
  toggleThread(rowKey: string, item: SearchItem): void
  openMail(internalId: number, mailbox: string | null): void
}

export interface SearchRowProps {
  id: string
  rowKey: string
  item: SearchItem
  date?: string
  /** 已在最佳匹配里出现过，时间线里变淡，只为占住日期位置。 */
  repeat?: boolean
  selected: boolean
  expanded: boolean
  /** 从 1 开始，第几行、共几行，给读屏软件用。 */
  position?: number
  total?: number
  actions: SearchRowActions
}

export const SearchRow = memo(function SearchRow({
  id,
  rowKey,
  item,
  date,
  repeat = false,
  selected,
  expanded,
  position,
  total,
  actions
}: SearchRowProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const mail = item.kind === 'mail' ? item : null
  const thread = mail?.thread && mail.thread.length > 1 ? mail.thread : null
  const threadCount = mail?.thread_count ?? thread?.length ?? 0
  const side = sideOf(item)
  return (
    <div>
      <div
        id={id}
        role="option"
        aria-selected={selected}
        aria-setsize={total}
        aria-posinset={position}
        className="sx-row"
        onClick={() => (selected ? actions.open(item) : actions.select(rowKey))}
      >
        <KindIcon kind={item.kind} name={item.who} />
        <span className={cn('truncate', item.who_hit && item.kind !== 'person' && 'text-ink-fg')}>
          {item.kind === 'person' ? t('search.kind.person') : item.who}
        </span>
        <span className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              'truncate',
              repeat ? 'text-aux' : 't',
              side.length > 0 && 'max-w-[66%] shrink-0'
            )}
          >
            <Segments parts={item.title} />
          </span>
          {thread && (
            <button
              type="button"
              tabIndex={-1}
              aria-expanded={expanded}
              aria-label={t('search.expandThread', { n: threadCount })}
              onClick={(e) => {
                e.stopPropagation()
                actions.toggleThread(rowKey, item)
              }}
              className="inline-flex shrink-0 items-center rounded px-1 text-micro tabular-nums hover:bg-ink-fg/[0.1]"
            >
              {threadCount}
              <ChevronRight
                size={11}
                strokeWidth={2.2}
                className={cn('transition-transform duration-fast', expanded && 'rotate-90')}
                aria-hidden
              />
            </button>
          )}
          {side.length > 0 && !repeat && (
            <span className="min-w-0 truncate">
              <Segments parts={side} />
            </span>
          )}
        </span>
        <span className="d">{date}</span>
      </div>
      {thread && (
        <div className="sx-fold" data-open={expanded}>
          <div inert={!expanded}>
            {thread.map((one) => (
              <button
                key={one.internal_id}
                type="button"
                tabIndex={-1}
                onClick={() => actions.openMail(one.internal_id, mail?.ref.mailbox ?? null)}
                className="sx-row !h-8"
              >
                <span />
                <span className="truncate">{one.who}</span>
                <span className="truncate text-ink-fg-1">
                  <Segments parts={one.snippet} />
                </span>
                <span className="d">{fullDay(one.date, i18n.language)}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
})
