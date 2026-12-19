// 页面里的一节：标题、一句说明、自己的触发按钮、一块演示区。

export function Section({
  id,
  title,
  desc,
  actions,
  children
}: {
  id: string
  title: string
  desc: string
  actions?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section data-section={id} aria-labelledby={`rh-${id}`} className="scroll-mt-3">
      <header className="mb-2.5 flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 id={`rh-${id}`} className="text-lead font-semibold text-ink-fg">
            {title}
          </h2>
          <p className="mt-0.5 text-meta text-ink-fg-2">{desc}</p>
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-1.5">{actions}</div> : null}
      </header>
      {children}
    </section>
  )
}

export const WELL_CLASS =
  'rounded-[var(--r-card)] border border-ink-border/60 bg-ink-1 p-4 dark:border-ink-border/40 dark:bg-ink-0/70'

/** 演示区的底板：和令牌图鉴的演示区同一套底色 */
export function Well({
  className,
  children
}: {
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  return <div className={WELL_CLASS + (className ? ' ' + className : '')}>{children}</div>
}
