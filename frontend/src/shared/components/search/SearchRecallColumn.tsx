// /search 左列（宽读 `--app-second-w`，09-01 侧栏批起跟随邮件域的折叠 / 宽度记忆 ——
// Sidebar 在 /search 上同样回落 mail 域）—— palette 空查询态的召回面（最近搜索 +
// 已保存搜索），从 SearchTabPage 拆出（组件 300 行上限，spec css-design/quality）。
//
// 🔴 这一列不是装饰：/search 不属于任何 NavDomain（Sidebar 无 DomainPanel），没有它
// 左列边界会塌回导轨的 56（SearchTabPage 头注释）。数据 = useSearchHistory（与 ⌘K
// palette 同一份 localStorage 账本）；点行回放交给父级 onRunQuery（写 search-tab store）。

import { useTranslation } from 'react-i18next'
import { Bookmark, Clock, Trash2, X } from 'lucide-react'

import { Kbd } from '@shared/components/ui/Kbd'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useSearchHistory } from '@shared/state/search-history'

export interface SearchRecallColumnProps {
  onRunQuery(query: string): void
  /** 键盘高亮在这一列的第几行（最近搜索在前，已保存的接在后面）；不在这一列时为 -1。 */
  highlight: number
  /** 删掉或清空之后把焦点交还给搜索框。 */
  onRemoved(): void
  /** 09-01 侧栏批：/search 不属于任何域，左列跟随邮件域的折叠记忆（Sidebar 同一回落）。 */
  hidden?: boolean
}

function RecallRow({
  icon,
  removeIcon,
  label,
  removeLabel,
  selected,
  onRun,
  onRemove
}: {
  icon: React.ReactNode
  removeIcon: React.ReactNode
  label: string
  removeLabel: string
  selected: boolean
  onRun(): void
  onRemove(): void
}): React.ReactElement {
  return (
    <div
      className={cn(
        'group relative flex h-8 items-center gap-2 rounded-lg px-2 text-ink-fg-1 hover:bg-ink-fg/[0.05]',
        selected && 'bg-ink-fg/[0.08]'
      )}
    >
      <button
        type="button"
        onClick={onRun}
        // 点击范围铺满整行；移除按钮在它上面。
        className="flex min-w-0 flex-1 items-center gap-2 text-left after:absolute after:inset-0"
      >
        {icon}
        <span className="min-w-0 flex-1 truncate text-aux">{label}</span>
      </button>
      {selected && (
        <Kbd keys="⌘⌫" className="shrink-0 font-mono text-micro leading-none text-ink-fg-2" />
      )}
      <HoverTip asChild text={removeLabel}>
        <button
          type="button"
          onClick={onRemove}
          aria-label={removeLabel}
          className={cn(
            'relative z-10 shrink-0 rounded p-0.5 text-ink-fg-3 transition hover:bg-ink-fg/[0.08] hover:text-ink-fg',
            !selected && 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
          )}
        >
          {removeIcon}
        </button>
      </HoverTip>
    </div>
  )
}

export function SearchRecallColumn({
  onRunQuery,
  highlight,
  onRemoved,
  hidden = false
}: SearchRecallColumnProps): React.ReactElement {
  const { t } = useTranslation()
  const headClass = useCjkMonoSwap('text-micro font-mono uppercase tracking-[0.08em]')
  const history = useSearchHistory((s) => s.history)
  const savedSearches = useSearchHistory((s) => s.saved)
  const removeHistory = useSearchHistory((s) => s.removeHistory)
  const clearHistory = useSearchHistory((s) => s.clearHistory)
  const removeSaved = useSearchHistory((s) => s.removeSaved)

  return (
    <aside
      data-nav-second
      className={cn(
        // 宽读 `--app-second-w`（邮件域记忆，折叠 0）；过渡在 :root 变量上。
        'w-[var(--app-second-w,336px)] shrink-0 min-h-0 border-r border-ink-border overflow-x-hidden overflow-y-auto scrollbar-thin px-3 py-2',
        hidden && 'invisible border-r-0'
      )}
    >
      <div className={cn(headClass, 'text-ink-fg-3 px-1 pt-3 pb-1.5 flex items-center')}>
        <span>{t('searchTab.recentSearches')}</span>
        {history.length > 0 && (
          <button
            type="button"
            onClick={() => {
              clearHistory()
              onRemoved()
            }}
            className="ml-auto text-micro text-ink-fg-3 hover:text-ink-fg transition normal-case tracking-normal"
          >
            {t('palette.history.clear')}
          </button>
        )}
      </div>
      {history.length === 0 ? (
        <p className="px-1 py-1 text-aux text-ink-fg-2">{t('searchTab.recentSearchesEmpty')}</p>
      ) : (
        <div className="space-y-px">
          {history.map((h, i) => (
            <RecallRow
              key={`hist-${h}`}
              icon={<Clock size={13} strokeWidth={1.75} className="shrink-0 text-ink-fg-3" />}
              removeIcon={<X size={12} strokeWidth={2} />}
              label={h}
              removeLabel={t('palette.history.remove')}
              selected={i === highlight}
              onRun={() => onRunQuery(h)}
              onRemove={() => {
                removeHistory(h)
                onRemoved()
              }}
            />
          ))}
        </div>
      )}
      <div className={cn(headClass, 'text-ink-fg-3 px-1 pt-5 pb-1.5')}>
        {t('searchTab.savedSearches')}
      </div>
      {savedSearches.length === 0 ? (
        <p className="px-1 py-1 text-aux text-ink-fg-2">{t('searchTab.savedSearchesEmpty')}</p>
      ) : (
        <div className="space-y-px">
          {savedSearches.map((sv, i) => (
            <RecallRow
              key={`saved-${sv.id}`}
              icon={<Bookmark size={13} strokeWidth={1.75} className="shrink-0 text-ink-fg-3" />}
              removeIcon={<Trash2 size={12} strokeWidth={2} />}
              label={sv.name}
              removeLabel={t('palette.saved.remove')}
              selected={history.length + i === highlight}
              onRun={() => onRunQuery(sv.query)}
              onRemove={() => {
                removeSaved(sv.id)
                onRemoved()
              }}
            />
          ))}
        </div>
      )}
    </aside>
  )
}
