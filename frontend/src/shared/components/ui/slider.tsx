// Sprint 18 — shadcn Slider primitive (Radix Slider).
//
// Geometry follows mockup-settings.html `.slider-*`:
//   track 4px high ink-fg-on-ink-4, thumb 16×16 white with 1px ink-border
//   outline + Level-1 drop shadow. Sprint 18 PR C hoists --slider-track-h /
//   --slider-thumb-size to :root.
//
// Thumb shadow uses `rgb(var(--ink-border))` — a CSS var reference, NOT a
// raw hex; DESIGN.md §14 #1 (no raw hex) is satisfied.

import * as React from 'react'
import * as SliderPrimitive from '@radix-ui/react-slider'

import { cn } from '@shared/lib/cn'

export const Slider = React.forwardRef<
  React.ElementRef<typeof SliderPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof SliderPrimitive.Root>
>(({ className, 'aria-label': label, 'aria-valuetext': valueText, ...props }, ref) => (
  <SliderPrimitive.Root
    ref={ref}
    className={cn('relative flex w-full touch-none select-none items-center', className)}
    {...props}
  >
    <SliderPrimitive.Track className="relative h-[4px] w-full grow overflow-hidden rounded-full bg-ink-4">
      <SliderPrimitive.Range className="absolute h-full bg-ink-fg" />
    </SliderPrimitive.Track>
    <SliderPrimitive.Thumb
      // 读屏念的是滑块本身（role="slider"），名称和取值文字要给它，不是外层。
      aria-label={label}
      aria-valuetext={valueText}
      className={cn(
        // 主题 v2 round 5: thumb 恒白 (--slider-thumb, macOS 系统滑块惯例)。
        // 此前 UI-PRIMITIVES-01 用 bg-accent-fg (暗色=近黑) 压 coral range
        // 的 AA, 但暗色下读成「黑色圆点」(用户反馈); 边缘辨识改由
        // ink-border ring (round 5 已提亮) + 投影承担。
        'block h-[16px] w-[16px] rounded-full bg-[rgb(var(--slider-thumb))]',
        'shadow-[0_0_0_1px_rgb(var(--ink-border)),0_2px_4px_rgba(0,0,0,0.25)]',
        'transition-transform duration-fast ease-standard',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
        'disabled:pointer-events-none disabled:opacity-50',
        'hover:scale-110'
      )}
    />
  </SliderPrimitive.Root>
))
Slider.displayName = SliderPrimitive.Root.displayName
