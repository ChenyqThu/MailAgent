// AnimateIcons · lightbulb。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function LightbulbIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <motion.path
        d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"
        variants={{
          normal: { scale: 1 },
          animate: {
            scale: [1, 1.08, 0.97, 1],
            transition: {
              duration: 0.6,
              ease: ICON_EASE,
              times: [0, 0.35, 0.7, 1],
              type: 'tween' as const
            }
          }
        }}
        style={{ transformBox: 'view-box', originX: '12px', originY: '9px' }}
      />
      <motion.path
        d="M9 18h6"
        variants={{
          normal: { opacity: 1 },
          animate: {
            opacity: [1, 0.35, 1, 0.6, 1],
            transition: { duration: 0.7, ease: ICON_EASE, type: 'tween' as const }
          }
        }}
      />
      <path d="M10 22h4" />
    </IconShell>
  )
}
