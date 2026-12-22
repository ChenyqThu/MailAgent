// AnimateIcons · filter。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function FilterIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <motion.path
        d="M10 20a1 1 0 0 0 .553.895l2 1A1 1 0 0 0 14 21v-7a2 2 0 0 1 .517-1.341L21.74 4.67A1 1 0 0 0 21 3H3a1 1 0 0 0-.742 1.67l7.225 7.989A2 2 0 0 1 10 14z"
        variants={{
          normal: { scaleX: 1, scaleY: 1 },
          animate: {
            scaleX: [1, 0.8, 1.06, 1],
            scaleY: [1, 1.06, 0.98, 1],
            transition: {
              duration: 0.6,
              ease: ICON_EASE,
              times: [0, 0.35, 0.7, 1],
              type: 'tween' as const
            }
          }
        }}
        style={{ transformBox: 'view-box', originX: '12px', originY: '12px' }}
      />
    </IconShell>
  )
}
