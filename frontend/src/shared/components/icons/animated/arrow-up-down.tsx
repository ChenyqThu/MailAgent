// AnimateIcons · arrow-up-down。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function ArrowUpDownIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <motion.path
        d="m21 16-4 4-4-4"
        variants={{
          normal: { y: 0 },
          animate: {
            y: [0, 3, 0],
            transition: {
              duration: 0.6,
              times: [0, 0.5, 1],
              ease: ICON_EASE,
              type: 'tween' as const
            }
          }
        }}
      />
      <motion.path
        d="M17 20V4"
        variants={{
          normal: { y: 0 },
          animate: {
            y: [0, 3, 0],
            transition: {
              duration: 0.6,
              times: [0, 0.5, 1],
              ease: ICON_EASE,
              type: 'tween' as const
            }
          }
        }}
      />
      <motion.path
        d="m3 8 4-4 4 4"
        variants={{
          normal: { y: 0 },
          animate: {
            y: [0, -3, 0],
            transition: {
              duration: 0.6,
              times: [0, 0.5, 1],
              ease: ICON_EASE,
              type: 'tween' as const
            }
          }
        }}
      />
      <motion.path
        d="M7 4v16"
        variants={{
          normal: { y: 0 },
          animate: {
            y: [0, -3, 0],
            transition: {
              duration: 0.6,
              times: [0, 0.5, 1],
              ease: ICON_EASE,
              type: 'tween' as const
            }
          }
        }}
      />
    </IconShell>
  )
}
