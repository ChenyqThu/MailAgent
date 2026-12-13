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
  // 这一遍就用新算出的离开行，不等状态生效后的重渲染：否则中间那一遍的行集少了离开的行，
  // 按行集签名缓存的东西（如 react-window 的 useDynamicRowHeight）会被白白作废。
  let exiting = departed
  if (seen.signature !== signature) {
    const now = new Set(keys)
    const gone = seen.rows
      .map((item, index) => ({ key: keyOf(item), item, index }))
      .filter((row) => !now.has(row.key))
    exiting = animate && !reduce ? [...departed.filter((row) => !now.has(row.key)), ...gone] : []
    setSeen({ signature, rows })
    setDeparted(exiting)
  }

  useEffect(() => {
    if (departed.length === 0) return
    const timer = window.setTimeout(() => setDeparted([]), EXIT_MS)
    return () => window.clearTimeout(timer)
  }, [departed])

  const merged: ExitingRow<T>[] = rows.map((item, i) => ({ key: keys[i]!, item, leaving: false }))
  for (const { key, item, index } of [...exiting].sort((a, b) => a.index - b.index)) {
    merged.splice(Math.min(index, merged.length), 0, { key, item, leaving: true })
  }
  return merged
}
