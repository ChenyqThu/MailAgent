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
  options: ReadonlyArray<{ value: T; label: string; title?: string }>
  onChange(value: T): void
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-micro text-ink-fg-3">{label}</span>
      <div role="radiogroup" aria-label={label} className="lab-seg">
        {options.map((o) => (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={o.value === value}
            title={o.title}
            onClick={() => onChange(o.value)}
            className={cn('lab-seg-item', o.value === value && 'lab-seg-item-on')}
          >
            {o.label}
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
  className
}: {
  children: React.ReactNode
  onClick(): void
  title?: string
  active?: boolean
  className?: string
}): React.JSX.Element {
  return (
    <button
      type="button"
      title={title}
      aria-pressed={active}
      onClick={onClick}
      className={cn('lab-tool', active && 'lab-tool-on', className)}
    >
      {children}
    </button>
  )
}
