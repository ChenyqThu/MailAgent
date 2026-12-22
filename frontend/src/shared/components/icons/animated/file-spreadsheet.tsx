// AnimateIcons · file-spreadsheet。源 @animateicons/react（MIT，见 ./LICENSE-animateicons）。
// 🔴 由 scripts/vendor-animated-icons.mjs --from animateicons 生成，勿手改 —— 要改先改脚本再重跑。
// 改造：静态解析发布包后套 IconShell，静止图形同 lucide-react。
import * as React from 'react'
import { motion } from 'motion/react'

import { IconShell, ICON_EASE, type AnimatedIconProps } from '../AnimatedIcon'

export function FileSpreadsheetIcon(props: AnimatedIconProps): React.ReactElement {
  return (
    <IconShell {...props}>
      <motion.g
        variants={{
          normal: { scale: 1 },
          animate: {
            scale: [1, 1.08, 0.98, 1],
            transition: {
              duration: 0.6,
              ease: ICON_EASE,
              times: [0, 0.4, 0.75, 1],
              type: 'tween' as const
            }
          }
        }}
        style={{ transformBox: 'view-box', originX: '12px', originY: '12px' }}
      >
        <path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" />
        <path d="M14 2v5a1 1 0 0 0 1 1h5" />
        <motion.path
          d="M8 13h2"
          strokeDasharray="3"
          strokeDashoffset="0"
          variants={{
            normal: { strokeDashoffset: 0 },
            animate: {
              strokeDashoffset: [3, 0],
              transition: { duration: 0.3, ease: ICON_EASE, delay: 0, type: 'tween' as const }
            }
          }}
        />
        <motion.path
          d="M14 13h2"
          strokeDasharray="3"
          strokeDashoffset="0"
          variants={{
            normal: { strokeDashoffset: 0 },
            animate: {
              strokeDashoffset: [3, 0],
              transition: { duration: 0.3, ease: ICON_EASE, delay: 0.15, type: 'tween' as const }
            }
          }}
        />
        <motion.path
          d="M8 17h2"
          strokeDasharray="3"
          strokeDashoffset="0"
          variants={{
            normal: { strokeDashoffset: 0 },
            animate: {
              strokeDashoffset: [3, 0],
              transition: { duration: 0.3, ease: ICON_EASE, delay: 0.3, type: 'tween' as const }
            }
          }}
        />
        <motion.path
          d="M14 17h2"
          strokeDasharray="3"
          strokeDashoffset="0"
          variants={{
            normal: { strokeDashoffset: 0 },
            animate: {
              strokeDashoffset: [3, 0],
              transition: { duration: 0.3, ease: ICON_EASE, delay: 0.45, type: 'tween' as const }
            }
          }}
        />
      </motion.g>
    </IconShell>
  )
}
