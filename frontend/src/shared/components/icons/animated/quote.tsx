// AnimateIcons · quote。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function QuoteIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <motion.path
        d="M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"
        variants={{
          normal: { scale: 1 },
          animate: {
            scale: [1, 1.2, 1],
            transition: { duration: 0.45, delay: 0, ease: ICON_EASE, type: 'tween' as const }
          }
        }}
        style={{ transformBox: 'view-box', originX: '6.5px', originY: '12px' }}
      />
      <motion.path
        d="M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"
        variants={{
          normal: { scale: 1 },
          animate: {
            scale: [1, 1.2, 1],
            transition: { duration: 0.45, delay: 0.15, ease: ICON_EASE, type: 'tween' as const }
          }
        }}
        style={{ transformBox: 'view-box', originX: '17.5px', originY: '12px' }}
      />
    </IconShell>
  )
}
