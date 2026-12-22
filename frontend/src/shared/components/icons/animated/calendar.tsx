// AnimateIcons · calendar。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function CalendarIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <motion.path
        d="M8 2v4"
        variants={{
          normal: { y: 0 },
          animate: {
            y: [0, 1.6, -0.3, 0],
            transition: {
              duration: 0.6,
              ease: ICON_EASE,
              times: [0, 0.4, 0.75, 1],
              type: 'tween' as const
            }
          }
        }}
      />
      <motion.path
        d="M16 2v4"
        variants={{
          normal: { y: 0 },
          animate: {
            y: [0, 1.6, -0.3, 0],
            transition: {
              duration: 0.6,
              ease: ICON_EASE,
              times: [0, 0.4, 0.75, 1],
              type: 'tween' as const
            }
          }
        }}
      />
      <motion.g
        variants={{
          normal: { scaleY: 1 },
          animate: {
            scaleY: [1, 1, 0.96, 1],
            transition: {
              duration: 0.6,
              ease: ICON_EASE,
              times: [0, 0.4, 0.65, 1],
              type: 'tween' as const
            }
          }
        }}
        style={{ transformBox: 'view-box', originX: '12px', originY: '22px' }}
      >
        <rect x="3" y="4" width="18" height="18" rx="2" />
        <path d="M3 10h18" />
      </motion.g>
    </IconShell>
  )
}
