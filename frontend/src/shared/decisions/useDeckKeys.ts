// 牌堆的按键：J / K 切换，数字键选项，Enter 推荐项，E 改一下，S 放一边，Z 撤销，Esc 退出待确认。
// 牌堆和事项页任务里的决定区共用。

import { useCallback } from 'react'

import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'

import type { DecisionDeckStore } from './types'

/** 按住不放的自动重复不算：消费掉，不往下传 */
function swallowRepeat(evt: KeyboardEvent): boolean {
  if (!evt.repeat) return false
  evt.preventDefault()
  return true
}

/** 牌堆处理了这个键：拦下浏览器的默认输入，否则 E、数字键让输入框拿到焦点后字符会跟着进去 */
function handled(evt: KeyboardEvent): true {
  evt.preventDefault()
  return true
}

function isEmptyDeck(store: DecisionDeckStore): boolean {
  return store.getState().queue.length === 0
}

/**
 * `frontShown` 为假：前牌此刻没有画在 `root` 里（事项页刚答完一件，那一行只剩撤销）。
 * 这时只有 Z 和 Esc 有效，其余的键不能作用在看不见的牌上。
 */
export function useDeckKeys(
  store: DecisionDeckStore,
  enabled: boolean,
  root: React.RefObject<HTMLElement | null>,
  frontShown = true
): void {
  const opts = { enabled, root }
  const idle = useCallback(() => !frontShown || isEmptyDeck(store), [frontShown, store])
  // 牌堆里没有卡时，J、K、数字、Enter、E、S 让给页面（「今天」页的列表键）：不拦默认动作，
  // 返回未处理。Z 和 Esc 不在此列：空牌堆上仍能撤回刚才的放一边或作答
  const onNext = useCallback(
    (evt: KeyboardEvent): boolean => {
      if (idle()) return false
      if (!swallowRepeat(evt)) store.next({ via: 'key' })
      return handled(evt)
    },
    [idle, store]
  )
  const onPrev = useCallback(
    (evt: KeyboardEvent): boolean => {
      if (idle()) return false
      if (!swallowRepeat(evt)) store.prev({ via: 'key' })
      return handled(evt)
    },
    [idle, store]
  )
  const onPick = useCallback(
    (evt: KeyboardEvent): boolean => {
      if (idle()) return false
      if (!swallowRepeat(evt)) store.pickIndex(Number(evt.key), { via: 'key' })
      return handled(evt)
    },
    [idle, store]
  )
  const onPrimary = useCallback(
    (evt: KeyboardEvent): boolean => {
      if (idle()) return false
      if (swallowRepeat(evt)) return true
      // 焦点在按钮上时 Enter 就是点这个按钮，走和鼠标相同的路径，不再另外触发一次
      if (evt.target instanceof Element && evt.target.closest('button, a')) return false
      store.primary({ via: 'key' })
      return handled(evt)
    },
    [idle, store]
  )
  const onEdit = useCallback(
    (evt: KeyboardEvent): boolean => {
      if (idle()) return false
      if (!swallowRepeat(evt)) store.edit()
      return handled(evt)
    },
    [idle, store]
  )
  const onAside = useCallback(
    (evt: KeyboardEvent): boolean => {
      if (idle()) return false
      if (!swallowRepeat(evt)) store.setAside({ via: 'key' })
      return handled(evt)
    },
    [idle, store]
  )
  const onUndo = useCallback(
    (evt: KeyboardEvent): boolean => {
      if (!swallowRepeat(evt)) store.undo({ via: 'key' })
      return handled(evt)
    },
    [store]
  )
  const onEscape = useCallback(
    (evt: KeyboardEvent): boolean => {
      if (!swallowRepeat(evt)) store.escape()
      return handled(evt)
    },
    [store]
  )
  useKeymapShortcut('decisionsNext', onNext, opts)
  useKeymapShortcut('decisionsPrev', onPrev, opts)
  useKeymapShortcut('decisionsPick', onPick, opts)
  useKeymapShortcut('decisionsPrimary', onPrimary, opts)
  useKeymapShortcut('decisionsEdit', onEdit, opts)
  useKeymapShortcut('decisionsAside', onAside, opts)
  useKeymapShortcut('decisionsUndo', onUndo, opts)
  useKeymapShortcut('decisionsEscape', onEscape, opts)
}
