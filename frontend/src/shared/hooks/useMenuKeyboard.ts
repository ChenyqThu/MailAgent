// 手写 role="menu" 弹层的键盘约定，与共享 Popmenu 一致：打开时焦点进菜单（选中项优先），
// ↑/↓ 循环移动、Home/End 到头尾，→ 打开带 aria-haspopup 的下一级，← 点 [data-menu-back] 回上一级，
// 关闭后焦点回到触发按钮。Esc 关闭仍由各弹层自己处理（它们本来就监听）。

import { useCallback, useEffect, useRef, type KeyboardEvent, type RefObject } from 'react'

const ITEM_SELECTOR = '[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"]'

function menuItems(menu: HTMLElement): HTMLElement[] {
  return Array.from(menu.querySelectorAll<HTMLElement>(ITEM_SELECTOR)).filter(
    (el) => !(el as HTMLButtonElement).disabled && el.getAttribute('aria-disabled') !== 'true'
  )
}

export function useMenuKeyboard({
  open,
  menuRef,
  triggerRef,
  focusKey
}: {
  open: boolean
  menuRef: RefObject<HTMLElement | null>
  triggerRef: RefObject<Pick<HTMLElement, 'focus'> | null>
  /** 换了一级面板（同一个弹层里的下一级 / 返回）时变化，焦点重新落到新面板的第一项。 */
  focusKey?: string
}): (e: KeyboardEvent<HTMLElement>) => void {
  const wasOpen = useRef(false)

  useEffect(() => {
    if (!open) return undefined
    wasOpen.current = true
    // 入场动画期间面板可能还是 visibility:hidden，focus() 会静默失败：逐帧重试到落进去为止。
    let frame = 0
    let tries = 0
    const tryFocus = (): void => {
      const menu = menuRef.current
      if (menu) {
        const target =
          menu.querySelector<HTMLElement>('[data-autofocus]') ??
          menuItems(menu).find((el) => el.getAttribute('aria-checked') === 'true') ??
          menuItems(menu)[0]
        target?.focus()
        if (target && document.activeElement === target) return
      }
      if (++tries < 20) frame = requestAnimationFrame(tryFocus)
    }
    frame = requestAnimationFrame(tryFocus)
    return () => cancelAnimationFrame(frame)
  }, [open, menuRef, focusKey])

  useEffect(() => {
    if (open || !wasOpen.current) return
    wasOpen.current = false
    const active = document.activeElement
    // 焦点已被用户主动放到别处（点了输入框等）就不抢。
    if (active === null || active === document.body || menuRef.current?.contains(active)) {
      triggerRef.current?.focus()
    }
  }, [open, menuRef, triggerRef])

  return useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      const menu = menuRef.current
      if (!menu) return
      // 筛选框里 Home/End/← 留给光标。
      const inText = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement
      const items = menuItems(menu)
      const current = items.indexOf(document.activeElement as HTMLElement)
      let next: number | null = null
      if (e.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % items.length
      else if (e.key === 'ArrowUp')
        next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length
      else if (e.key === 'Home' && !inText) next = 0
      else if (e.key === 'End' && !inText) next = items.length - 1
      else if (
        e.key === 'ArrowRight' &&
        current >= 0 &&
        items[current]?.hasAttribute('aria-haspopup')
      ) {
        e.preventDefault()
        items[current]?.click()
        return
      } else if (e.key === 'ArrowLeft' && !inText) {
        const back = menu.querySelector<HTMLElement>('[data-menu-back]')
        if (back) {
          e.preventDefault()
          back.click()
        }
        return
      }
      if (next === null || items.length === 0) return
      e.preventDefault()
      items[next]?.focus()
    },
    [menuRef]
  )
}
