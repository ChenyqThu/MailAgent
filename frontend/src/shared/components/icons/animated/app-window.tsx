// AnimateIcons · app-window。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function AppWindowIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <motion.g
        variants={{
          normal: { scale: 1 },
          animate: {
            scale: [1, 0.93, 1.03, 1],
            transition: {
              duration: 0.6,
              ease: ICON_EASE,
              times: [0, 0.3, 0.7, 1],
              type: 'tween' as const
            }
          }
        }}
        style={{ transformBox: 'view-box', originX: '12px', originY: '12px' }}
      >
        <rect x="2" y="4" width="20" height="16" rx="2" />
        <path d="M2 8h20" />
        <motion.path
          d="M6 4v4"
          variants={{
            normal: { scaleY: 1 },
            animate: {
              scaleY: [1, 0.3, 1],
              transition: { duration: 0.4, ease: ICON_EASE, delay: 0.15, type: 'tween' as const }
            }
          }}
          style={{ transformBox: 'view-box', originX: '6px', originY: '6px' }}
        />
        <motion.path
          d="M10 4v4"
          variants={{
            normal: { scaleY: 1 },
            animate: {
              scaleY: [1, 0.3, 1],
              transition: { duration: 0.4, ease: ICON_EASE, delay: 0.25, type: 'tween' as const }
            }
          }}
          style={{ transformBox: 'view-box', originX: '10px', originY: '6px' }}
        />
      </motion.g>
    </IconShell>
  )
}
