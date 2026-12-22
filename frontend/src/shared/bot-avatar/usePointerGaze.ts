import { useEffect, useState } from 'react'

const THROTTLE_MS = 120

/** 指针相对节点中心的方向，两轴都是 -1 到 1；没有启用或指针还没动过时是 null。触摸不算 */
export function usePointerGaze(
  node: React.RefObject<HTMLElement | null>,
  active: boolean
): { x: number; y: number } | null {
  const [gaze, setGaze] = useState<{ x: number; y: number } | null>(null)
  useEffect(() => {
    if (!active) return
    let last = -Infinity
    // 取到 1/20，指针微动时不重渲染
    const unit = (n: number): number => Math.round(Math.max(-1, Math.min(1, n)) * 20) / 20
    const move = (event: PointerEvent): void => {
      const box = node.current?.getBoundingClientRect()
      if (!box || event.pointerType === 'touch' || event.timeStamp - last < THROTTLE_MS) return
      last = event.timeStamp
      const x = unit((event.clientX - box.left - box.width / 2) / (window.innerWidth / 2))
      const y = unit((event.clientY - box.top - box.height / 2) / (window.innerHeight / 2))
      setGaze((old) => (old?.x === x && old.y === y ? old : { x, y }))
    }
    window.addEventListener('pointermove', move)
    return () => window.removeEventListener('pointermove', move)
  }, [node, active])
  return active ? gaze : null
}
