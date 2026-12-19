// 流光认领：全页同一时刻最多一处流光（spec §8.1、§8.5）。
//
// 每个想显示流光的文字调 useShimmerClaim(key, wanted)；认领时刻最近的那个赢，其余得到 false。
// 所以：
//   - 同一次运行里，焦点步骤换了，新焦点认领得更晚，流光跟着走；
//   - 多条运行同时进行（「今天」的「助手正在做」），流光落在最近一次有输出的那条上；
//   - 同一个运行在两个地方同时展开（任务行展开 + 完整面板），也只有一处在闪。
// 认领时刻取真实时间：谁刚刚有输出，谁拿到。

import { useEffect, useId, useSyncExternalStore } from 'react'

interface Claim {
  /** 认领的时刻；key 变化时刷新 */
  at: number
  seq: number
  key: string
}

const claims = new Map<string, Claim>()
const listeners = new Set<() => void>()
let seq = 0
let winner: string | null = null

function recompute(): void {
  let best: [string, Claim] | null = null
  for (const entry of claims) {
    if (!best || entry[1].at > best[1].at || (entry[1].at === best[1].at && entry[1].seq > best[1].seq)) {
      best = entry
    }
  }
  const next = best ? best[0] : null
  if (next !== winner) {
    winner = next
    for (const fn of listeners) fn()
  }
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/**
 * @param key    这处流光属于谁（例如 `${运行 id}:${步骤 id}`）；key 变了视为新的认领，时刻刷新
 * @param wanted 是否想要流光（步骤是焦点、没有减少动效）
 * @returns      是否真的拿到了流光
 */
export function useShimmerClaim(key: string, wanted: boolean): boolean {
  const holder = useId()
  const current = useSyncExternalStore(subscribe, () => winner, () => null)

  useEffect(() => {
    if (!wanted) {
      if (claims.delete(holder)) recompute()
      return
    }
    const prev = claims.get(holder)
    if (!prev || prev.key !== key) {
      claims.set(holder, { at: performance.now(), seq: ++seq, key })
      recompute()
    }
    return undefined
  }, [holder, key, wanted])

  useEffect(
    () => () => {
      if (claims.delete(holder)) recompute()
    },
    [holder]
  )

  return wanted && current === holder
}
