// AnimateIcons · list。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function ListIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <motion.path
        d="M3 5h.01"
        variants={{
          normal: { scale: 1 },
          animate: {
            scale: [1, 1.7, 1],
            transition: { duration: 0.4, ease: ICON_EASE, delay: 0, type: 'tween' as const }
          }
        }}
        style={{ transformBox: 'view-box', originX: '3px', originY: '5px' }}
      />
      <motion.path
        d="M3 12h.01"
        variants={{
          normal: { scale: 1 },
          animate: {
            scale: [1, 1.7, 1],
            transition: { duration: 0.4, ease: ICON_EASE, delay: 0.12, type: 'tween' as const }
          }
        }}
        style={{ transformBox: 'view-box', originX: '3px', originY: '12px' }}
      />
      <motion.path
        d="M3 19h.01"
        variants={{
          normal: { scale: 1 },
          animate: {
            scale: [1, 1.7, 1],
            transition: { duration: 0.4, ease: ICON_EASE, delay: 0.24, type: 'tween' as const }
          }
        }}
        style={{ transformBox: 'view-box', originX: '3px', originY: '19px' }}
      />
      <motion.path
        d="M8 5h13"
        variants={{
          normal: { scaleX: 1 },
          animate: {
            scaleX: [1, 0.55, 1],
            transition: { duration: 0.5, ease: ICON_EASE, delay: 0.05, type: 'tween' as const }
          }
        }}
        style={{ transformBox: 'view-box', originX: '8px', originY: '5px' }}
      />
      <motion.path
        d="M8 12h13"
        variants={{
          normal: { scaleX: 1 },
          animate: {
            scaleX: [1, 0.55, 1],
            transition: { duration: 0.5, ease: ICON_EASE, delay: 0.17, type: 'tween' as const }
          }
        }}
        style={{ transformBox: 'view-box', originX: '8px', originY: '12px' }}
      />
      <motion.path
        d="M8 19h13"
        variants={{
          normal: { scaleX: 1 },
          animate: {
            scaleX: [1, 0.55, 1],
            transition: { duration: 0.5, ease: ICON_EASE, delay: 0.29, type: 'tween' as const }
          }
        }}
        style={{ transformBox: 'view-box', originX: '8px', originY: '19px' }}
      />
    </IconShell>
  )
}
