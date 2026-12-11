// 列表行离开时（归档、置顶换组、删除、移出成员）先收起高度再消失，下面的行不会突然跳上来。
// `leaving` 的行用 LeavingRow 包起来渲染。

import { useEffect, useState } from 'react'

import { useReducedMotion } from '@shared/hooks/useReducedMotion'

const EXIT_MS = 220

interface ExitingRow<T> {
  key: string | number
  item: T
  leaving: boolean
}

interface Departed<T> {
  key: string | number
  item: T
  index: number
}

/** 当前的行，加上刚离开、还在收起的行（留在原来的位置）。`animate` 为 false 时直接消失。 */
export function useExitingRows<T>(
  rows: readonly T[],
  keyOf: (item: T) => string | number,
  animate = true
): ExitingRow<T>[] {
  const reduce = useReducedMotion()
  const keys = rows.map(keyOf)
  const signature = keys.join('\n')
  const [seen, setSeen] = useState({ signature, rows })
  const [departed, setDeparted] = useState<Departed<T>[]>([])
  if (seen.signature !== signature) {
    const now = new Set(keys)
    const gone = seen.rows
      .map((item, index) => ({ key: keyOf(item), item, index }))
      .filter((row) => !now.has(row.key))
    setSeen({ signature, rows })
    setDeparted(
      animate && !reduce ? [...departed.filter((row) => !now.has(row.key)), ...gone] : []
    )
  }

  useEffect(() => {
    if (departed.length === 0) return
    const timer = window.setTimeout(() => setDeparted([]), EXIT_MS)
    return () => window.clearTimeout(timer)
  }, [departed])

  const merged: ExitingRow<T>[] = rows.map((item, i) => ({ key: keys[i]!, item, leaving: false }))
  for (const { key, item, index } of [...departed].sort((a, b) => a.index - b.index)) {
    merged.splice(Math.min(index, merged.length), 0, { key, item, leaving: true })
  }
  return merged
}
