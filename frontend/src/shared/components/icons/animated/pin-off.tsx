// AnimateIcons · pin-off。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react；补显式 transition/duration ×1。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function PinOffIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <motion.g
        variants={{
          normal: { rotate: 0, opacity: 1 },
          animate: {
            rotate: [0, -8, 6, -3, 0],
            opacity: [1, 0.45, 1],
            transition: {
              rotate: { duration: 0.6, ease: ICON_EASE, type: 'tween' as const },
              opacity: { duration: 0.7, ease: ICON_EASE, type: 'tween' as const },
              type: 'tween' as const,
              duration: 0.4,
              ease: ICON_EASE
            }
          }
        }}
        style={{ transformBox: 'view-box', originX: '12px', originY: '22px' }}
      >
        <path d="M12 17v5" />
        <path d="M15 9.34V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.89" />
        <path d="M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h11" />
      </motion.g>
      <motion.path
        d="m2 2 20 20"
        strokeDasharray="29 200"
        strokeDashoffset="0"
        variants={{
          normal: { strokeDashoffset: 0 },
          animate: {
            strokeDashoffset: [29, 0],
            transition: { duration: 0.45, ease: ICON_EASE, delay: 0.1, type: 'tween' as const }
          }
        }}
      />
    </IconShell>
  )
}
