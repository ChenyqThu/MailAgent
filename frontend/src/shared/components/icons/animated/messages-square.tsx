// AnimateIcons · messages-square。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function MessagesSquareIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <motion.path
        d="M16 10a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 14.286V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"
        variants={{
          normal: { scale: 1 },
          animate: {
            scale: [1, 0.85, 1.08, 1],
            transition: {
              duration: 0.55,
              ease: ICON_EASE,
              times: [0, 0.35, 0.7, 1],
              delay: 0,
              type: 'tween' as const
            }
          }
        }}
        style={{ transformBox: 'view-box', originX: '9px', originY: '7px' }}
      />
      <motion.path
        d="M20 9a2 2 0 0 1 2 2v10.286a.71.71 0 0 1-1.212.502l-2.202-2.202A2 2 0 0 0 17.172 19H10a2 2 0 0 1-2-2v-1"
        variants={{
          normal: { scale: 1 },
          animate: {
            scale: [1, 0.85, 1.08, 1],
            transition: {
              duration: 0.55,
              ease: ICON_EASE,
              times: [0, 0.35, 0.7, 1],
              delay: 0.25,
              type: 'tween' as const
            }
          }
        }}
        style={{ transformBox: 'view-box', originX: '15px', originY: '14px' }}
      />
    </IconShell>
  )
}
