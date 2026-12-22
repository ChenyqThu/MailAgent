// AnimateIcons · globe。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react；时长收敛 ×1。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function GlobeIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <circle cx="12" cy="12" r="10" />
      <motion.path
        d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"
        variants={{
          normal: { scaleX: 1 },
          animate: {
            scaleX: [1, -1, 1],
            transition: { duration: 0.6, ease: ICON_EASE, type: 'tween' as const }
          }
        }}
        style={{ transformBox: 'view-box', originX: '12px', originY: '12px' }}
      />
      <path d="M2 12h20" />
    </IconShell>
  )
}
