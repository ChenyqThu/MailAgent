// AnimateIcons · mail。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function MailIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <motion.path
        d="m22 7-8.991 5.727a2 2 0 0 1-2.009 0L2 7"
        variants={{
          normal: { scaleY: 1 },
          animate: {
            scaleY: [1, -0.8, -0.8, 1],
            transition: {
              duration: 0.8,
              ease: ICON_EASE,
              times: [0, 0.4, 0.65, 1],
              type: 'tween' as const
            }
          }
        }}
        style={{ transformBox: 'view-box', originX: '12px', originY: '7px' }}
      />
      <rect x="2" y="4" width="20" height="16" rx="2" />
    </IconShell>
  )
}
