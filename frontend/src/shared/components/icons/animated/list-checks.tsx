// AnimateIcons · list-checks。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react；补显式 transition/duration ×2。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function ListChecksIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <motion.path
        d="M13 5h8"
        variants={{
          normal: { scaleX: 1 },
          animate: {
            scaleX: [1, 0.55, 1],
            transition: { duration: 0.5, ease: ICON_EASE, delay: 0.05, type: 'tween' as const }
          }
        }}
        style={{ transformBox: 'view-box', originX: '13px', originY: '5px' }}
      />
      <motion.path
        d="M13 12h8"
        variants={{
          normal: { scaleX: 1 },
          animate: {
            scaleX: [1, 0.55, 1],
            transition: { duration: 0.5, ease: ICON_EASE, delay: 0.17, type: 'tween' as const }
          }
        }}
        style={{ transformBox: 'view-box', originX: '13px', originY: '12px' }}
      />
      <motion.path
        d="M13 19h8"
        variants={{
          normal: { scaleX: 1 },
          animate: {
            scaleX: [1, 0.55, 1],
            transition: { duration: 0.5, ease: ICON_EASE, delay: 0.29, type: 'tween' as const }
          }
        }}
        style={{ transformBox: 'view-box', originX: '13px', originY: '19px' }}
      />
      <motion.path
        d="m3 17 2 2 4-4"
        strokeDasharray="9"
        strokeDashoffset="0"
        variants={{
          normal: { strokeDashoffset: 0, opacity: 1 },
          animate: {
            strokeDashoffset: [9, 0],
            opacity: [0, 1],
            transition: {
              strokeDashoffset: {
                duration: 0.4,
                ease: ICON_EASE,
                delay: 0.25,
                type: 'tween' as const
              },
              opacity: { duration: 0.25, delay: 0.25, type: 'tween' as const, ease: ICON_EASE },
              type: 'tween' as const,
              duration: 0.4,
              ease: ICON_EASE
            }
          }
        }}
      />
      <motion.path
        d="m3 7 2 2 4-4"
        strokeDasharray="9"
        strokeDashoffset="0"
        variants={{
          normal: { strokeDashoffset: 0, opacity: 1 },
          animate: {
            strokeDashoffset: [9, 0],
            opacity: [0, 1],
            transition: {
              strokeDashoffset: {
                duration: 0.4,
                ease: ICON_EASE,
                delay: 0,
                type: 'tween' as const
              },
              opacity: { duration: 0.25, delay: 0, type: 'tween' as const, ease: ICON_EASE },
              type: 'tween' as const,
              duration: 0.4,
              ease: ICON_EASE
            }
          }
        }}
      />
    </IconShell>
  )
}
