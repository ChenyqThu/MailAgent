import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Smile } from 'lucide-react'

import { HoverTip } from '@shared/components/ui/HoverTip'
import { Popover, PopoverContent, PopoverTrigger } from '@shared/components/ui/popover'
import { cn } from '@shared/lib/cn'

export interface TeamsEmojiPickerProps {
  disabled?: boolean
  onSelectEmoji: (emoji: string) => void
}

interface EmojiCategory {
  id: 'frequent' | 'smileys' | 'gestures' | 'work'
  labelKey: string
  emojis: readonly string[]
}

const EMOJI_CATEGORIES: readonly EmojiCategory[] = [
  {
    id: 'frequent',
    labelKey: 'teams.composer.emojiCatFrequent',
    emojis: [
      '👍', '❤️', '😂', '🎉', '🙏', '🔥', '👀', '✅',
      '👏', '👌', '🤝', '💪', '🚀', '✨', '💡', '⚡',
      '😮', '😢', '😅', '😊', '🤔', '🫡', '🙌', '📌'
    ]
  },
  {
    id: 'smileys',
    labelKey: 'teams.composer.emojiCatSmileys',
    emojis: [
      '😀', '😄', '😁', '😆', '😅', '😂', '🤣', '😊',
      '🙂', '😉', '😍', '🥰', '😎', '🤩', '🥳', '🤔',
      '🤨', '😐', '🙄', '😬', '😮', '😯', '😲', '😳',
      '🥺', '😢', '😭', '😤', '😠', '🫠', '🫡', '😴'
    ]
  },
  {
    id: 'gestures',
    labelKey: 'teams.composer.emojiCatGestures',
    emojis: [
      '👍', '👎', '👌', '✌️', '🤞', '🤟', '🤘', '🤙',
      '👋', '🤚', '🖐️', '✋', '👏', '🙌', '🫶', '🙏',
      '🤝', '💪', '☝️', '👆', '👇', '👈', '👉', '✍️'
    ]
  },
  {
    id: 'work',
    labelKey: 'teams.composer.emojiCatWork',
    emojis: [
      '✅', '☑️', '❌', '⚠️', '🚫', '❓', '❗', '💬',
      '📎', '📁', '📄', '📊', '📈', '📉', '🗓️', '⏰',
      '🔔', '📌', '📍', '🔒', '🔑', '🔗', '🛠️', '🐛',
      '🚀', '🎯', '🏆', '☕', '🍵', '🍕', '🎂', '🌟'
    ]
  }
]

export function TeamsEmojiPicker({
  disabled = false,
  onSelectEmoji
}: TeamsEmojiPickerProps): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [activeCategory, setActiveCategory] = useState<EmojiCategory['id']>('frequent')

  const current =
    EMOJI_CATEGORIES.find((c) => c.id === activeCategory) ?? EMOJI_CATEGORIES[0]

  const pick = (emoji: string): void => {
    setOpen(false)
    onSelectEmoji(emoji)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <HoverTip asChild text={t('teams.composer.emojiPicker')}>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            data-testid="teams-composer-emoji-btn"
            aria-label={t('teams.composer.emojiPicker')}
            className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--r-ctl)] text-ink-fg-2 transition-colors hover:bg-ink-3 hover:text-ink-fg disabled:pointer-events-none disabled:opacity-40"
          >
            <Smile size={15} aria-hidden="true" />
          </button>
        </PopoverTrigger>
      </HoverTip>

      <PopoverContent
        side="top"
        align="end"
        data-testid="teams-emoji-popover"
        className="w-[272px] p-2"
      >
        <div className="mb-1.5 flex items-center gap-1 border-b border-ink-border-soft pb-1.5">
          {EMOJI_CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => setActiveCategory(cat.id)}
              className={cn(
                'rounded px-2 py-0.5 text-aux transition-colors',
                activeCategory === cat.id
                  ? 'bg-coral/15 font-medium text-coral'
                  : 'text-ink-fg-3 hover:bg-ink-3 hover:text-ink-fg-1'
              )}
            >
              {t(cat.labelKey)}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-8 gap-0.5">
          {current.emojis.map((emoji) => (
            <button
              key={emoji}
              type="button"
              data-testid="teams-emoji-option"
              aria-label={emoji}
              onClick={() => pick(emoji)}
              className="flex h-8 w-8 items-center justify-center rounded text-base leading-none transition-transform hover:scale-110 hover:bg-ink-3"
            >
              {emoji}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}
