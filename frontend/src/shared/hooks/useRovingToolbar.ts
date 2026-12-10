// 工具栏的键盘操作：整条工具栏在 Tab 顺序里只占一格，进去后用 ← → Home End 移动。

import { useCallback, useLayoutEffect, useRef } from 'react'

interface UseRovingToolbarReturn<T extends HTMLElement> {
  toolbarRef: React.RefObject<T | null>
  onFocus: (e: React.FocusEvent<HTMLElement>) => void
  onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void
}

/**
 * 工具栏根元素还要自己写 `role="toolbar"` 和 `aria-label`。里面的输入弹框不属于工具栏按钮，
 * 给它标 `data-toolbar-skip`，Tab 顺序保持原样。
 */
export function useRovingToolbar<T extends HTMLElement>(): UseRovingToolbarReturn<T> {
  const toolbarRef = useRef<T>(null)
  const currentRef = useRef<HTMLButtonElement | null>(null)

  const items = useCallback(
    (): HTMLButtonElement[] =>
      Array.from(toolbarRef.current?.querySelectorAll('button') ?? []).filter(
        (el) => !el.disabled && el.closest('[inert], [data-toolbar-skip]') === null
      ),
    []
  )

  const sync = useCallback((): void => {
    const list = items()
    if (currentRef.current === null || !list.includes(currentRef.current)) {
      currentRef.current = list[0] ?? null
    }
    for (const el of list) el.tabIndex = el === currentRef.current ? 0 : -1
  }, [items])

  // 按钮会随光标位置和展开状态增减、禁用，所以每次渲染后都重算。
  useLayoutEffect(sync)

  const onFocus = useCallback(
    (e: React.FocusEvent<HTMLElement>): void => {
      const hit = items().find((el) => el === e.target)
      if (hit === undefined) return
      currentRef.current = hit
      sync()
    },
    [items, sync]
  )

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLElement>): void => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
      const list = items()
      // 弹层挂在 body 上，按键会沿组件树冒泡到这里，那些不归工具栏管。
      const index = list.findIndex((el) => el === e.target)
      if (index < 0) return
      const last = list.length - 1
      const next = {
        ArrowRight: index === last ? 0 : index + 1,
        ArrowLeft: index === 0 ? last : index - 1,
        Home: 0,
        End: last
      }[e.key]
      if (next === undefined) return
      e.preventDefault()
      list[next]?.focus()
    },
    [items]
  )

  return { toolbarRef, onFocus, onKeyDown }
}
