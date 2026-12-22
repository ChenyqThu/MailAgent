// AnimateIcons · trash-2。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react；时长收敛 ×4。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function Trash2Icon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props} svgStyle={{ overflow: 'visible' }}>
      <motion.path
        d="M10 11v6"
        variants={{
          normal: { y: 0, opacity: 1 },
          animate: {
            y: [0, 5, 5, 0],
            opacity: [1, 0, 0, 1],
            transition: {
              duration: 0.6,
              times: [0, 0.35, 0.6, 1],
              ease: ICON_EASE,
              type: 'tween' as const
            }
          }
        }}
      />
      <motion.path
        d="M14 11v6"
        variants={{
          normal: { y: 0, opacity: 1 },
          animate: {
            y: [0, 5, 5, 0],
            opacity: [1, 0, 0, 1],
            transition: {
              duration: 0.6,
              times: [0, 0.35, 0.6, 1],
              ease: ICON_EASE,
              type: 'tween' as const
            }
          }
        }}
      />
      <motion.path
        d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"
        variants={{
          normal: { scaleY: 1, y: 0 },
          animate: {
            y: [0, 0, 1, 0],
            scaleY: [1, 1, 0.94, 1],
            transition: {
              duration: 0.6,
              times: [0, 0.55, 0.75, 1],
              ease: ICON_EASE,
              type: 'tween' as const
            }
          }
        }}
        style={{ transformBox: 'view-box', originX: '12px', originY: '22px' }}
      />
      <motion.g
        variants={{
          normal: { rotate: 0 },
          animate: {
            rotate: [0, -24, -24, 0],
            transition: {
              duration: 0.6,
              times: [0, 0.2, 0.55, 1],
              ease: ICON_EASE,
              type: 'tween' as const
            }
          }
        }}
        style={{ transformBox: 'view-box', originX: '3px', originY: '6px' }}
      >
        <motion.path d="M3 6h18" />
        <motion.path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      </motion.g>
    </IconShell>
  )
}
