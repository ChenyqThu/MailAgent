// 场景旋钮的范例：图鉴自己的两个可调参数。调参面板会自动把它们收进「本场景旋钮」。

import { defineKnobs } from '../../lab'

export const knobs = defineKnobs('tokens', {
  dragThreshold: {
    label: '抛出阈值',
    default: 96,
    min: 40,
    max: 200,
    step: 4,
    unit: 'px',
    help: '「throw」演示里拖过这个距离松手才抛出，否则弹回。'
  },
  autoReplayDelay: {
    label: '改值后自动重播',
    default: 280,
    min: 0,
    max: 1200,
    step: 20,
    unit: 'ms',
    help: '滑杆停下多久后，用到这个令牌的演示自动重播一次。'
  }
})
