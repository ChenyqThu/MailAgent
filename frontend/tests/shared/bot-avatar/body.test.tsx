import { SHAPES } from '@meowsora/bloub-core'
import { describe, expect, test } from 'vitest'

import { bodyPlacement, orbitScale } from '@shared/bot-avatar/body'
import { BOT_AVATAR_SHAPES } from '@shared/bot-avatar/shapes'

/** 素材光环离画布中心最远的横向距离（画布边长的几分之几）：1.393 个身体半径 */
const ORBIT_REACH = 139.3 / 316

describe('身体放进方框', () => {
  test('形状词表都在素材里', () => {
    const known = SHAPES.map((s) => s.id as string)
    for (const shape of BOT_AVATAR_SHAPES) expect(known).toContain(shape)
  })

  test.each(BOT_AVATAR_SHAPES)(
    '%s：28 号头像的光环每边最多伸出 7 px，碰不到 8 px 外的字',
    (shape) => {
      const { canvas, left } = bodyPlacement(shape, 28)
      const center = left + canvas / 2
      const reach = canvas * ORBIT_REACH * orbitScale(shape)
      expect(center + reach - 28).toBeLessThan(7)
      expect(reach - center).toBeLessThan(7)
    }
  )
})
