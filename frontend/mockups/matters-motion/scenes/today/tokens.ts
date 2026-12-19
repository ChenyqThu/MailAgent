// 「今天」工作台的场景旋钮。时长、弹簧一律走核心令牌；这里只放组合页自己的节奏参数。
// ms 值都是 1× 速度下的值：页面时钟、演示脚本按实验台速度换算，慢放对它们同样生效。

import { defineKnobs } from '../../lab'

export const knobs = defineKnobs('today', {
  splitMs: {
    label: '拆解时长',
    default: 900,
    min: 300,
    max: 3000,
    step: 50,
    unit: 'ms',
    help: '快速添加提交后，助手把输入拆成任务的假装耗时（标记呼吸，写着「正在拆成任务」）。'
  },
  flipMs: {
    label: '跨区移动',
    default: 420,
    min: 160,
    max: 900,
    step: 20,
    unit: 'ms',
    help: '任务从快速添加移进「助手正在做」的时长（GSAP Flip，standard 曲线）；列表补位同一时长。'
  },
  leaveMs: {
    label: '行离场',
    default: 220,
    min: 80,
    max: 600,
    step: 20,
    unit: 'ms',
    help: '已解决的任务行淡出的时长；淡出完其余行再补位。'
  },
  resolvedLinger: {
    label: '已解决停留',
    default: 1400,
    min: 0,
    max: 5000,
    step: 100,
    unit: 'ms',
    help: '关闭一个任务后，行上「已解决」停留多久再离开列表。'
  },
  closeDelay: {
    label: '关闭卡延迟',
    default: 1800,
    min: 0,
    max: 6000,
    step: 100,
    unit: 'ms',
    help: '任务完成进入「待审阅」后，多久来一张「确认关闭」卡。留出时间先看产出。'
  },
  doneHold: {
    label: '顶部完成停留',
    default: 1600,
    min: 400,
    max: 6000,
    step: 100,
    unit: 'ms',
    help: '顶部助手标记显示「已完成」多久再回到当前状态。'
  },
  scrollMs: {
    label: '演示镜头移动',
    default: 520,
    min: 0,
    max: 1500,
    step: 20,
    unit: 'ms',
    help: '自动演示里页面滚到下一处的时长。减少动效时直接跳到位。'
  },
  typeMs: {
    label: '演示打字间隔',
    default: 70,
    min: 20,
    max: 200,
    step: 5,
    unit: 'ms',
    help: '自动演示往快速添加里写字时，每个字的间隔。'
  },
  pace: {
    label: '演示节拍',
    default: 1,
    min: 0.5,
    max: 2,
    step: 0.05,
    unit: '×',
    help: '演示里每一拍停留时长的倍数。大于 1 更从容，小于 1 更紧凑；不影响动画本身。'
  }
})
