// AnimateIcons · mail-open（信纸从信封口落入）。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 手工套壳：信纸靠 <clipPath> 裁在信封口内，脚本不处理 <defs>。静止图形同 lucide-react，
// 信纸静止时 opacity 0。
import * as React from 'react'
import { motion, type Variants } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

const LETTER_VARIANTS: Variants = {
  normal: {
    y: 14,
    opacity: 0,
    transition: { type: 'tween' as const, duration: 0, ease: ICON_EASE }
  },
  animate: {
    y: [-9, 0, 14],
    opacity: [0, 1, 1],
    transition: {
      y: { type: 'tween' as const, duration: 0.8, times: [0, 0.4, 1], ease: ICON_EASE },
      opacity: { type: 'tween' as const, duration: 0.8, times: [0, 0.25, 1], ease: ICON_EASE }
    }
  }
}

export function MailOpenIcon(props: AnimatedIconProps): React.ReactElement {
  const clipId = React.useId()
  return (
    <IconShell {...props}>
      <defs>
        <clipPath id={clipId}>
          <path d="M-2 -20H26V10H22l-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 10H-2Z" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <motion.g variants={LETTER_VARIANTS}>
          <rect x="7" y="4" width="10" height="9.5" rx="1" />
          <path d="M9.5 7.3h5" />
          <path d="M9.5 10.3h3" />
        </motion.g>
      </g>
      <path d="M21.2 8.4c.5.38.8.97.8 1.6v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V10a2 2 0 0 1 .8-1.6l8-6a2 2 0 0 1 2.4 0l8 6Z" />
      <path d="m22 10-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 10" />
    </IconShell>
  )
}
