import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { cn } from '@shared/lib/cn'

/** 就地改名。回车和 Esc 都让输入框失焦，由 onBlur 一处决定是保存还是放弃。 */
export function SessionRenameInput({
  title,
  onSubmit,
  onCancel,
  className
}: {
  title: string
  /** `keyed`：是按键结束的。点别处结束时焦点归被点的地方，不要拉回来。 */
  onSubmit: (title: string, keyed: boolean) => void
  onCancel: (keyed: boolean) => void
  className?: string
}): React.ReactElement {
  const { t } = useTranslation()
  const [draft, setDraft] = useState(title)
  const endedBy = useRef<'enter' | 'escape' | null>(null)
  return (
    // eslint-disable-next-line mailagent/no-raw-control -- 就地编辑：长得和所在的标题一样，没有输入框的外观
    <input
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return
        if (e.key !== 'Enter' && e.key !== 'Escape') return
        e.preventDefault()
        endedBy.current = e.key === 'Enter' ? 'enter' : 'escape'
        e.currentTarget.blur()
      }}
      onBlur={() => {
        const keyed = endedBy.current !== null
        const next = draft.trim()
        if (endedBy.current !== 'escape' && next !== '' && next !== title) onSubmit(next, keyed)
        else onCancel(keyed)
      }}
      aria-label={t('agentView.rename')}
      className={cn(
        'h-5 min-w-0 flex-1 bg-transparent text-body text-ink-fg outline-none',
        className
      )}
    />
  )
}
