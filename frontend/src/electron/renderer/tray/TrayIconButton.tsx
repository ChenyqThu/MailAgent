// 菜单栏小窗里的图标按钮：悬停提示和读屏名字用同一句。

import type * as React from 'react'

import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'

export function TrayIconButton({
  label,
  side = 'bottom',
  onClick,
  children
}: {
  label: string
  side?: 'top' | 'bottom'
  onClick(): void
  children: React.ReactNode
}): React.ReactElement {
  return (
    <HoverTip asChild side={side} text={label}>
      <Button
        variant="ghost"
        size="sm"
        aria-label={label}
        onClick={onClick}
        className="w-7 shrink-0 px-0 text-ink-fg-2"
      >
        {children}
      </Button>
    </HoverTip>
  )
}
