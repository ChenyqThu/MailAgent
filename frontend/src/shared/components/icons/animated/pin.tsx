// AnimateIcons · pin。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react；补显式 transition/duration ×1。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function PinIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <motion.g
        variants={{
          normal: { y: 0, rotate: 0 },
          animate: {
            y: [0, 1, 0.3, 0],
            rotate: [0, -9, 7, -3, 0],
            transition: {
              y: {
                duration: 0.5,
                ease: ICON_EASE,
                times: [0, 0.3, 0.6, 1],
                type: 'tween' as const
              },
              rotate: { duration: 0.7, ease: ICON_EASE, type: 'tween' as const },
              type: 'tween' as const,
              duration: 0.4,
              ease: ICON_EASE
            }
          }
        }}
        style={{ transformBox: 'view-box', originX: '12px', originY: '22px' }}
      >
        <path d="M12 17v5" />
        <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
      </motion.g>
    </IconShell>
  )
}
