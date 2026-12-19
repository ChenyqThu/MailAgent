// 环境表面的场景旋钮。时长、弹簧一律走核心令牌（panel / swap / layout / press / arm），
// 这里只放送达和展示本身的参数。ms 值都是 1× 速度下的值，用的时候过 m.ms()。

import { defineKnobs } from '../../lab'

export const knobs = defineKnobs('ambient', {
  bannerHold: {
    label: '通知停留',
    default: 6000,
    min: 2000,
    max: 15000,
    step: 250,
    unit: 'ms',
    help: '系统通知出现后多久自动收起；鼠标停在上面时不收。'
  },
  bannerArm: {
    label: '通知触发的待确认停留',
    default: 8000,
    min: 3000,
    max: 20000,
    step: 500,
    unit: 'ms',
    help: '在通知上点对外动作的按钮后，卡片保持「待确认」多久再退回。比主窗口长：还要回到 App 里确认。'
  },
  budget: {
    label: '每日主动通知上限',
    default: 6,
    min: 1,
    max: 12,
    step: 1,
    unit: '',
    help: '送达表里「算一条主动通知」的消息超出这个数，就并入下一次简报（spec §6.6）。'
  },
  popupFrom: {
    label: '弹窗起始缩放',
    default: 0.9,
    min: 0.7,
    max: 1,
    step: 0.01,
    unit: '×',
    help: '从托盘图标展开时，弹窗从多大开始放大；收回时放大回这个比例。'
  }
})
