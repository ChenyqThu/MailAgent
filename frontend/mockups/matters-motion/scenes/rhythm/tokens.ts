// 「简报和节奏规则」场景自己的旋钮。时长类令牌（reveal、deal、panel、swap）仍在调参面板的令牌组里。

import { defineKnobs } from '../../lab'

export const knobs = defineKnobs('rhythm', {
  dailyBudget: {
    label: '每日打扰预算',
    default: 6,
    min: 1,
    max: 12,
    step: 1,
    unit: '',
    help: '送达表里每天主动通知的上限（规格默认 6 条）。超出的并入下一次简报。'
  },
  arrivalGap: {
    label: '新内容到来间隔',
    default: 900,
    min: 300,
    max: 3000,
    step: 100,
    unit: 'ms',
    help: '「不抢焦点」演示里，连续到来的两条新内容之间的间隔。'
  },
  listRise: {
    label: '列表项上移距离',
    default: 8,
    min: 0,
    max: 24,
    step: 1,
    unit: 'px',
    help: '「错开规则」演示里，每一行进入时从下方多远处升到原位。'
  }
})
