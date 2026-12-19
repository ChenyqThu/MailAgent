// 「标记」场景的旋钮。标记自己的循环与细节旋钮声明在 parts/AssistantMark/knobs.ts
// （任何场景里的标记都吃这些值），这里重新导出让调参面板收进「标记」一组；
// 场景自己的旋钮（演练的节拍）写在下面。

import { defineKnobs } from '../../lab'

export { markKnobs } from '../../parts/AssistantMark/knobs'

export const sceneKnobs = defineKnobs('mark', {
  flowHold: {
    label: '真实流程每步停留',
    default: 2000,
    min: 600,
    max: 5000,
    step: 100,
    unit: 'ms',
    help: '「按真实流程走一遍」里，每个状态停多久再切下一个。'
  }
})
