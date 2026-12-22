// 邮件详情里的按钮：ui/Button 加上这一页统一的两点——小号也用 13px 文字（都是中文）配 14px
// 图标，悬停或键盘聚焦时里面的图标播一次。

import { forwardRef, useState } from 'react'

import { AnimatedIconActiveProvider } from '@shared/components/icons'
import { Button, type ButtonProps } from '@shared/components/ui/button'
import { cn } from '@shared/lib/cn'

export const ActionButton = forwardRef<HTMLButtonElement, ButtonProps>(function ActionButton(
  {
    variant = 'ghost',
    size = 'sm',
    className,
    onPointerEnter,
    onPointerLeave,
    onFocus,
    onBlur,
    ...props
  },
  ref
) {
  const [iconActive, setIconActive] = useState(false)
  return (
    <AnimatedIconActiveProvider active={iconActive}>
      <Button
        ref={ref}
        type="button"
        variant={variant}
        size={size}
        className={cn('gap-1.5 text-aux', size === 'sm' && '[&_svg]:size-3.5', className)}
        onPointerEnter={(e) => {
          setIconActive(true)
          onPointerEnter?.(e)
        }}
        onPointerLeave={(e) => {
          setIconActive(false)
          onPointerLeave?.(e)
        }}
        onFocus={(e) => {
          setIconActive(true)
          onFocus?.(e)
        }}
        onBlur={(e) => {
          setIconActive(false)
          onBlur?.(e)
        }}
        {...props}
      />
    </AnimatedIconActiveProvider>
  )
})
