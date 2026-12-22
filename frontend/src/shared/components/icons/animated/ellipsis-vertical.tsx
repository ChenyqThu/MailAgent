// AnimateIcons · ellipsis-vertical。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function EllipsisVerticalIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <motion.circle
        cx="12"
        cy="5"
        r="1"
        variants={{
          normal: { x: 0 },
          animate: {
            x: [0, -3, 0],
            transition: { duration: 0.55, delay: 0, ease: ICON_EASE, type: 'tween' as const }
          }
        }}
      />
      <motion.circle
        cx="12"
        cy="12"
        r="1"
        variants={{
          normal: { x: 0 },
          animate: {
            x: [0, -3, 0],
            transition: { duration: 0.55, delay: 0.12, ease: ICON_EASE, type: 'tween' as const }
          }
        }}
      />
      <motion.circle
        cx="12"
        cy="19"
        r="1"
        variants={{
          normal: { x: 0 },
          animate: {
            x: [0, -3, 0],
            transition: { duration: 0.55, delay: 0.24, ease: ICON_EASE, type: 'tween' as const }
          }
        }}
      />
    </IconShell>
  )
}
