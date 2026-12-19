// 决策牌堆的场景旋钮。时长、弹簧一律走核心令牌（throw / layout / panel / press / swap / arm / undo），
// 这里只放牌堆自己的几何和节奏参数。ms 值都是 1× 速度下的值，用的时候过 m.ms()。

import { defineKnobs } from '../../lab'

export const knobs = defineKnobs('deck', {
  cardWidth: {
    label: '牌宽',
    default: 600,
    min: 520,
    max: 680,
    step: 4,
    unit: 'px',
    help: '完整密度下一张牌的宽度，对应「今天」页一栏（约 560 到 640）。'
  },
  cardHeight: {
    label: '牌高',
    default: 392,
    min: 320,
    max: 480,
    step: 4,
    unit: 'px',
    help: '完整密度下牌面固定高度。牌高固定，换牌时前牌的包围盒才不会跳。'
  },
  compactHeight: {
    label: '紧凑牌高',
    default: 216,
    min: 180,
    max: 300,
    step: 4,
    unit: 'px',
    help: '紧凑密度（托盘弹窗 368 px 宽、迷你窗展开）的牌面高度。'
  },
  peekOffset: {
    label: '露出偏移',
    default: 10,
    min: 0,
    max: 20,
    step: 1,
    unit: 'px',
    help: '后面每张牌比前一张下移多少，露出的就是这一条上沿。'
  },
  peekScale: {
    label: '露出缩小',
    default: 0.04,
    min: 0,
    max: 0.1,
    step: 0.005,
    unit: '×',
    help: '后面每张牌比前一张缩小多少（0.04 即 4%）。'
  },
  dragThreshold: {
    label: '拖动阈值',
    default: 120,
    min: 48,
    max: 240,
    step: 4,
    unit: 'px',
    help: '横向拖过这个距离松手才作答；没过就弹回。'
  },
  dragTilt: {
    label: '拖动倾斜',
    default: 4,
    min: 0,
    max: 12,
    step: 0.5,
    unit: '',
    help: '拖到阈值时牌面倾斜的角度（度）；抛出时按同一比例继续倾斜。'
  },
  throwTravel: {
    label: '抛出距离',
    default: 1.05,
    min: 0.5,
    max: 1.6,
    step: 0.05,
    unit: '×',
    help: '抛出时飞行的距离，按牌宽的倍数。途中同时淡出，所以不会在舞台边缘被硬切。'
  },
  armTimeout: {
    label: '待确认退回',
    default: 4000,
    min: 1500,
    max: 10000,
    step: 250,
    unit: 'ms',
    help: '进入「确认发送」后多久不操作就自动退回。'
  },
  rejudgeMs: {
    label: '重新判断时长',
    default: 1600,
    min: 400,
    max: 5000,
    step: 100,
    unit: 'ms',
    help: '过期卡点「让助手重新判断」后，假装助手重新看一遍的时长。'
  },
  batchGap: {
    label: '逐封发送间隔',
    default: 1400,
    min: 300,
    max: 4000,
    step: 100,
    unit: 'ms',
    help: '批量发送时相邻两封之间的间隔；这段时间里可以「停止其余」。'
  },
  settledLinger: {
    label: '结果停留',
    default: 2200,
    min: 600,
    max: 6000,
    step: 100,
    unit: 'ms',
    help: '「已发送」「已撤销」这类结果在撤销条位置停留多久再收起。'
  }
})
