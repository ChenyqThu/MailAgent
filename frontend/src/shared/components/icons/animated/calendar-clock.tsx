// AnimateIcons · calendar-clock。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function CalendarClockIcon(props: AnimatedIconProps): React.ReactElement {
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
      <path d="M21 7.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.5" />
      <path d="M3 10h5" />
      <circle cx="16" cy="16" r="6" />
      <motion.path
        d="M16 14v2.2l1.6 1"
        variants={{
          normal: {
            rotate: 0,
            transition: { duration: 0, type: 'tween' as const, ease: ICON_EASE }
          },
          animate: {
            rotate: [0, 360],
            transition: { duration: 0.8, ease: ICON_EASE, type: 'tween' as const }
          }
        }}
        style={{ transformBox: 'view-box', originX: '16px', originY: '16px' }}
      />
    </IconShell>
  )
}
