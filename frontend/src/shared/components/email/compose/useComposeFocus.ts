// 撰写打开后把焦点放到该写字的地方；存草稿、换回复方式会让面板重新挂载，焦点也在这里接回去。

import { useEffect, useRef } from 'react'
import type { Editor } from '@tiptap/react'

import { isEditableTarget, isInsideOverlay } from '@shared/hooks/useShortcut'
import type { ComposeHandoff } from '@shared/state/compose-recovery'

export type ComposeFocusHint = Pick<ComposeHandoff, 'focusBody' | 'bodySelection' | 'focusField'>

/** 放不进去时逐帧重试的上限，约 1 秒：入场动画期间面板是 visibility:hidden，focus() 静默失败。 */
const MAX_FRAMES = 60

export function fieldByLabel(panel: HTMLElement, label: string): HTMLElement | null {
  return (
    Array.from(panel.querySelectorAll('input')).find(
      (input) => input.getAttribute('aria-label') === label
    ) ?? null
  )
}

/** 此刻焦点在面板的哪里。在按钮上时按正文算；在面板外时不要抢回来。 */
export function readComposeFocus(
  panel: HTMLElement | null,
  editor: Editor | null
): ComposeFocusHint {
  const active = document.activeElement
  if (active !== null && active !== document.body && !panel?.contains(active)) {
    return { focusBody: false }
  }
  const label = active instanceof HTMLInputElement ? active.getAttribute('aria-label') : null
  if (label !== null) return { focusField: label }
  const selection = editor?.state.selection
  return {
    focusBody: true,
    ...(selection ? { bodySelection: { from: selection.from, to: selection.to } } : {})
  }
}

interface UseComposeInitialFocusOpts {
  panelRef: React.RefObject<HTMLElement | null>
  editor: Editor | null
  /** 内容已经就位，可以放焦点了。 */
  ready: boolean
  /** 没有指定时放在哪里：输入框的名称，或正文的开头 / 末尾。null = 不动焦点。 */
  fallback: () => { field: string } | { body: 'start' | 'end' } | null
  hint: ComposeFocusHint | undefined
}

export function useComposeInitialFocus(opts: UseComposeInitialFocusOpts): void {
  const latestRef = useRef(opts)
  useEffect(() => {
    latestRef.current = opts
  })
  const ready = opts.ready && opts.editor !== null
  useEffect(() => {
    const { panelRef, editor, fallback, hint } = latestRef.current
    const panel = panelRef.current
    if (!ready || editor === null || panel === null || hint?.focusBody === false) return
    // 交接时明确指定了位置，就算面板里已有焦点（收件人的自动聚焦）也要移过去。
    const explicit = hint?.focusBody === true || hint?.focusField !== undefined
    const where = explicit
      ? hint?.focusField !== undefined
        ? { field: hint.focusField }
        : { body: 'end' as const }
      : fallback()
    if (where === null) return
    if (!explicit && panel.contains(document.activeElement)) return

    let frame = 0
    let frames = 0
    let placed = false
    const attempt = (): void => {
      const active = document.activeElement
      const field = 'field' in where ? fieldByLabel(panel, where.field) : null
      const target = field ?? editor.view.dom
      if (target.contains(active)) return
      const outside = active !== null && active !== document.body && !panel.contains(active)
      // 用户已经在别处打字：不抢。命令面板、菜单里的焦点只是还没收走，等它。
      const inOverlay = outside && isInsideOverlay(active) && !active.contains(panel)
      if (outside && !inOverlay && isEditableTarget(active)) return
      if (!inOverlay) {
        if (field === null && !placed) {
          placed = true
          const body = 'body' in where ? where.body : 'end'
          editor.commands.setTextSelection(
            hint?.bodySelection ?? (body === 'start' ? 0 : editor.state.doc.content.size)
          )
        }
        if (field !== null) field.focus({ preventScroll: true })
        else editor.view.focus()
        if (target.contains(document.activeElement)) {
          if (field === null && !('body' in where && where.body === 'start')) {
            editor.commands.scrollIntoView()
          }
          return
        }
      }
      if (++frames <= MAX_FRAMES) frame = requestAnimationFrame(attempt)
    }
    attempt()
    return () => cancelAnimationFrame(frame)
  }, [ready])
}
