// Sprint 11 user-feedback — lightweight hover tooltip.
//
// Native `title=` is unreliable in Electron `titleBarStyle: 'hiddenInset'`:
// some surfaces never fire the OS-level tooltip, others delay it past
// usefulness. This component owns its own hover state + an absolutely
// positioned chip so the tooltip appears the instant the cursor enters
// the wrapper. Cursor stays default (no question-mark) because we never
// set `cursor-help`.
//
// Multi-line `text` is rendered with `whitespace-pre-line` so callers can
// pass strings with `\n` for stacked detail (mockup §footer convention).
//
// 可点的元素不挂原生 title，统一用它：
//   <HoverTip text="归档" shortcut="archiveEmail">…</HoverTip>   说明 + 键位
//   <HoverTip shortcut="composeNew">…</HoverTip>                 按钮已有文字，只补键位
//   <HoverTip asChild text="…"><button className="w-full" /></HoverTip>
//     不包外层 span（包了会打乱 absolute / w-full / flex-1 / grid 的布局），事件和 aria 直接并到子元素上
// 要给禁用的按钮说明原因时，按钮用 aria-disabled 而不是 disabled：原生禁用的按钮收不到悬停和焦点。

import { Children, cloneElement, isValidElement, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { cn } from '@shared/lib/cn'
import { ariaKeyShortcuts, shortcutDisplay } from '@shared/lib/formatShortcut'
import type { ShortcutId } from '@shared/keymap'

import { Kbd } from './Kbd'

type HoverTipSide = 'top' | 'bottom' | 'left' | 'right'

interface HoverTipBaseProps {
  /** Defaults to `top`. `top/bottom` for footers/headers; `left/right` for
   *  list-row icon buttons where stacking above would overlap the row's
   *  primary content (e.g. ChatSidebar's delete-confirm pair). */
  side?: HoverTipSide
  /** Tailwind classes applied to the wrapper. */
  className?: string
  /** Opt-in: render the tooltip chip into `document.body` via `createPortal`
   *  with `position: fixed`, instead of as an inline absolutely-positioned
   *  child of the wrapper. Needed where an ancestor clips overflow or has a
   *  low z-context that would hide/clip the tip — e.g. the COLLAPSED left
   *  nav rail (Sidebar.tsx), whose narrow `<aside>` + `overflow-y-auto` body
   *  clips a `side="right"` chip and triggers a horizontal scrollbar. Default
   *  `false` keeps the legacy inline behaviour for all other call-sites. */
  portal?: boolean
  /** 不包外层 span：把悬停 / 焦点事件、aria-describedby、aria-keyshortcuts 并到唯一的子元素上，
   *  提示一律 portal 出去。子元素必须是能接这些属性并落到 DOM 上的元素（原生标签，或透传 props 的
   *  组件）。这个模式下 `className` 不生效。 */
  asChild?: boolean
  /** 多行的事实说明（日程块的标题 / 时间 / 地点）：放宽到 240px、左对齐、正常行距，
   *  并在悬停 400ms 后才出，免得鼠标划过一片块时满屏闪。 */
  multiline?: boolean
  /** 按下就收起，直到鼠标离开再进来：拖动的元素上提示会停在原位挡住落点。 */
  hideOnPointerDown?: boolean
  children: React.ReactNode
}

/** `text` 和 `shortcut` 至少给一个。只给 `shortcut` 时提示里只有键位；这条键位当前没接线
 *  （web 版让给浏览器的键）就不出提示。 */
type HoverTipProps = HoverTipBaseProps &
  (
    | {
        text: string
        /** Keymap id; its key is shown after the text in the platform's notation. */
        shortcut?: ShortcutId
      }
    | { text?: undefined; shortcut: ShortcutId }
  )

type TipHandlers = Pick<
  React.DOMAttributes<HTMLElement>,
  'onMouseEnter' | 'onMouseLeave' | 'onFocus' | 'onBlur' | 'onPointerDownCapture'
>
type ChildProps = TipHandlers & React.AriaAttributes

/** Pixel offset (matches the inline `mb/mt/mr/ml-1.5` = 6px) between the
 *  wrapper edge and the tooltip chip in portal mode. */
const PORTAL_GAP = 6

/** Compute a `position: fixed` placement from the wrapper's viewport rect for
 *  each side. `transform` re-centers / anchors the chip on the correct edge,
 *  mirroring the inline `SIDE_POSITION` centering semantics. */
function portalPlacement(
  side: HoverTipSide,
  rect: DOMRect
): { top: number; left: number; transform: string } {
  switch (side) {
    case 'right':
      return {
        top: rect.top + rect.height / 2,
        left: rect.right + PORTAL_GAP,
        transform: 'translateY(-50%)'
      }
    case 'left':
      return {
        top: rect.top + rect.height / 2,
        left: rect.left - PORTAL_GAP,
        transform: 'translate(-100%, -50%)'
      }
    case 'top':
      return {
        top: rect.top - PORTAL_GAP,
        left: rect.left + rect.width / 2,
        transform: 'translate(-50%, -100%)'
      }
    case 'bottom':
    default:
      return {
        top: rect.bottom + PORTAL_GAP,
        left: rect.left + rect.width / 2,
        transform: 'translateX(-50%)'
      }
  }
}

// 4-way positioning lookup. Centering axis swaps per side:
//   top/bottom: horizontally centered (left-1/2 -translate-x-1/2)
//   left/right: vertically centered (top-1/2 -translate-y-1/2)
// Margin offset stays at 1.5 (6px) for visual consistency.
const SIDE_POSITION: Record<HoverTipSide, string> = {
  top: 'left-1/2 -translate-x-1/2 bottom-full mb-1.5',
  bottom: 'left-1/2 -translate-x-1/2 top-full mt-1.5',
  left: 'top-1/2 -translate-y-1/2 right-full mr-1.5',
  right: 'top-1/2 -translate-y-1/2 left-full ml-1.5'
}

// Shared chip class string — identical look in both inline & portal modes;
// only the positioning differs (absolute+SIDE_POSITION vs fixed+computed).
const CHIP_CLASS = cn(
  // Sprint 13 user-feedback — width caps at 150px and wraps to multiple
  // lines for long verbs (e.g. zh-CN "归档 · 等待 Sprint 14 接 CLI" → 2
  // lines). `whitespace-pre-line` already honours explicit \n; `break-words`
  // forces wrap mid-word when zh-CN strings have no spaces. `w-max` lets
  // short labels stay single-line — only longs hit the 150px ceiling.
  'w-max max-w-[150px] whitespace-pre-line break-words text-center',
  // Size history: 9px (Sprint 13 r8) → 10px (task 06-08-chat r4) → text-micro
  // (11px, task 06-18 cleanup, user: "所有 hover 字号大一号"). 11px is the
  // text-micro CJK floor (DESIGN.md §14 #2). Deliberately NOT `font-mono` so
  // CJK glyphs stay legible at this size for glanceable hover labels.
  'text-micro leading-none text-ink-fg-2 px-1.5 py-1 rounded',
  // 投影走 `.glass-pop` 自带的 --pop-shadow：authored 的 `.glass-pop` 排在
  // `@tailwind utilities` 之后，同特异度源码序胜 —— 并挂 `shadow-[…]` 是死类（08-05 删）。
  'glass-pop pointer-events-none select-none'
)

/** `multiline`：盖掉上面的宽度、对齐和行距。 */
const MULTILINE_CLASS = 'max-w-[240px] text-left leading-snug'

const MULTILINE_DELAY_MS = 400

export function HoverTip({
  text,
  shortcut,
  side = 'top',
  className,
  portal = false,
  asChild = false,
  multiline = false,
  hideOnPointerDown = false,
  children
}: HoverTipProps): React.ReactElement {
  const [hover, setHover] = useState(false)
  // multiline：鼠标已经进来、还在等延迟的那个锚点。离开或按下就清掉，计时随之取消。
  const [waitingOn, setWaitingOn] = useState<Element | null>(null)
  const wrapperRef = useRef<HTMLSpanElement>(null)
  // hideOnPointerDown：按下之后到鼠标离开（或焦点离开）之前不再出。按下可聚焦的元素会紧跟一次 focus，不拦就又冒出来。
  const [pressed, setPressed] = useState(false)
  const tipId = useId()
  // Portal mode measures the anchor's viewport rect on enter and pins the
  // chip with `position: fixed`, so it escapes any clipping/scroll context.
  const [pos, setPos] = useState<{ top: number; left: number; transform: string } | null>(null)
  const floating = portal || asChild

  const keys = shortcut === undefined ? undefined : shortcutDisplay(shortcut)
  const hasText = text !== undefined && text !== ''
  const empty = !hasText && keys === undefined

  useEffect(() => {
    if (waitingOn === null) return
    const id = setTimeout(() => {
      if (floating) setPos(portalPlacement(side, waitingOn.getBoundingClientRect()))
      setHover(true)
      setWaitingOn(null)
    }, MULTILINE_DELAY_MS)
    return () => clearTimeout(id)
  }, [waitingOn, floating, side])

  const show = (anchor: Element | null): void => {
    if (pressed) return
    if (multiline && anchor) {
      setWaitingOn(anchor)
      return
    }
    if (floating && anchor) setPos(portalPlacement(side, anchor.getBoundingClientRect()))
    setHover(true)
  }
  const hide = (): void => {
    setWaitingOn(null)
    setHover(false)
  }
  const leave = (): void => {
    setPressed(false)
    hide()
  }
  // 捕获阶段：块里的手柄（改时长）自己拦了冒泡，按下照样要收起。
  const onPointerDownCapture = hideOnPointerDown
    ? (): void => {
        setPressed(true)
        hide()
      }
    : undefined
  const chipClass = cn(CHIP_CLASS, multiline && MULTILINE_CLASS)
  const content = (
    <>
      {text}
      {shortcut !== undefined && (
        <Kbd shortcut={shortcut} className={cn('align-middle', hasText && 'ml-1.5')} />
      )}
    </>
  )
  const chip =
    hover && !empty ? (
      floating ? (
        pos &&
        createPortal(
          <span
            id={tipId}
            role="tooltip"
            style={{
              position: 'fixed',
              top: pos.top,
              left: pos.left,
              transform: pos.transform,
              // 高于提示条（Toast 层 z-120）：提示条里的按钮挂悬停说明时，说明不能被提示条盖住。
              zIndex: 130
            }}
            className={chipClass}
          >
            {content}
          </span>,
          document.body
        )
      ) : (
        <span
          id={tipId}
          role="tooltip"
          className={cn('absolute z-50', SIDE_POSITION[side], chipClass)}
        >
          {content}
        </span>
      )
    ) : null

  if (asChild) {
    const child: unknown = Children.only(children)
    if (!isValidElement<ChildProps>(child)) return <>{children}</>
    const own = child.props
    const chain =
      <E extends React.SyntheticEvent<HTMLElement>>(
        mine: (evt: E) => void,
        theirs: ((evt: E) => void) | undefined
      ) =>
      (evt: E): void => {
        theirs?.(evt)
        mine(evt)
      }
    // 说明和按钮自己的名字一样时不再挂 describedby，读屏不会念两遍。
    const describes = hover && hasText && text !== own['aria-label']
    return (
      <>
        {cloneElement(child, {
          onMouseEnter: chain((evt) => show(evt.currentTarget), own.onMouseEnter),
          onMouseLeave: chain(leave, own.onMouseLeave),
          onFocus: chain((evt) => show(evt.currentTarget), own.onFocus),
          onBlur: chain(leave, own.onBlur),
          onPointerDownCapture: onPointerDownCapture
            ? chain(onPointerDownCapture, own.onPointerDownCapture)
            : own.onPointerDownCapture,
          'aria-describedby': describes ? tipId : own['aria-describedby'],
          'aria-keyshortcuts':
            own['aria-keyshortcuts'] ?? (keys === undefined ? undefined : ariaKeyShortcuts(keys))
        })}
        {chip}
      </>
    )
  }

  return (
    <span
      ref={wrapperRef}
      className={cn('relative inline-flex items-center', className)}
      onMouseEnter={() => show(wrapperRef.current)}
      onMouseLeave={leave}
      onFocus={() => show(wrapperRef.current)}
      onBlur={leave}
      onPointerDownCapture={onPointerDownCapture}
    >
      {children}
      {chip}
    </span>
  )
}
