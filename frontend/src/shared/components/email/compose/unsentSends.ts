// 没发出、提示又被关掉或挤掉的信：内容已经进了恢复槽，但用户可能一直以为发出去了。
// 写邮件入口旁留一个「有 N 封没发出」的标记，点一下放回撰写窗口。只记在本次运行里：
// 重启后内容仍在恢复槽，在同一处再写信时会接着写。

import { create } from 'zustand'

import { readRecoverySlot, type ComposePlace } from '@shared/state/compose-recovery'

import type { ComposeTabDraft } from './composeTabDraft'
import { putBackCompose } from './draftActions'
import type { ComposeContext } from './reopenCompose'

interface UnsentSend {
  /** 内容所在的恢复槽。 */
  slotKey: string
  place: ComposePlace
  snapshot: ComposeTabDraft
  ctx: ComposeContext
}

export const useUnsentSends = create<{ items: readonly UnsentSend[] }>(() => ({ items: [] }))

export function noteUnsentSend(entry: UnsentSend): void {
  useUnsentSends.setState((s) => ({ items: [...s.items, entry] }))
}

// 恢复槽空了：在同一处接着写过（多半已经发出），不再算没发出。
const isLive = (entry: UnsentSend): boolean => readRecoverySlot(entry.slotKey) !== null

/** 还没发出的封数。恢复槽在别处被清掉不会通知这里，每次渲染重新看一遍。 */
export function useUnsentSendCount(): number {
  return useUnsentSends((s) => s.items).filter(isLive).length
}

/** 放回最早一封还有内容的，内容已经没了的标记一并收掉。 */
export function reopenUnsentSend(): void {
  const live = useUnsentSends.getState().items.filter(isLive)
  const [first, ...rest] = live
  useUnsentSends.setState({ items: rest })
  if (first === undefined) return
  putBackCompose({
    place: first.place,
    snapshot: first.snapshot,
    payload: null,
    slotKey: first.place.mode === 'new' ? first.slotKey : undefined,
    ctx: first.ctx
  })
}

export function __resetUnsentSends(): void {
  useUnsentSends.setState({ items: [] })
}
