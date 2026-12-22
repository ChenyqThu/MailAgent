// AnimateIcons · smartphone。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function SmartphoneIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <motion.g
        variants={{
          normal: { x: 0, rotate: 0 },
          animate: {
            x: [0, -1, 1, -0.5, 0],
            rotate: [0, -4, 4, -2, 0],
            transition: { duration: 0.6, ease: ICON_EASE, type: 'tween' as const }
          }
        }}
        style={{ transformBox: 'view-box', originX: '12px', originY: '12px' }}
      >
        <rect width="14" height="20" x="5" y="2" rx="2" ry="2" />
        <motion.path
          d="M12 18h.01"
          variants={{
            normal: { scale: 1 },
            animate: {
              scale: [1, 1.6, 0.9, 1],
              transition: {
                duration: 0.5,
                ease: ICON_EASE,
                times: [0, 0.35, 0.7, 1],
                type: 'tween' as const
              }
            }
          }}
          style={{ transformBox: 'view-box', originX: '12px', originY: '18px' }}
        />
      </motion.g>
    </IconShell>
  )
}
