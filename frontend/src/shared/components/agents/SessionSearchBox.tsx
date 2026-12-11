// 对话 / 群聊列表顶部的搜索框。有内容时 Esc 清空，空着时 Esc 交还焦点。

import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Search, X } from 'lucide-react'

import { cn } from '@shared/lib/cn'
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
    <div className="relative">
      <Search
        size={13}
        strokeWidth={1.75}
        aria-hidden
        className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-fg-3"
      />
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
        className={cn(
          'h-8 w-full rounded-md pl-8 pr-8 text-body',
          'input-surface border border-ink-border-soft text-ink-fg',
          'placeholder:text-ink-fg-3 focus:outline-none focus:ring-1 focus:ring-c-accent/40'
        )}
      />
      {value !== '' ? (
        <button
          type="button"
          aria-label={t('sessions.clearSearch')}
          onClick={() => {
            onChange('')
            inputRef.current?.focus()
          }}
          className="absolute right-1.5 top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded text-ink-fg-3 transition-colors duration-fast hover:bg-ink-4 hover:text-ink-fg"
        >
          <X size={12} strokeWidth={2} />
        </button>
      ) : (
        <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2">
          <Kbd shortcut={shortcut} />
        </span>
      )}
    </div>
  )
}

/** 搜索没有命中。 */
export function SessionSearchEmpty({
  title,
  onClear
}: {
  title: string
  onClear: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <EmptyState
      title={title}
      action={
        <Button variant="ghost" size="sm" onClick={onClear}>
          {t('sessions.clearSearch')}
        </Button>
      }
    />
  )
}
