// 运行可视化场景自己的旋钮（令牌之外的参数）。数值都是 1× 速度下的毫秒，用的时候过引擎或 m.ms()。

import { defineKnobs } from '../../lab'

export const knobs = defineKnobs('run', {
  focusDwell: {
    label: '流光最短停留',
    default: 900,
    min: 0,
    max: 3000,
    step: 50,
    unit: 'ms',
    help: '并行时，流光在一步上至少停留多久才跟到另一步的最新输出；那一步结束或停下时立即换。'
  },
  toolMin: {
    label: '工具行最短显示',
    default: 400,
    min: 0,
    max: 1500,
    step: 50,
    unit: 'ms',
    help: '每个工具调用至少显示这么久；跑得更快的会被推迟结束。改了从下一次「开始」生效。'
  },
  doneHold: {
    label: '完成勾停留',
    default: 2400,
    min: 0,
    max: 8000,
    step: 100,
    unit: 'ms',
    help: '全部完成后，助手标记显示勾多久，再回到休息。'
  },
  outputLead: {
    label: '产出卡片提前量',
    default: 80,
    min: 0,
    max: 600,
    step: 20,
    unit: 'ms',
    help: '摘要一行出现后，第一张产出卡片再等多久才出场（之后按发牌错开间隔依次出）。'
  }
})
