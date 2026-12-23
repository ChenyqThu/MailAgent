// 审批卡的键盘操作和焦点。
//
// 新审批出现时焦点最多移到卡片本身，不会停在「批准」上：刚弹出就连按的回车、输入法选词的回车、
// 从输入框带过来的那一下，都不能变成批准。批准只认焦点停在「批准」按钮上之后重新按下的 ↩ / 空格。
//
// 按键都挂在卡片和牌堆自己的根节点上，多张卡时只作用于焦点所在的那一张。

import { $setSelection, type LexicalEditor } from 'lexical'
import { useEffect, useLayoutEffect, useRef } from 'react'

import { matchesKeymap, useKeymapPresence } from '@shared/hooks/useKeymapShortcut'
import { isEditableTarget } from '@shared/hooks/useShortcut'

/** 按钮刚出现或刚拿到焦点后的这段时间里不接受批准。 */
export const APPROVE_ARM_MS = 400

const CARD_SELECTOR = '[data-approval-card]'

function isComposing(event: React.KeyboardEvent): boolean {
  return event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
}

/** 按键来自这个节点里面、而且不是正在打字。弹出菜单画在别处，React 仍会把它的按键冒上来。 */
function isOwnKey(event: React.KeyboardEvent<HTMLElement>): boolean {
  return (
    !event.defaultPrevented &&
    !event.repeat &&
    !isComposing(event) &&
    event.target instanceof Node &&
    event.currentTarget.contains(event.target) &&
    !isEditableTarget(event.target)
  )
}

function isEmptyTextBox(element: Element): boolean {
  if (element instanceof HTMLTextAreaElement) return element.value === ''
  return element instanceof HTMLElement && element.isContentEditable && element.textContent === ''
}

/** 焦点所在的审批卡这一刻刚被换掉：同一次渲染里换上来的那张接着拿焦点。 */
let handoffThread: Element | null = null

const threadOf = (card: HTMLElement): Element | null => card.closest('[data-chat-thread]')

/** 只有用户没在做别的事时才把焦点移过来：焦点不在任何控件上，或停在同一个对话的空输入框里。 */
function mayTakeFocus(card: HTMLElement): boolean {
  const modal = document.querySelector('[aria-modal="true"]')
  if (modal && !modal.contains(card)) return false
  const active = document.activeElement
  if (active === null || active === document.body) {
    // 停靠在旁边的助手对话也是 dialog：焦点移进去，正在浏览的邮件列表就不再响应 J / K。
    return (
      card.closest('[role="dialog"]:not([aria-modal="true"])') === null ||
      (handoffThread !== null && handoffThread === threadOf(card))
    )
  }
  const thread = threadOf(card)
  return (
    thread !== null &&
    thread.contains(active) &&
    active.closest(CARD_SELECTOR) === null &&
    isEmptyTextBox(active)
  )
}

/**
 * 把焦点从输入框移到卡片。Lexical 输入框自己记着光标，网页的选区也还留在里面：之后任何一次更新
 * 只要看到光标在、焦点不在，它就会把焦点要回去。所以两处的光标一起放下；再点进或移回输入框时会重新建立。
 */
function takeFocus(card: HTMLElement): void {
  const from = document.activeElement
  card.focus({ preventScroll: true })
  const editor = (from as { __lexicalEditor?: LexicalEditor | null } | null)?.__lexicalEditor
  if (!editor) return
  editor.update(() => $setSelection(null), { discrete: true })
  window.getSelection()?.removeAllRanges()
}

/** 待批准卡片的根节点属性。`approvalKey` 换一个值就是换了一条审批；null = 不在等批准。 */
export function useApprovalCard(
  approvalKey: string | null,
  announcement: string
): {
  cardProps: React.HTMLAttributes<HTMLDivElement> & {
    ref: React.RefObject<HTMLDivElement | null>
    'data-approval-card'?: true
  }
  /** 挂在 `<span role="status" className="sr-only">` 上，它的文字由这里写。 */
  statusRef: React.RefObject<HTMLSpanElement | null>
} {
  const ref = useRef<HTMLDivElement>(null)
  const statusRef = useRef<HTMLSpanElement>(null)
  const focusInside = useRef(false)
  const pending = approvalKey !== null
  useKeymapPresence(['approvalApprove', 'approvalReject'], pending)

  useLayoutEffect(() => {
    const card = ref.current
    if (approvalKey === null || card === null) return
    if (mayTakeFocus(card)) takeFocus(card)
    return () => {
      if (!focusInside.current) return
      handoffThread = threadOf(card)
      queueMicrotask(() => {
        handoffThread = null
      })
    }
  }, [approvalKey])

  useEffect(() => {
    // 先有空的播报区、再写进文字，读屏才会念。
    if (statusRef.current) statusRef.current.textContent = pending ? announcement : ''
  }, [approvalKey, pending, announcement])

  if (!pending) return { cardProps: { ref }, statusRef }
  return {
    cardProps: {
      ref,
      'data-approval-card': true,
      role: 'group',
      tabIndex: -1,
      onFocus: () => {
        focusInside.current = true
      },
      // 点下按钮后它会变成禁用，焦点没有去处（relatedTarget 为空），仍算在卡片里。
      onBlur: (event) => {
        const next = event.relatedTarget
        if (next instanceof Node && !event.currentTarget.contains(next)) focusInside.current = false
      },
      onKeyDown: (event) => {
        if (!matchesKeymap(event, 'approvalReject') || !isOwnKey(event)) return
        const reject =
          event.currentTarget.querySelector<HTMLButtonElement>('[data-approval-reject]')
        if (!reject || reject.disabled) return
        event.preventDefault()
        event.stopPropagation()
        reject.click()
      }
    },
    statusRef
  }
}

/** 牌堆里的 ← / →。返回是否处理了这次按键。 */
export function deckStep(event: React.KeyboardEvent<HTMLElement>): -1 | 1 | null {
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return null
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return null
  if (!isOwnKey(event)) return null
  if ((event.target as Element).closest('[role="radiogroup"], [role="listbox"], [role="menu"]')) {
    return null
  }
  return event.key === 'ArrowLeft' ? -1 : 1
}

/** 「批准」按钮上的误触保护。`visible` 变成 true 的那一刻算按钮出现。 */
export function useApproveGuard(visible: boolean): {
  guardProps: Pick<
    React.DOMAttributes<HTMLButtonElement>,
    'onFocus' | 'onBlur' | 'onKeyDown' | 'onKeyUp'
  >
  /** 双击的第二下会落在刚换上来的下一张卡上，这样的点击不算。 */
  isDeliberateClick: (event: React.MouseEvent) => boolean
} {
  const shownAt = useRef(0)
  const focusedAt = useRef(0)
  const spaceHeld = useRef(false)
  useLayoutEffect(() => {
    if (visible) shownAt.current = Date.now()
  }, [visible])

  const settled = (since: number): boolean => Date.now() - since >= APPROVE_ARM_MS
  return {
    guardProps: {
      onFocus: () => {
        focusedAt.current = Date.now()
        spaceHeld.current = false
      },
      onBlur: () => {
        spaceHeld.current = false
      },
      onKeyDown: (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        if (
          event.repeat ||
          isComposing(event) ||
          !settled(shownAt.current) ||
          !settled(focusedAt.current)
        ) {
          event.preventDefault()
          return
        }
        if (event.key === ' ') spaceHeld.current = true
      },
      // 空格在松开时才触发点击，按下那一刻必须也在这个按钮上。
      onKeyUp: (event) => {
        if (event.key !== ' ') return
        if (!spaceHeld.current) event.preventDefault()
        spaceHeld.current = false
      }
    },
    // detail 为 0 是键盘和读屏软件触发的，键盘的由上面把关。
    isDeliberateClick: (event) =>
      event.detail === 0 || (event.detail === 1 && settled(shownAt.current))
  }
}
