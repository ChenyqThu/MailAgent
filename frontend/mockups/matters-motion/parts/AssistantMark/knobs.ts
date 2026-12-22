// 助手标记的细节旋钮。声明在部件里（标记在每个场景都会出现，改了处处生效），
// 由 scenes/mark/tokens.ts 重新导出，调参面板才能在「标记」一组里找到它们。
// ms 类的值都是 1× 速度下的值。

import { defineKnobs } from '../../lab'

export const markKnobs = defineKnobs(
  'mark',
  {
    popScale: {
      label: '圆点弹出过冲',
      default: 1.28,
      min: 1,
      max: 1.6,
      step: 0.02,
      unit: '×',
      help: '「等我」圆点出现时冲到的最大比例，之后落回 1 并保持静止。1 表示不弹。'
    },
    doneHold: {
      label: '完成停留',
      default: 1800,
      min: 600,
      max: 6000,
      step: 100,
      unit: 'ms',
      help: '眨眼之后停多久回到休息（只对开了 autoRest 的标记生效）。'
    }
  },
  { title: '助手标记部件', subtitle: '部件旋钮 · 所有场景里的标记都用' }
)
