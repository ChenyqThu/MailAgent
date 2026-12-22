// @vitest-environment happy-dom
//
// 有环时身体不能碰到环：对 14 种形状，拿实际画出来的身体路径和环的几何数值比，不看缩放函数自己的说法。

import { SHAPES } from '@meowsora/bloub-core'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, test } from 'vitest'

import { AssistantMark } from '@shared/agent-activity/AssistantMark'
import { markBodyScale, markGeometry } from '@shared/agent-activity/mark-geometry'
import { bodyPlacement } from '@shared/bot-avatar/body'
import { BOT_AVATAR_SHAPES } from '@shared/bot-avatar/shapes'

afterEach(cleanup)

const SIZES = [22, 28, 32, 48, 56]

/** 画出来的身体离标记中心最远的距离（px） */
function drawnReach(size: number): number {
  const body = document.querySelector<HTMLElement>('[data-bot-body]')!
  const svg = body.querySelector('svg')!
  const [vx, , vw] = svg.getAttribute('viewBox')!.split(/[ ,]+/).map(Number)
  const unit = Number.parseFloat(body.style.width) / vw
  const scale = Number(/scale\(([\d.]+)\)/.exec(body.style.transform)?.[1] ?? 1)
  const [ox, oy] = body.style.transformOrigin.split(' ').map(Number.parseFloat)
  const left = Number.parseFloat(body.style.left)
  const top = Number.parseFloat(body.style.top)
  let reach = 0
  for (const path of svg.querySelectorAll('path')) {
    const numbers = (path.getAttribute('d') ?? '').match(/-?\d+(\.\d+)?/g)?.map(Number) ?? []
    if (numbers.length < 100) continue // 身体轮廓的点很多，眼睛的很少
    for (let i = 0; i + 1 < numbers.length; i += 2) {
      const x = left + ox + ((numbers[i] - vx) * unit - ox) * scale - size / 2
      const y = top + oy + ((numbers[i + 1] - vx) * unit - oy) * scale - size / 2
      reach = Math.max(reach, Math.hypot(x, y))
    }
  }
  return reach
}

describe('身体缩进环里', () => {
  test('形状词表都在素材里', () => {
    const known = SHAPES.map((s) => s.id as string)
    for (const shape of BOT_AVATAR_SHAPES) expect(known).toContain(shape)
  })

  test.each(BOT_AVATAR_SHAPES)('%s：每个有环的尺寸，身体和环的内沿之间都留有空隙', (shape) => {
    for (const size of SIZES) {
      for (const state of ['running', 'stuck'] as const) {
        render(<AssistantMark state={state} size={size} still look={{ shape, color: 'blue' }} />)
        const g = markGeometry(size)
        const reach = drawnReach(size)
        expect(reach, `${size} 没量到身体`).toBeGreaterThan(size * 0.3)
        expect(reach, `${size}`).toBeLessThan(g.ringR - g.ringWidth / 2)
        cleanup()
      }
    }
  })

  test('没有环的状态和小尺寸不缩', () => {
    expect(markBodyScale('checking', 'triangle', 32)).toBe(1)
    expect(markBodyScale('running', 'triangle', 20)).toBe(1)
    expect(markBodyScale('running', 'triangle', 32)).toBeLessThan(1)
  })

  test('视觉中心落在方框中心', () => {
    for (const shape of BOT_AVATAR_SHAPES) {
      const p = bodyPlacement(shape, 40)
      expect(p.left + p.originX).toBeCloseTo(20)
      expect(p.top + p.originY).toBeCloseTo(20)
    }
  })
})
