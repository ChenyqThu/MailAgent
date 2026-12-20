// 牌堆的键盘认领（契约 3.9）：同屏只有一副牌接收键盘，最晚认领的赢，赢家释放后回到前一个。
// 只决定谁响应，不注册任何按键；按键由界面经 keymap.ts 的 decisions 作用域注册。
// 同一窗口内全局生效；托盘和迷你窗是不同的渲染进程，各算各的。

import { useEffect, useId, useSyncExternalStore } from 'react'

/** 认领者 → 认领序号 */
const claims = new Map<string, number>()
const listeners = new Set<() => void>()
let seq = 0
let winner: string | null = null

function recompute(): void {
  let best: string | null = null
  let bestSeq = -1
  for (const [holder, at] of claims) {
    if (at > bestSeq) {
      best = holder
      bestSeq = at
    }
  }
  if (best !== winner) {
    winner = best
    for (const fn of listeners) fn()
  }
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

const getSnapshot = (): string | null => winner
const getServerSnapshot = (): string | null => null

/**
 * @param wanted 这副牌是否想接键盘（组件参数 keyboard）
 * @returns      是否真的拿到了键盘
 */
export function useDeckKeyboardClaim(wanted: boolean): boolean {
  const holder = useId()
  const current = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)

  useEffect(() => {
    if (!wanted) return undefined
    claims.set(holder, ++seq)
    recompute()
    return () => {
      claims.delete(holder)
      recompute()
    }
  }, [holder, wanted])

  return wanted && current === holder
}
