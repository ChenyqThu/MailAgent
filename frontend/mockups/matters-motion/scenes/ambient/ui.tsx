// 环境表面场景里几处共用的小件。

import { cn } from '@shared/lib/cn'

/** 键帽 */
export function Kbd({
  children,
  className
}: {
  children: React.ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <kbd
      className={cn(
        'inline-grid h-[18px] min-w-[18px] place-items-center rounded-[5px] bg-ink-fg/[0.08] px-1 font-mono text-[10.5px] leading-none text-ink-fg-1',
        className
      )}
    >
      {children}
    </kbd>
  )
}

/** 桌面示意的几何：按 macOS 的真实尺寸摆（px） */
export const DESKTOP = {
  width: 720,
  height: 640,
  bar: 28,
  edge: 12
} as const

export const POPUP = { width: 368, height: 468 } as const
export const MINI = { width: 320, collapsed: 96 } as const
export const BANNER = { width: 344 } as const

/** 托盘图标中心距桌面右缘的距离：弹窗从这里展开 */
export const TRAY_FROM_RIGHT = 124

/** 全局快捷键的写法 */
export const HOTKEYS = {
  quick: ['⌃', '⌥', 'Space'],
  needs: ['⌃', '⌥', 'N']
} as const
