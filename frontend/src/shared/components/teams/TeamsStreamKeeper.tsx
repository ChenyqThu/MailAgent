import { useLayoutEffect, useRef } from 'react'

import { streamHeight, type TeamsStreamKeeperProps } from './teamsStreamScroll'

/**
 * 放在 List 里面：子组件的 layout effect 先于 List 自己的，List 算该画哪些行时 scrollTop 已经是新的，
 * 不会空一帧。它占的高度是准的总高，List 自己按已画的行估算，偏小时会让浏览器停不到位。
 */
export function TeamsStreamKeeper({
  layout,
  hasNewer,
  request,
  onInput
}: TeamsStreamKeeperProps): React.ReactElement {
  const ref = useRef<HTMLDivElement>(null)
  const { id, target, settled } = request
  useLayoutEffect(() => {
    const scroller = ref.current?.parentElement
    if (scroller) onInput(scroller, { layout, hasNewer, request: { id, target, settled } })
  }, [layout, hasNewer, id, target, settled, onInput])
  return (
    <div
      ref={ref}
      aria-hidden="true"
      className="pointer-events-none absolute left-0 top-0 w-px"
      style={{ height: streamHeight(layout) }}
    />
  )
}
