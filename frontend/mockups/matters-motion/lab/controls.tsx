// 外壳用的小控件。安静、紧凑：12/11 px 字号，ink 系底色，不用强调色抢戏（选中态除外）。

import { cn } from '@shared/lib/cn'

export function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange
}: {
  label: string
  value: T
  /** short：窄窗口下用的短标签 */
  options: ReadonlyArray<{ value: T; label: string; short?: string; title?: string }>
  onChange(value: T): void
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-1.5">
      <span className="lab-seg-label text-micro text-ink-fg-3">{label}</span>
      <div role="radiogroup" aria-label={label} className="lab-seg">
        {options.map((o) => (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={o.value === value}
            aria-label={o.short ? o.label : undefined}
            onClick={() => onChange(o.value)}
            title={o.title ?? (o.short ? o.label : undefined)}
            className={cn(
              'lab-seg-item',
              o.short && 'lab-seg-has-short',
              o.value === value && 'lab-seg-item-on'
            )}
          >
            <span className="lab-seg-long">{o.label}</span>
            {o.short ? <span className="lab-seg-short" aria-hidden>{o.short}</span> : null}
          </button>
        ))}
      </div>
    </div>
  )
}

export function ToolButton({
  children,
  onClick,
  title,
  active,
  className,
  label
}: {
  children: React.ReactNode
  onClick(): void
  title?: string
  active?: boolean
  className?: string
  /** 按钮上的文字；窄窗口下只留图标，文字仍作为无障碍名称 */
  label?: string
}): React.JSX.Element {
  return (
    <button
      type="button"
      title={title}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={cn('lab-tool', active && 'lab-tool-on', className)}
    >
      {children}
      {label ? <span className="lab-tool-text">{label}</span> : null}
    </button>
  )
}
