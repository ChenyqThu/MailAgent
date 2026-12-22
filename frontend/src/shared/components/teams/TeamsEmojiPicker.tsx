import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { SmileIcon } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@shared/components/ui/popover'
import { cn } from '@shared/lib/cn'

import { TeamsIconButton } from './TeamsIconButton'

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
      <PopoverTrigger asChild>
        <TeamsIconButton
          disabled={disabled}
          data-testid="teams-composer-emoji-btn"
          label={t('teams.composer.emojiPicker')}
          active={open}
        >
          <SmileIcon />
        </TeamsIconButton>
      </PopoverTrigger>

      <PopoverContent
        side="top"
        align="end"
        data-testid="teams-emoji-popover"
        className="w-[272px] p-2"
      >
        <div className="mb-1.5 flex items-center gap-0.5">
          {EMOJI_CATEGORIES.map((cat) => (
            <Button
              key={cat.id}
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setActiveCategory(cat.id)}
              className={cn(
                'px-2',
                activeCategory === cat.id
                  ? 'bg-ink-fg/[0.08] text-ink-fg'
                  : 'font-normal text-ink-fg-2'
              )}
            >
              {t(cat.labelKey)}
            </Button>
          ))}
        </div>

        <div className="grid grid-cols-8 gap-0.5">
          {current.emojis.map((emoji) => (
            <Button
              key={emoji}
              type="button"
              variant="ghost"
              size="icon"
              data-testid="teams-emoji-option"
              aria-label={emoji}
              onClick={() => pick(emoji)}
              className="text-lead leading-none"
            >
              {emoji}
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}
