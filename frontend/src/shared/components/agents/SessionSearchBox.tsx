// 对话 / 群聊列表顶部的搜索框。有内容时 Esc 清空，空着时 Esc 交还焦点。

import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'

import { SearchIcon, X } from '@shared/components/icons'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { Button } from '@shared/components/ui/button'
import { Kbd } from '@shared/components/ui/Kbd'
import type { ShortcutId } from '@shared/keymap'

export function SessionSearchBox({
  value,
  onChange,
  placeholder,
  shortcut,
  inputRef
}: {
  value: string
  onChange: (next: string) => void
  placeholder: string
  shortcut: ShortcutId
  inputRef: RefObject<HTMLInputElement | null>
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <label className="flex h-[30px] items-center gap-2 rounded-[var(--r-ctl)] bg-[var(--surface-card)] pl-2.5 pr-1.5 focus-within:ring-2 focus-within:ring-coral/70">
      <SearchIcon size={14} active={false} className="shrink-0 text-ink-fg-2" />
      <input
        ref={inputRef}
        type="text"
        role="searchbox"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
          e.preventDefault()
          e.stopPropagation()
          if (value !== '') onChange('')
          else e.currentTarget.blur()
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        className="min-w-0 flex-1 bg-transparent text-body text-ink-fg outline-none placeholder:text-ink-fg-2"
      />
      {value !== '' ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t('sessions.clearSearch')}
          onClick={() => {
            onChange('')
            inputRef.current?.focus()
          }}
          className="size-5 shrink-0 text-ink-fg-2 [&_svg]:size-3.5"
        >
          <X aria-hidden />
        </Button>
      ) : (
        <Kbd
          shortcut={shortcut}
          className="shrink-0 border-0 bg-transparent p-0 pr-1 text-meta leading-none text-ink-fg-3 shadow-none"
        />
      )}
    </label>
  )
}

/** 搜索没有命中。 */
export function SessionSearchEmpty({
  title,
  clearLabel,
  onClear
}: {
  title: string
  /** 默认「清除搜索」。 */
  clearLabel?: string
  onClear: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <EmptyState
      title={title}
      action={
        <Button variant="ghost" size="sm" onClick={onClear}>
          {clearLabel ?? t('sessions.clearSearch')}
        </Button>
      }
    />
  )
}
