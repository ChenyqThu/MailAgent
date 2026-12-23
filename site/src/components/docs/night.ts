/** 使用指南的夜间模式记在这里 */
export const NIGHT_KEY = 'mailagent-guide-night'

const root = () => document.documentElement
export const isNight = () => root().dataset.theme === 'dark'

/** 从 from 的位置圆形展开新的样子，和首页换装时底色漫开是同一个动作 */
export function pour(from: Element, change: () => void) {
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return change()
  const box = from.getBoundingClientRect()
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  const reach = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))
  document.startViewTransition(change).ready.then(
    () =>
      root().animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${reach}px at ${x}px ${y}px)`] },
        { duration: 700, easing: 'cubic-bezier(.3,.1,.2,1)', pseudoElement: '::view-transition-new(root)' }
      ),
    () => {}
  )
}

export function setNight(on: boolean) {
  root().dataset.theme = on ? 'dark' : 'light'
  try {
    localStorage.setItem(NIGHT_KEY, on ? '1' : '0')
  } catch {}
}
