// AnimateIcons · plug。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function PlugIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <motion.path
        d="M12 22v-5"
        variants={{
          normal: { scaleY: 1 },
          animate: {
            scaleY: [1, 0.7, 1.1, 1],
            transition: {
              duration: 0.6,
              ease: ICON_EASE,
              times: [0, 0.35, 0.7, 1],
              type: 'tween' as const
            }
          }
        }}
        style={{ transformBox: 'view-box', originX: '12px', originY: '22px' }}
      />
      <motion.g
        variants={{
          normal: { y: 0 },
          animate: {
            y: [0, 1.5, -0.5, 0],
            transition: {
              duration: 0.6,
              ease: ICON_EASE,
              times: [0, 0.35, 0.7, 1],
              type: 'tween' as const
            }
          }
        }}
      >
        <path d="M15 8V2" />
        <path d="M17 8a1 1 0 0 1 1 1v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1z" />
        <path d="M9 8V2" />
      </motion.g>
    </IconShell>
  )
}
