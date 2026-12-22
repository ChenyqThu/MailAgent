// Compose editor suggestion dropdowns — slash 块菜单 + @mention 联系人菜单。
//
// TipTap v3 Suggestion 的 render() 桥（ReactRenderer 工厂 createSuggestionRender）
// 在 editor-extensions.ts（本文件保持 components-only，react-refresh 约束）。
// 浮层材质 .glass-pop（与 ui/popover.tsx 同族）。
//
// 键盘导航：组件经 React 19 ref-as-prop 暴露 SuggestMenuHandle.onKeyDown
// （↑/↓ 循环、Enter 选中）；Escape 在 render 工厂层直接销毁浮层。

import { Fragment, useImperativeHandle, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { SuggestionKeyDownProps } from '@tiptap/suggestion'

import { cn } from '@shared/lib/cn'
import type { ContactSuggestion } from '@shared/api/types'

import type { SlashItem } from './editor-extensions'
import { isFailedMentionLookup } from './mentionLookup'
import { RecipientAvatar } from './recipient-avatar'

/** 键盘导航句柄 — render 工厂的 onKeyDown 转发进来。 */
export interface SuggestMenuHandle {
  onKeyDown: (props: SuggestionKeyDownProps) => boolean
}

/** Mention 节点属性（选中联系人 → TipTap mention attrs）。 */
export interface MentionSelectAttrs {
  id: string
  label: string
}

// 阴影由 .glass-pop 自带的 --pop-shadow 提供（index.css 浮层材质），不叠 ad-hoc shadow
// （与 RecipientField 下拉同一配方，避免与材质体系漂移）。
const MENU_SURFACE = cn('glass-pop py-1 overflow-y-auto scrollbar-thin')

const ITEM_ROW = cn(
  'mx-1 flex w-[calc(100%-8px)] items-center gap-2.5 rounded-[var(--r-ctl)] px-2 py-1.5 text-left',
  'transition-colors duration-fast'
)

/** ↑/↓/Enter 键盘导航共享逻辑 — 高亮索引 render 时 clamp（同 RecipientField 模式）。 */
function useSuggestKeyboard<T>(
  items: readonly T[],
  onSelect: (item: T) => void,
  ref: React.Ref<SuggestMenuHandle> | undefined
): [number, (i: number) => void] {
  const [rawIndex, setRawIndex] = useState(0)
  const index = Math.min(rawIndex, Math.max(0, items.length - 1))
  useImperativeHandle(
    ref,
    () => ({
      onKeyDown: ({ event }: SuggestionKeyDownProps): boolean => {
        if (items.length === 0) return false
        if (event.key === 'ArrowDown') {
          setRawIndex((index + 1) % items.length)
          return true
        }
        if (event.key === 'ArrowUp') {
          setRawIndex((index - 1 + items.length) % items.length)
          return true
        }
        if (event.key === 'Enter') {
          const it = items[index]
          if (it !== undefined) onSelect(it)
          return true
        }
        return false
      }
    }),
    [items, index, onSelect]
  )
  return [index, setRawIndex]
}

/** slash 块菜单 — 图标 + 标题 + 副标题，头部「基础块」分组标签。 */
export function SlashMenu({
  items,
  command,
  ref
}: {
  items: SlashItem[]
  command: (item: SlashItem) => void
  query?: string
  ref?: React.Ref<SuggestMenuHandle>
}): React.ReactElement | null {
  const { t } = useTranslation()
  const [index, setIndex] = useSuggestKeyboard(items, command, ref)
  if (items.length === 0) return null
  return (
    <div className={cn(MENU_SURFACE, 'w-60 max-h-72')}>
      {items.map((it, i) => {
        const ItemIcon = it.icon
        const groupStart = i === 0 || items[i - 1]?.group !== it.group
        return (
          <Fragment key={it.id}>
            {groupStart && (
              <div className="px-3 pb-0.5 pt-1.5 text-aux font-medium text-ink-fg-2">
                {t(
                  it.group === 'basic'
                    ? 'compose.editor.slashGroupBasic'
                    : 'compose.editor.slashGroupActions'
                )}
              </div>
            )}
            <button
              type="button"
              // onMouseDown preventDefault: 保住编辑器选区/焦点，点击不触发 blur。
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => command(it)}
              onMouseEnter={() => setIndex(i)}
              className={cn(ITEM_ROW, i === index ? 'bg-ink-fg/[0.06]' : 'hover:bg-ink-fg/[0.06]')}
            >
              <span className="grid size-5 shrink-0 place-items-center text-ink-fg-2">
                <ItemIcon size={16} strokeWidth={1.75} />
              </span>
              <span className="flex flex-col min-w-0">
                <span className="truncate text-aux text-ink-fg">
                  {t(`compose.editor.${it.labelKey}`)}
                </span>
                <span className="truncate text-aux text-ink-fg-2">
                  {t(`compose.editor.${it.subtitleKey}`)}
                </span>
              </span>
            </button>
          </Fragment>
        )
      })}
    </div>
  )
}

/** @mention 联系人菜单 — 头像 + 姓名 + 邮箱。选中 = 插 mention 节点 + onPick 回调。 */
export function MentionMenu({
  items,
  command,
  onPick,
  query = '',
  ref
}: {
  items: ContactSuggestion[]
  command: (attrs: MentionSelectAttrs) => void
  query?: string
  /** T5 接线点：mention 选中联系人时回调（用于自动加进收件人）。 */
  onPick?: (contact: ContactSuggestion) => void
  ref?: React.Ref<SuggestMenuHandle>
}): React.ReactElement | null {
  const select = (c: ContactSuggestion): void => {
    onPick?.(c)
    command({ id: c.email, label: c.name?.trim() ? c.name : c.email })
  }
  const { t } = useTranslation()
  const [index, setIndex] = useSuggestKeyboard(items, select, ref)
  if (items.length === 0) {
    // 只敲了 @ 还没输字时不出菜单；输了字却没结果要说清是没这个人还是查不到。
    const failed = isFailedMentionLookup(items)
    if (!failed && query.trim() === '') return null
    return (
      <div className={cn(MENU_SURFACE, 'w-64')} role="status">
        <p className="px-3 py-1.5 text-aux text-ink-fg-2">
          {failed ? t('compose.editor.mentionFailed') : t('compose.recipient.noMatch')}
        </p>
      </div>
    )
  }
  return (
    <div className={cn(MENU_SURFACE, 'w-64 max-h-60')}>
      {items.map((c, i) => (
        <button
          key={c.email}
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => select(c)}
          onMouseEnter={() => setIndex(i)}
          className={cn(ITEM_ROW, i === index ? 'bg-ink-fg/[0.06]' : 'hover:bg-ink-fg/[0.06]')}
        >
          <RecipientAvatar name={c.name?.trim() ?? ''} email={c.email} size={28} />
          <span className="flex flex-col min-w-0">
            <span className="truncate text-aux font-medium text-ink-fg">
              {c.name?.trim() || c.email}
            </span>
            <span className="truncate text-aux text-ink-fg-2">{c.email}</span>
          </span>
        </button>
      ))}
    </div>
  )
}
