// 行挪到新位置（改状态换组、置顶换组）后，新位置上的那一行短暂高亮，让人看到它去了哪。

import { useEffect, useState } from 'react'

import { useReducedMotion } from '@shared/hooks/useReducedMotion'

export const LANDING_FLASH_MS = 600

/**
 * key 换成一个新的非空值时，返回 true 约 600ms，之后回到 false。挂载时已经有的 key 不算挪动。
 * 同一行连续挪两次要再亮一次时，key 带上次数（如 `${id}:${n}`）。开了「减少动态效果」时恒为 false。
 */
export function useLandingFlash(key: string | number | null): boolean {
  const reduce = useReducedMotion()
  const [seen, setSeen] = useState(key)
  const [flashing, setFlashing] = useState<string | number | null>(null)
  if (seen !== key) {
    setSeen(key)
    setFlashing(key)
  }

  useEffect(() => {
    if (flashing === null) return
    const timer = window.setTimeout(() => setFlashing(null), LANDING_FLASH_MS)
    return () => window.clearTimeout(timer)
  }, [flashing])

  return !reduce && key !== null && flashing === key
}
