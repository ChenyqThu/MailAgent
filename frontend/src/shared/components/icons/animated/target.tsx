// AnimateIcons · target。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function TargetIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <motion.circle
        cx="12"
        cy="12"
        r="10"
        variants={{
          normal: { scale: 1 },
          animate: {
            scale: [1, 1.08, 1],
            transition: { duration: 0.5, ease: ICON_EASE, delay: 0.2, type: 'tween' as const }
          }
        }}
        style={{ transformBox: 'view-box', originX: '12px', originY: '12px' }}
      />
      <motion.circle
        cx="12"
        cy="12"
        r="6"
        variants={{
          normal: { scale: 1 },
          animate: {
            scale: [1, 1.22, 1],
            transition: { duration: 0.5, ease: ICON_EASE, delay: 0.1, type: 'tween' as const }
          }
        }}
        style={{ transformBox: 'view-box', originX: '12px', originY: '12px' }}
      />
      <motion.circle
        cx="12"
        cy="12"
        r="2"
        variants={{
          normal: { scale: 1 },
          animate: {
            scale: [1, 1.7, 1],
            transition: { duration: 0.5, ease: ICON_EASE, delay: 0, type: 'tween' as const }
          }
        }}
        style={{ transformBox: 'view-box', originX: '12px', originY: '12px' }}
      />
    </IconShell>
  )
}
