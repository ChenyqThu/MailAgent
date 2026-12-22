// 切走再切回，滚动位置和键盘焦点还在；第一次打开的对象从顶部开始。
//
// 邮件、事项、资料库文件把滚动位置存进标签（tab-workspace-bridge，随标签持久化）；
// 其他视图（如 matters:board）存在本次运行的内存里。焦点只存内存。

import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'

import { rememberHistoryScroll } from '@shared/state/nav-history'
import { TAB_KIND_DOMAIN, type DomainTabKind } from '@shared/state/tab-workspace'
import { getObjectTabScroll, saveObjectTabScroll } from '@shared/state/tab-workspace-bridge'

type ObjectKey = string | number

interface Memory {
  scrollTop: number
  /** 离开时聚焦着的行，focusAttr 的值。 */
  focusKey: string | null
  /** 那一行在所有带 focusAttr 的行里的位置，行不在了就聚焦这个位置上的相邻行。 */
  focusIndex: number
}

const memories = new Map<string, Memory>()

type ScrollKind = Exclude<DomainTabKind, 'chat'>

const SCROLL_KINDS = { email: true, matter: true, file: true } satisfies Record<ScrollKind, true>

function memoryId(routeKey: string, objectKey: ObjectKey): string {
  return `${routeKey}\u0000${objectKey}`
}

function tabTarget(routeKey: string, objectKey: ObjectKey): number | null {
  return Object.hasOwn(SCROLL_KINDS, routeKey) && typeof objectKey === 'number' ? objectKey : null
}

function readScroll(routeKey: string, objectKey: ObjectKey): number {
  const target = tabTarget(routeKey, objectKey)
  if (target !== null) return getObjectTabScroll(routeKey as ScrollKind, target)
  return memories.get(memoryId(routeKey, objectKey))?.scrollTop ?? 0
}

/** 打开一个对象之前，先定好它从哪里开始显示。 */
export function presetObjectScroll(kind: ScrollKind, target: number, scrollTop: number): void {
  saveObjectTabScroll(kind, target, scrollTop)
}

function isEditable(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)
}

function focusRows(root: HTMLElement, attr: string): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(`[${attr}]`))
}

export interface ViewMemoryOptions {
  scrollRef: RefObject<HTMLElement | null>
  /**
   * 这个对象的内容已经渲染好。keepPreviousData 留着的上一个对象的数据不算：
   * 要核对数据确实属于 objectKey（例如 detail.internal_id === internalId）。
   */
  ready: boolean
  /** 行上带的属性名，值是这一行的稳定键（如 data-board-signal）。不传就不记焦点。 */
  focusAttr?: string
}

/**
 * routeKey 是视图名（'email'、'matter'，或 'matters:board' 这类），objectKey 是视图里正在看的对象。
 * 把返回的 onScroll 接到滚动容器上：`onScroll={(e) => onScroll(e.currentTarget.scrollTop)}`。
 */
export function useViewMemory(
  routeKey: string,
  objectKey: ObjectKey | null,
  { scrollRef, ready, focusAttr }: ViewMemoryOptions
): { onScroll: (scrollTop: number) => void } {
  const lastScrollRef = useRef(0)
  const focusRef = useRef<{ key: string | null; index: number }>({ key: null, index: -1 })
  // 恢复过的对象。恢复之前的滚动和焦点是上一个对象的残留，不记。
  const restoredRef = useRef<string | null>(null)
  const current = objectKey === null ? null : memoryId(routeKey, objectKey)

  useLayoutEffect(() => {
    if (objectKey === null) return
    const id = memoryId(routeKey, objectKey)
    return () => {
      if (restoredRef.current !== id) return
      const scrollTop = lastScrollRef.current
      const target = tabTarget(routeKey, objectKey)
      if (target !== null) {
        saveObjectTabScroll(routeKey as ScrollKind, target, scrollTop)
        // 浏览标签换到下一封时，上一封的位置随标签没了；后退回来靠这一份。
        rememberHistoryScroll(
          TAB_KIND_DOMAIN[routeKey as ScrollKind],
          target,
          Math.round(scrollTop)
        )
      }
      memories.set(id, {
        scrollTop,
        focusKey: focusRef.current.key,
        focusIndex: focusRef.current.index
      })
      restoredRef.current = null
    }
  }, [routeKey, objectKey])

  useLayoutEffect(() => {
    if (objectKey === null || !ready) return
    const id = memoryId(routeKey, objectKey)
    if (restoredRef.current === id) return
    restoredRef.current = id
    const el = scrollRef.current
    const stored = readScroll(routeKey, objectKey)
    if (el) el.scrollTop = stored
    lastScrollRef.current = el ? el.scrollTop : stored
    const memory = memories.get(id)
    focusRef.current = { key: memory?.focusKey ?? null, index: memory?.focusIndex ?? -1 }
    if (!el || !focusAttr || !memory || memory.focusIndex < 0) return
    if (isEditable(document.activeElement) && !el.contains(document.activeElement)) return
    const rows = focusRows(el, focusAttr)
    const row =
      rows.find((r) => r.getAttribute(focusAttr) === memory.focusKey) ??
      rows[Math.min(memory.focusIndex, rows.length - 1)]
    row?.focus({ preventScroll: true })
  }, [routeKey, objectKey, ready, scrollRef, focusAttr])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || !focusAttr) return
    const onFocusIn = (event: FocusEvent): void => {
      if (restoredRef.current !== current) return
      const row = (event.target as Element | null)?.closest<HTMLElement>(`[${focusAttr}]`)
      if (!row || !el.contains(row)) return
      focusRef.current = {
        key: row.getAttribute(focusAttr),
        index: focusRows(el, focusAttr).indexOf(row)
      }
    }
    el.addEventListener('focusin', onFocusIn)
    return () => el.removeEventListener('focusin', onFocusIn)
  }, [scrollRef, focusAttr, current, ready])

  const onScroll = useCallback(
    (scrollTop: number) => {
      if (restoredRef.current === current) lastScrollRef.current = scrollTop
    },
    [current]
  )

  return { onScroll }
}
