// lucide · contact-round（通讯录）。照 users-round.tsx 骨架：头像和肩线描入，封面不动。
import * as React from 'react'
import { motion, type Variants } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

const HEAD: Variants = {
  normal: { pathLength: 1, pathOffset: 0, scale: 1 },
  animate: {
    pathLength: [0, 1],
    pathOffset: [1, 0],
    scale: [0.5, 1],
    transition: { type: 'tween' as const, duration: 0.5, ease: ICON_EASE }
  }
}
const BODY: Variants = {
  normal: { pathLength: 1, opacity: 1, pathOffset: 0 },
  animate: {
    pathLength: [0, 1],
    opacity: [0, 1],
    pathOffset: [1, 0],
    transition: { type: 'tween' as const, duration: 0.5, ease: ICON_EASE, delay: 0.1 }
  }
}

export function ContactRoundIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <path d="M16 2v2" />
      <motion.path variants={BODY} d="M17.915 22a6 6 0 0 0-12 0" />
      <path d="M8 2v2" />
      <motion.circle variants={HEAD} cx="12" cy="12" r="4" />
      <rect x="3" y="4" width="18" height="18" rx="2" />
    </IconShell>
  )
}
