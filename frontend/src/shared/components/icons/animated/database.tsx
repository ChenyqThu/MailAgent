// AnimateIcons · database。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react；补显式 transition/duration ×1。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function DatabaseIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <motion.ellipse
        cx="12"
        cy="5"
        rx="4"
        ry="1.3"
        variants={{
          normal: { y: 0, opacity: 0 },
          animate: {
            y: [-11, 0, 0.6, 0],
            opacity: [0, 1, 1, 0, 0],
            transition: {
              y: {
                duration: 0.8,
                times: [0, 0.4, 0.5, 1],
                ease: ICON_EASE,
                type: 'tween' as const
              },
              opacity: {
                duration: 0.8,
                times: [0, 0.1, 0.4, 0.5, 1],
                ease: ICON_EASE,
                type: 'tween' as const
              },
              type: 'tween' as const,
              duration: 0.4,
              ease: ICON_EASE
            }
          }
        }}
      />
      <motion.ellipse
        cx="12"
        cy="5"
        rx="9"
        ry="3"
        variants={{
          normal: { y: 0 },
          animate: {
            y: [0, 0, 1, -0.3, 0],
            transition: {
              duration: 0.8,
              ease: ICON_EASE,
              times: [0, 0.4, 0.58, 0.8, 1],
              type: 'tween' as const
            }
          }
        }}
      />
      <motion.g
        variants={{
          normal: { scaleY: 1 },
          animate: {
            scaleY: [1, 1, 0.96, 1.01, 1],
            transition: {
              duration: 0.8,
              ease: ICON_EASE,
              times: [0, 0.4, 0.6, 0.82, 1],
              type: 'tween' as const
            }
          }
        }}
        style={{ transformBox: 'view-box', originX: '12px', originY: '22px' }}
      >
        <path d="M3 5V19A9 3 0 0 0 21 19V5" />
      </motion.g>
      <motion.path
        d="M3 12A9 3 0 0 0 21 12"
        variants={{
          normal: { y: 0 },
          animate: {
            y: [0, 0, 1.4, -0.35, 0],
            transition: {
              duration: 0.8,
              ease: ICON_EASE,
              times: [0, 0.45, 0.63, 0.84, 1],
              type: 'tween' as const
            }
          }
        }}
      />
    </IconShell>
  )
}
