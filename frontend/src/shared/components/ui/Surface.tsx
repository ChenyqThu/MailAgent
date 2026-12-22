// 内容板上的一块分组：浅灰底、大圆角，不描边。只用一层；放进另一块里时底色和内边距自动去掉。
// 圆角和内边距的关系：贴着内边放的控件用 8px 圆角，和外面的 12px 同心。

import { forwardRef, type HTMLAttributes } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '@shared/lib/cn'

const surfaceVariants = cva(
  cn(
    'rounded-[var(--r-card)] bg-[var(--surface-card)]',
    // 按 DOM 判断，不用 React context：弹窗和菜单会 portal 到别处，它们里面的不算嵌套。
    '[[data-ui=surface]_&]:rounded-none [[data-ui=surface]_&]:bg-transparent [[data-ui=surface]_&]:p-0'
  ),
  {
    variants: {
      /** none：里面是一组 ListRow 或设置行，留白由行自己带。 */
      padding: { default: 'px-4 py-3.5', none: 'overflow-hidden' }
    },
    defaultVariants: { padding: 'default' }
  }
)

export interface SurfaceProps
  extends HTMLAttributes<HTMLDivElement>, VariantProps<typeof surfaceVariants> {}

export const Surface = forwardRef<HTMLDivElement, SurfaceProps>(function Surface(
  { padding, className, ...props },
  ref
) {
  return (
    <div
      ref={ref}
      data-ui="surface"
      className={cn(surfaceVariants({ padding }), className)}
      {...props}
    />
  )
})
