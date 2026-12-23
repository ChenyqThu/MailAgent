// 正文上方的固定条：左边是所在位置和补充信息，右边放这一页的操作。大标题滚到固定条下面后，
// 左边补上页名。自己不带 sticky 和底色，由外层决定和谁一起固定。

import { useEffect, useState, type ReactNode, type RefObject } from 'react'

export interface PageBarProps {
  /** 页名前面的上级名称。 */
  lead?: ReactNode
  /** 页名，和页面里的 h1 一致。页面没有随正文滚动的大标题时传 null。 */
  title: string | null
  /** 当前是哪一页。换页时用它判断「标题看不见了」说的是不是这一页，不会闪一下旧状态。 */
  page: string
  /** h1 所在的滚动容器。 */
  scrollRef: RefObject<HTMLElement | null>
  /** 固定区的总高度。 */
  offset?: number
  /** 页名后面的补充信息。 */
  meta?: ReactNode
  /** 右侧的操作。 */
  actions?: ReactNode
}

export function PageBar({
  lead,
  title,
  page,
  scrollRef,
  offset = 44,
  meta,
  actions
}: PageBarProps): React.ReactElement {
  const [titleHiddenOn, setTitleHiddenOn] = useState<string | null>(null)
  const hasTitle = title !== null
  useEffect(() => {
    const heading = scrollRef.current?.querySelector('h1')
    if (!hasTitle || !heading || typeof IntersectionObserver === 'undefined') return undefined
    const observer = new IntersectionObserver(
      ([entry]) => setTitleHiddenOn(entry.isIntersecting ? null : page),
      { root: scrollRef.current, rootMargin: `-${offset}px 0px 0px 0px` }
    )
    observer.observe(heading)
    return () => observer.disconnect()
  }, [page, hasTitle, offset, scrollRef])

  return (
    <div className="flex h-11 items-center gap-1.5 px-4 text-body">
      {lead != null ? <span className="shrink-0 text-ink-fg-2">{lead}</span> : null}
      {hasTitle && titleHiddenOn === page ? (
        // 页名已经在 h1 里，读屏不用再听一遍。
        <span aria-hidden="true" className="flex min-w-0 items-center gap-1.5 text-ink-fg">
          {lead != null ? <span className="shrink-0">›</span> : null}
          <span className="truncate">{title}</span>
        </span>
      ) : null}
      {meta}
      {actions != null ? (
        <div className="ml-auto flex shrink-0 items-center gap-1.5">{actions}</div>
      ) : null}
    </div>
  )
}
