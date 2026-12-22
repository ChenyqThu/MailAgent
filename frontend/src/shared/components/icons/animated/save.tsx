// AnimateIcons · save。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function SaveIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" />
      <motion.path
        d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7"
        variants={{
          normal: { y: 0 },
          animate: {
            y: [0, -1, -0.2, 0],
            transition: {
              duration: 0.6,
              ease: ICON_EASE,
              times: [0, 0.35, 0.7, 1],
              type: 'tween' as const
            }
          }
        }}
      />
      <motion.path
        d="M7 3v4a1 1 0 0 0 1 1h7"
        variants={{
          normal: { x: 0 },
          animate: {
            x: [0, 2, -0.4, 0],
            transition: {
              duration: 0.6,
              ease: ICON_EASE,
              times: [0, 0.35, 0.7, 1],
              type: 'tween' as const
            }
          }
        }}
      />
    </IconShell>
  )
}
