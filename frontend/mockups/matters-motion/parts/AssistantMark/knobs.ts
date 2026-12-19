// 助手标记的循环与细节旋钮。声明在部件里（标记在每个场景都会出现，改了处处生效），
// 由 scenes/mark/tokens.ts 重新导出，调参面板才能在「标记」一组里找到它们。
// ms 类的值都是 1× 速度下的值。

import { defineKnobs } from '../../lab'

export const markKnobs = defineKnobs(
  'mark',
  {
    spinPeriod: {
      label: '转动一周',
      default: 1200,
      min: 600,
      max: 3000,
      step: 50,
      unit: 'ms',
      help: '「执行中」那段弧绕标记转一圈的时间。越慢越不抢戏。'
    },
    breathePeriod: {
      label: '呼吸一轮',
      default: 3600,
      min: 1600,
      max: 7000,
      step: 100,
      unit: 'ms',
      help: '「查看中」环由淡到浓再回到淡的一轮时间。'
    },
    writePeriod: {
      label: '书写一行',
      default: 1700,
      min: 800,
      max: 3200,
      step: 50,
      unit: 'ms',
      help: '「写稿中」摆动一轮：几笔小幅横移，再回到行首。'
    },
    writeAmp: {
      label: '书写幅度',
      default: 3.5,
      min: 0,
      max: 8,
      step: 0.5,
      unit: '',
      help: '摆动的横向幅度，单位是标记边长的百分之几。16 px 下会被夹在 0.5 px 以上。'
    },
    popScale: {
      label: '圆点弹出过冲',
      default: 1.28,
      min: 1,
      max: 1.6,
      step: 0.02,
      unit: '×',
      help: '「等我」圆点出现时冲到的最大比例，之后落回 1 并保持静止。1 表示不弹。'
    },
    handoff: {
      label: '环收成点的交接',
      default: 90,
      min: 0,
      max: 300,
      step: 10,
      unit: 'ms',
      help: '环开始收拢后，多久点（或勾、警示、笔）才开始出现。越大越像先收完再出现。'
    },
    doneHold: {
      label: '完成停留',
      default: 1800,
      min: 600,
      max: 6000,
      step: 100,
      unit: 'ms',
      help: '勾画完之后停多久回到休息（只对开了 autoRest 的标记生效）。'
    }
  },
  { title: '助手标记部件', subtitle: '部件旋钮 · 所有场景里的标记都用' }
)
