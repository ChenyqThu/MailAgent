// 场景：减少动效对照（spec §8.10）。
// 把对照表做成活的：每一行左边是正常表现，右边是减少动效时的表现，两边是同一个真实组件
// 用 LabMotionScope 各渲染一份。一行一个按钮同时驱动两边。每行下面一句话写明去掉了什么、保留了什么。
// 原则：减少动效去掉的是运动，状态、计数、倒计时都在。

import { ArrowRightToLine, ChevronsRight, Play, RotateCcw, ShieldCheck, Shapes } from 'lucide-react'

import { type SceneMeta } from '../../lab'
import { MarkDemo } from './demos/MarkDemo'
import { MorphDemo } from './demos/MorphDemo'
import { RevealDemo } from './demos/RevealDemo'
import { ShimmerDemo } from './demos/ShimmerDemo'
import { ThrowDemo } from './demos/ThrowDemo'
import { UndoDemo } from './demos/UndoDemo'
import { Row } from './Row'

export const meta: SceneMeta = {
  id: 'reduced',
  title: '减少动效对照',
  order: 70,
  summary: '左边正常，右边减少动效，同一个真实组件各渲染一份，一个按钮同时驱动两边：去掉的是运动，状态、计数、倒计时都在。',
  tokens: ['throw', 'morph', 'reveal', 'shimmer', 'undo', 'swap'],
  stage: { width: 720, align: 'top' }
}

export default function ReducedScene(): React.JSX.Element {
  return (
    <div className="min-w-0 divide-y divide-ink-border/40" data-reduced-scene="">
      <p className="pb-4 text-meta leading-5 text-ink-fg-2">
        左边是正常表现，右边是减少动效时的表现。两边都不受顶栏「减少动效」开关影响，只跟随播放速度，
        所以 0.25× 慢放可以逐帧看两边的差别。每行右上角的按钮同时驱动两边。
      </p>

      <Row
        n={1}
        title="卡片抛出和升起"
        spec={{ normal: '抛出，下一张升起', reduced: '120 ms 淡出、淡入' }}
        trigger="作答前牌"
        triggerIcon={<ArrowRightToLine size={12} />}
        dropped="抛出的飞行、下一张的升起和牌面倾斜"
        kept="120 ms 淡出淡入，顶部「已处理 · 还剩」的计数照常更新，拖动牌面仍然可用"
        minHeight={296}
        render={(bus) => <ThrowDemo bus={bus} />}
      />

      <Row
        n={2}
        title="当前步骤流光"
        spec={{ normal: '说明文字有流光，环转动', reduced: '文字加粗，环静止，写明第几步' }}
        trigger="从头跑一遍"
        triggerIcon={<Play size={12} />}
        dropped="说明文字上的流光和转动的环"
        kept="当前步骤的说明加粗显示、环停在原位，旁边写明「第 n / N 步」，其余步骤的状态图标照常"
        minHeight={260}
        render={(bus, side) => <ShimmerDemo bus={bus} side={side} />}
      />

      <Row
        n={3}
        title="图标变形"
        spec={{ normal: '圆变环、环变勾', reduced: '直接切换' }}
        trigger="切到下一个状态"
        triggerIcon={<Shapes size={12} />}
        dropped="圆变环、环变勾、环收成点的 220 ms 过渡"
        kept="每个状态的图形和旁边的状态名，换状态时一步到位"
        minHeight={130}
        render={(bus) => <MorphDemo bus={bus} />}
      />

      <Row
        n={4}
        title="按段显现"
        spec={{ normal: '逐段上移淡入', reduced: '一次显示' }}
        trigger="重播"
        triggerIcon={<RotateCcw size={12} />}
        dropped="逐段上移淡入的先后"
        kept="全部文字一次显示，内容、顺序和分段都不变"
        minHeight={250}
        render={(bus) => <RevealDemo bus={bus} />}
      />

      <Row
        n={5}
        title="撤销倒计时条"
        spec={{ normal: '数字加进度条', reduced: '只保留数字' }}
        trigger="确认发送"
        triggerIcon={<ChevronsRight size={12} />}
        dropped="底边那条收短的进度条"
        kept="「5 秒后发送」的数字倒计时和撤销按钮，窗口期内撤销仍然什么都不会发出"
        minHeight={110}
        render={(bus) => <UndoDemo bus={bus} />}
      />

      <Row
        n={6}
        title="标记的呼吸、眨眼、转动"
        spec={{ normal: '当前这个在循环', reduced: '全部静止，靠形状区分' }}
        trigger="换下一个状态"
        triggerIcon={<ShieldCheck size={12} />}
        dropped="呼吸、眨眼、环的转动和圆点的弹出"
        kept="八种状态各自的形状（环、弧、笔、圆点、勾、虚线环、警示三角）和旁边的状态名、文案"
        minHeight={190}
        render={(bus) => <MarkDemo bus={bus} />}
      />
    </div>
  )
}
