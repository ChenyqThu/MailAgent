// /search 空态的「最近关闭」「最近打开」两节（原型 .ssech + .rrow），从 SearchTabPage 拆出。
//
// 数据见 useRecentOpens。点行 = 开/激活对象标签（openTab 去重），路由由
// useTabRouteSync 的 store→route 腿跟上 —— 搜索标签保留在原位（原型 recents pick 语义）。

import { useTranslation } from 'react-i18next'
import { Briefcase, Mail, MessageSquareMore, MessagesSquare } from 'lucide-react'

import { Kbd } from '@shared/components/ui/Kbd'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'
import type { DomainTabKind } from '@shared/state/tab-workspace'

import type { RecentEntry, RecentOpens } from './useRecentOpens'

/** 行的图标与右侧类别字，按种类查表。写成 `satisfies Record<DomainTabKind, …>` 而不是
 *  两臂三元：再加一种对象标签时这里缺键当场红（09-02 加 `chat` 前是三元式的，新种类
 *  会被静默画成事项图标 + 写着「事项」）。chat 复用域名（AI Chat），不另起一套说法。 */
const KIND_ICON = {
  email: Mail,
  matter: Briefcase,
  chat: MessagesSquare,
  teams: MessageSquareMore
} as const satisfies Record<DomainTabKind, typeof Mail>

const KIND_META_KEY = {
  email: 'searchTab.metaEmail',
  matter: 'searchTab.metaMatter',
  chat: 'nav.domain.chats',
  teams: 'nav.domain.teams'
} as const satisfies Record<DomainTabKind, string>

export interface SearchRecentOpensProps {
  readonly recents: RecentOpens
  /** 键盘高亮在第几行（最近关闭在前，最近打开接在后面）；不在这一列时为 -1。 */
  readonly highlight: number
  onOpen(entry: RecentEntry): void
}

export function SearchRecentOpens({
  recents,
  highlight,
  onOpen
}: SearchRecentOpensProps): React.ReactElement {
  const { t } = useTranslation()
  const headClass = useCjkMonoSwap('text-micro font-mono uppercase tracking-[0.08em]')
  const kindClass = useCjkMonoSwap('font-mono text-meta', 'text-meta')
  const { closed, open, shortcutReopensFirst } = recents

  const section = (
    title: string,
    entries: readonly RecentEntry[],
    base: number,
    reopenHint: boolean
  ): React.ReactElement | null =>
    entries.length === 0 ? null : (
      <section aria-label={title}>
        <div className={cn(headClass, 'text-ink-fg-3 mx-1 mt-[30px] mb-1.5')}>{title}</div>
        <div className="space-y-px">
          {entries.map((entry, i) => {
            const Icon = KIND_ICON[entry.kind]
            return (
              <button
                key={`${entry.kind}:${entry.targetId}`}
                type="button"
                className={cn(
                  'flex h-[42px] w-full items-center gap-3 rounded-[9px] px-3 text-left hover:bg-ink-fg/[0.05]',
                  base + i === highlight && 'bg-ink-fg/[0.08]'
                )}
                onClick={() => onOpen(entry)}
              >
                <span className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-lg bg-ink-fg/[0.06] text-ink-fg-2">
                  <Icon size={14} strokeWidth={1.8} aria-hidden />
                </span>
                <span className="min-w-0 flex-1 truncate text-body text-ink-fg">{entry.title}</span>
                {reopenHint && i === 0 && (
                  <Kbd
                    shortcut="tabReopen"
                    className="shrink-0 font-mono text-micro leading-none text-ink-fg-2"
                  />
                )}
                <span className={cn('shrink-0 text-ink-fg-3', kindClass)}>
                  {t(KIND_META_KEY[entry.kind])}
                </span>
              </button>
            )
          })}
        </div>
      </section>
    )

  return (
    <>
      {section(t('searchTab.recentlyClosed'), closed, 0, shortcutReopensFirst)}
      {section(t('searchTab.recents'), open, closed.length, false)}
    </>
  )
}
