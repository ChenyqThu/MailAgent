// AnimateIcons · hash。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function HashIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <motion.line
        x1="4"
        x2="20"
        y1="9"
        y2="9"
        variants={{
          normal: { x: 0, y: 0 },
          animate: {
            x: [0, 1.5, -0.405, 0],
            y: [0, 0, 0, 0],
            transition: {
              duration: 0.5,
              ease: ICON_EASE,
              times: [0, 0.35, 0.7, 1],
              delay: 0,
              type: 'tween' as const
            }
          }
        }}
      />
      <motion.line
        x1="4"
        x2="20"
        y1="15"
        y2="15"
        variants={{
          normal: { x: 0, y: 0 },
          animate: {
            x: [0, -1.5, 0.405, 0],
            y: [0, 0, 0, 0],
            transition: {
              duration: 0.5,
              ease: ICON_EASE,
              times: [0, 0.35, 0.7, 1],
              delay: 0.07,
              type: 'tween' as const
            }
          }
        }}
      />
      <motion.line
        x1="10"
        x2="8"
        y1="3"
        y2="21"
        variants={{
          normal: { x: 0, y: 0 },
          animate: {
            x: [0, 0, 0, 0],
            y: [0, -1.5, 0.405, 0],
            transition: {
              duration: 0.5,
              ease: ICON_EASE,
              times: [0, 0.35, 0.7, 1],
              delay: 0.14,
              type: 'tween' as const
            }
          }
        }}
      />
      <motion.line
        x1="16"
        x2="14"
        y1="3"
        y2="21"
        variants={{
          normal: { x: 0, y: 0 },
          animate: {
            x: [0, 0, 0, 0],
            y: [0, 1.5, -0.405, 0],
            transition: {
              duration: 0.5,
              ease: ICON_EASE,
              times: [0, 0.35, 0.7, 1],
              delay: 0.21,
              type: 'tween' as const
            }
          }
        }}
      />
    </IconShell>
  )
}
