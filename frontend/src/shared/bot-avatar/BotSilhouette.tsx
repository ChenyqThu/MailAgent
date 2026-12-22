import { CANVAS, silhouettePath } from './body'
import type { BotShape } from './shapes'

/** 毛绒款的占位：同形状、同颜色的纯色剪影，铺满画布 */
export function BotSilhouette({
  shape,
  color
}: {
  shape: BotShape
  color: string
}): React.JSX.Element {
  return (
    <svg
      viewBox={`${-CANVAS / 2} ${-CANVAS / 2} ${CANVAS} ${CANVAS}`}
      className="absolute inset-0 h-full w-full"
      data-bot-silhouette=""
    >
      <path d={silhouettePath(shape)} fill={color} />
    </svg>
  )
}
