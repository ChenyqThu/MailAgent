// useExitingRows 里 `leaving` 的行：挂上来先保持原高度，下一帧开始收起。只包离开的行，留着的行
// 不被 overflow 裁剪，焦点框和行内提示照常显示。

import { useEffect, useState } from 'react'

import { CollapsibleRegion } from '@shared/components/ui/collapsible'

export function LeavingRow({ children }: { children: React.ReactNode }): React.ReactElement {
  const [expanded, setExpanded] = useState(true)
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setExpanded(false))
    return () => window.cancelAnimationFrame(frame)
  }, [])
  return (
    <div aria-hidden inert>
      <CollapsibleRegion expanded={expanded}>{children}</CollapsibleRegion>
    </div>
  )
}
