// 自绘弹窗的全屏遮罩。点遮罩本身才算「点外面」：从卡片里按下、拖到遮罩上松开（拖选文字时
// 常见）不算。关不关按 `dismiss` 的约定走，见 `@shared/lib/overlayDismiss`。
//
// 遮罩就是原来那个 `fixed inset-0` 的 div：层级、底色、布局、role、键盘处理照旧由调用方给。
// Esc、× 和取消按钮不归这里管。能用 Radix 的弹窗优先用 `DialogContent` 的 `dismiss`。

import * as React from 'react'

import { cn } from '@shared/lib/cn'
import {
  blocksOutsideDismiss,
  nudgeBlockedOverlay,
  type OverlayDismiss
} from '@shared/lib/overlayDismiss'

export interface OverlayScrimProps extends Omit<
  React.HTMLAttributes<HTMLDivElement>,
  'onClick' | 'onPointerDown'
> {
  /** 带输入框的浮层传 `{ dirty: 有没保存的改动 }`，纯展示的传 `'free'`。 */
  dismiss: OverlayDismiss
  /** 点外面并且允许关时调用。 */
  onDismiss: () => void
}

export const OverlayScrim = React.forwardRef<HTMLDivElement, OverlayScrimProps>(
  ({ dismiss, onDismiss, className, children, ...props }, ref) => {
    const pressedInside = React.useRef(false)
    return (
      <div
        ref={ref}
        className={cn('fixed inset-0', className)}
        {...props}
        onPointerDown={(event) => {
          pressedInside.current = event.target !== event.currentTarget
        }}
        onClick={(event) => {
          const outside = !pressedInside.current && event.target === event.currentTarget
          pressedInside.current = false
          if (!outside) return
          if (blocksOutsideDismiss(dismiss)) {
            nudgeBlockedOverlay(event.currentTarget.firstElementChild)
            if (typeof dismiss === 'object') dismiss.onBlocked?.()
            return
          }
          onDismiss()
        }}
      >
        {children}
      </div>
    )
  }
)
OverlayScrim.displayName = 'OverlayScrim'
