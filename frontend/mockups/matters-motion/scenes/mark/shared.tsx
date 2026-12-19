// 场景内几块共用的小东西：分区标题、分段按钮、循环归属。

import { createContext, useContext } from 'react'

import { cn } from '@shared/lib/cn'

/**
 * 全页同一时刻最多一处在循环（spec §8.1）：转动的环、呼吸、摆动、眨眼都只属于「当前持有者」。
 * 点任一区块就把循环交给它，其余区块的标记停在静帧。
 */
export type LoopOwner = 'drill' | 'matrix' | 'top' | 'row' | 'menu' | 'tray'

export interface LoopCtx {
  owner: LoopOwner
  setOwner(o: LoopOwner): void
}

export const LoopContext = createContext<LoopCtx>({ owner: 'drill', setOwner: () => undefined })
export const useLoopOwner = (): LoopCtx => useContext(LoopContext)

export function Section({
  id,
  title,
  note,
  children
}: {
  id: string
  title: string
  note?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section aria-labelledby={`mk-${id}`} className="mt-7 first:mt-0">
      <h2 id={`mk-${id}`} className="text-aux font-semibold text-ink-fg">
        {title}
      </h2>
      {note ? <p className="mt-0.5 text-meta text-ink-fg-2">{note}</p> : null}
      <div className="mt-2.5">{children}</div>
    </section>
  )
}

export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  label
}: {
  value: T
  options: ReadonlyArray<{ value: T; label: string }>
  onChange(v: T): void
  label: string
}): React.JSX.Element {
  return (
    <div
      role="group"
      aria-label={label}
      className="mk-seg inline-flex rounded-[var(--r-ctl)] border border-ink-border/60 bg-ink-2 p-0.5"
    >
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            'h-6 min-w-[34px] rounded-[6px] px-2 text-meta tabular-nums text-ink-fg-2 hover:text-ink-fg'
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}
