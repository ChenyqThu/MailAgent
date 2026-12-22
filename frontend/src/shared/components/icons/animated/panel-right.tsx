// AnimateIcons · panel-right。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function PanelRightIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <motion.path
        d="M15 3v18"
        variants={{
          normal: { x: 0 },
          animate: {
            x: [0, 4, -1, 0],
            transition: {
              duration: 0.7,
              ease: ICON_EASE,
              times: [0, 0.45, 0.8, 1],
              type: 'tween' as const
            }
          }
        }}
      />
    </IconShell>
  )
}
