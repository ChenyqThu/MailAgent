// AnimateIcons · cloud。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function CloudIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <motion.path
        d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"
        variants={{
          normal: { x: 0 },
          animate: {
            x: [0, 1, -0.5, 0],
            transition: {
              duration: 0.7,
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
