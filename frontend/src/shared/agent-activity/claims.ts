// 全页独占资源的认领：流光全页最多一处，循环中的助手标记全页最多一个（契约 2.4）。
// 助手标记只有查看中、执行中、写稿中三个状态传 wanted 为真，其余状态不参与，所以不会抢走正在循环的标记。
//
// 每个想要的组件调 useXxxClaim(key, wanted)；认领时刻最近的赢，其余得到 false，赢家释放后回到前一个。
// key 变化视为新的认领，时刻刷新：同一次运行里焦点步骤换了，新焦点认领得更晚，流光跟着走。
// 流光另有优先级（第三个参数，缺省 0）：优先级高的先赢，同一优先级里才比认领时刻。
// 同一窗口内全局生效；托盘和迷你窗是不同的渲染进程，各算各的。

import { useEffect, useId, useSyncExternalStore } from 'react'

import type { UseMarkLoopClaim } from './types'

interface Claim {
  /** 认领的时刻 */
  at: number
  seq: number
  key: string
  priority: number
}

function beats(a: Claim, b: Claim): boolean {
  if (a.priority !== b.priority) return a.priority > b.priority
  if (a.at !== b.at) return a.at > b.at
  return a.seq > b.seq
}

function createClaimHook(): (key: string, wanted: boolean, priority?: number) => boolean {
  const claims = new Map<string, Claim>()
  const listeners = new Set<() => void>()
  let seq = 0
  let winner: string | null = null

  const recompute = (): void => {
    let best: [string, Claim] | null = null
    for (const entry of claims) {
      if (!best || beats(entry[1], best[1])) best = entry
    }
    const next = best ? best[0] : null
    if (next !== winner) {
      winner = next
      for (const fn of listeners) fn()
    }
  }

  const subscribe = (fn: () => void): (() => void) => {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }
  const getSnapshot = (): string | null => winner
  const getServerSnapshot = (): string | null => null

  return function useClaim(key: string, wanted: boolean, priority = 0): boolean {
    const holder = useId()
    const current = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)

    useEffect(() => {
      if (!wanted) {
        if (claims.delete(holder)) recompute()
        return
      }
      const prev = claims.get(holder)
      if (!prev || prev.key !== key || prev.priority !== priority) {
        claims.set(holder, { at: performance.now(), seq: ++seq, key, priority })
        recompute()
      }
    }, [holder, key, wanted, priority])

    useEffect(
      () => () => {
        if (claims.delete(holder)) recompute()
      },
      [holder]
    )

    return wanted && current === holder
  }
}

/** 聊天回合头像行的流光优先级：它是回合的主叙述，只要它在流光，思考块标题、工具组头等别处都让开 */
export const SHIMMER_PRIORITY_PRESENCE = 1

/**
 * 流光：key 形如 `${claimKey}:${stepId}`；wanted 为「是焦点步骤、没有减少动效」。
 * priority 缺省 0，高的先赢；回合头像行传 SHIMMER_PRIORITY_PRESENCE。
 */
export const useShimmerClaim: (key: string, wanted: boolean, priority?: number) => boolean =
  createClaimHook()

/** 循环中的助手标记：wanted 为「没有 still、没有减少动效、画出来的状态是查看中/执行中/写稿中」；认领失败的标记按静帧渲染 */
export const useMarkLoopClaim: UseMarkLoopClaim = createClaimHook()
