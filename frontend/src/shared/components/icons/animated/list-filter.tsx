// AnimateIcons · list-filter。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function ListFilterIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <motion.path
        d="M2 5h20"
        variants={{
          normal: { scaleX: 1, opacity: 1 },
          animate: {
            scaleX: [1, 0.35, 1],
            opacity: [1, 0.6, 1],
            transition: { duration: 0.5, ease: ICON_EASE, delay: 0, type: 'tween' as const }
          }
        }}
        style={{ transformBox: 'view-box', originX: '12px', originY: '5px' }}
      />
      <motion.path
        d="M6 12h12"
        variants={{
          normal: { scaleX: 1, opacity: 1 },
          animate: {
            scaleX: [1, 0.35, 1],
            opacity: [1, 0.6, 1],
            transition: { duration: 0.5, ease: ICON_EASE, delay: 0.1, type: 'tween' as const }
          }
        }}
        style={{ transformBox: 'view-box', originX: '12px', originY: '12px' }}
      />
      <motion.path
        d="M9 19h6"
        variants={{
          normal: { scaleX: 1, opacity: 1 },
          animate: {
            scaleX: [1, 0.35, 1],
            opacity: [1, 0.6, 1],
            transition: { duration: 0.5, ease: ICON_EASE, delay: 0.2, type: 'tween' as const }
          }
        }}
        style={{ transformBox: 'view-box', originX: '12px', originY: '19px' }}
      />
    </IconShell>
  )
}
