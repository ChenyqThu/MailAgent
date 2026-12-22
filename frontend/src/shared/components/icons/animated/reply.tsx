// AnimateIcons · reply。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function ReplyIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <motion.g
        variants={{
          normal: { x: 0 },
          animate: {
            x: [0, -2, 0.6, 0],
            transition: {
              duration: 0.6,
              ease: ICON_EASE,
              times: [0, 0.35, 0.7, 1],
              type: 'tween' as const
            }
          }
        }}
      >
        <path d="M20 18v-2a4 4 0 0 0-4-4H4" />
        <path d="m9 17-5-5 5-5" />
      </motion.g>
    </IconShell>
  )
}
