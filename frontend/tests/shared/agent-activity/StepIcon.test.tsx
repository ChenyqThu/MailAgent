// @vitest-environment happy-dom
//
// 步骤图标：七种状态，循环和过渡的时长由动效环境换算后经内联变量交给样式。

import { afterEach, describe, expect, test } from 'vitest'
import { cleanup, render } from '@testing-library/react'

import { SharedMotionContext, defaultMotionEnv } from '@shared/agent-activity/motion-env'
import { StepIcon } from '@shared/agent-activity/StepIcon'
import type { SharedMotionEnv, StepIconState } from '@shared/agent-activity/types'
import { MOTION_CURVES, MOTION_TOKENS, STEP_ICON_MOTION } from '@shared/lib/motion-tokens'

afterEach(cleanup)

const STATES: StepIconState[] = ['todo', 'running', 'stuck', 'done', 'waiting', 'stopped', 'failed']

function renderIcon(
  state: StepIconState,
  env: SharedMotionEnv = defaultMotionEnv(false)
): SVGElement {
  const { container } = render(
    <SharedMotionContext.Provider value={env}>
      <StepIcon state={state} />
    </SharedMotionContext.Provider>
  )
  return container.querySelector('svg')!
}

describe('StepIcon', () => {
  test.each(STATES)('%s：data-state，装饰性图标不进无障碍树', (state) => {
    const svg = renderIcon(state)
    expect(svg.getAttribute('data-state')).toBe(state)
    expect(svg.getAttribute('aria-hidden')).toBe('true')
    expect(svg.querySelector('.aa-si-body')).not.toBeNull()
    expect(svg.querySelector('.aa-si-arc')).not.toBeNull()
    expect(svg.querySelector('.aa-si-check')).not.toBeNull()
  })

  test('过渡和转动的时长来自环境，慢放时变长', () => {
    const svg = renderIcon('running', { ...defaultMotionEnv(false), speed: 0.5 })
    expect(svg.style.getPropertyValue('--aa-si-dur')).toBe(`${MOTION_TOKENS.morph.duration * 2}ms`)
    expect(svg.style.getPropertyValue('--aa-si-spin')).toBe(`${STEP_ICON_MOTION.spinPeriod * 2}ms`)
    expect(svg.style.getPropertyValue('--aa-si-ease')).toBe(MOTION_CURVES.standard.css)
  })

  test('旋钮和令牌被环境改写后跟着变', () => {
    const base = defaultMotionEnv(false)
    const svg = renderIcon('running', {
      ...base,
      stepIcon: { spinPeriod: 700 },
      tokens: { ...base.tokens, morph: { duration: 300 } }
    })
    expect(svg.style.getPropertyValue('--aa-si-dur')).toBe('300ms')
    expect(svg.style.getPropertyValue('--aa-si-spin')).toBe('700ms')
  })

  test('减少动效：data-reduced 为真，样式据此关掉转动和过渡', () => {
    expect(renderIcon('running', defaultMotionEnv(true)).getAttribute('data-reduced')).toBe('true')
    expect(renderIcon('running').getAttribute('data-reduced')).toBe('false')
  })
})
