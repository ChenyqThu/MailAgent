// 「有未保存的更改」浮动条。设置里大多数字段改完就存，只有需要攒几处一起保存的地方用它
// （目前是「自定义文件夹同步」）。固定在窗口底部居中，底边距读 --save-bar-bottom。

import * as React from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

import { Button } from '@shared/components/ui/button'
import { cn } from '@shared/lib/cn'

const HIGHLIGHT_MS = 1200

export interface UnsavedBarProps {
  /** Number of pending changes — drives the count badge. */
  count: number
  /** 保存后会怎样，例如「保存后立即生效」。 */
  hint?: React.ReactNode
  /** 挂载时底色亮一下，用在带着没保存的改动回到这一页时。 */
  highlight?: boolean
  /** Save callback; the parent owns the actual flush mechanic. */
  onSave: () => void | Promise<void>
  /** Discard callback; revert pending changes back to the saved values. */
  onDiscard: () => void
  /** Disable both buttons (e.g. while a parent save is in-flight). */
  busy?: boolean
}

export function UnsavedBar({
  count,
  hint,
  highlight = false,
  onSave,
  onDiscard,
  busy = false
}: UnsavedBarProps): React.ReactElement | null {
  const { t } = useTranslation()
  const [lit, setLit] = React.useState(false)
  React.useEffect(() => {
    if (!highlight) return
    const on = setTimeout(() => setLit(true), 50)
    const off = setTimeout(() => setLit(false), HIGHLIGHT_MS)
    return () => {
      clearTimeout(on)
      clearTimeout(off)
    }
  }, [highlight])
  if (count === 0) return null

  // 挂到 body：设置分节的卡片带 backdrop-filter，里面的 fixed 会相对卡片定位。
  return createPortal(
    <div
      role="status"
      aria-live="polite"
      data-unsaved-bar=""
      className={cn(
        'fixed left-1/2 -translate-x-1/2 z-40',
        // 主题 v3 C8/批 4: glass-pop 浮动操作条 rounded-lg(8) → --r-pop(14)
        'glass-pop flex items-center gap-3 px-4 py-2.5 rounded-[var(--r-pop)]'
      )}
      style={{ bottom: 'var(--save-bar-bottom, 2rem)' }}
    >
      <span
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute inset-0 rounded-[inherit] bg-coral/15',
          'transition-opacity duration-200',
          lit ? 'opacity-100' : 'opacity-0'
        )}
      />
      <span className="w-1.5 h-1.5 rounded-full bg-coral/100" aria-hidden="true" />
      <span className="text-aux text-ink-fg">
        {t('settings.unsavedBar.message', {
          defaultValue: `有未保存的更改 · ${count} 项`,
          count
        })}
      </span>
      {hint != null && <span className="text-aux text-ink-fg-2">{hint}</span>}
      <span className="w-px h-4 bg-ink-border-soft" aria-hidden="true" />
      <Button variant="ghost" size="sm" onClick={onDiscard} disabled={busy}>
        {t('settings.unsavedBar.discard', { defaultValue: '放弃' })}
      </Button>
      <Button size="sm" onClick={() => void onSave()} disabled={busy}>
        {t('settings.unsavedBar.save', { defaultValue: '保存' })}
      </Button>
    </div>,
    document.body
  )
}
