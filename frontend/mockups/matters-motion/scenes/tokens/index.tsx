// 令牌图鉴：spec §8.8 的每个核心令牌一个条目。
// 这个场景同时是给后续场景作者看的范例：每个演示都只通过 useLabMotion() 取值，
// 覆盖 motion/react（弹簧、补间、layout、拖动）、GSAP（时间线、补间）、CSS 循环、定时器编排四种技术。

import { CORE_TOKEN_NAMES, type SceneMeta } from '../../lab'
import { TokenCard } from './TokenCard'
import { ArmDemo } from './demos/ArmDemo'
import { DealDemo } from './demos/DealDemo'
import { LayoutDemo } from './demos/LayoutDemo'
import { MorphDemo } from './demos/MorphDemo'
import { PanelDemo } from './demos/PanelDemo'
import { PressDemo } from './demos/PressDemo'
import { RevealDemo } from './demos/RevealDemo'
import { ShimmerDemo } from './demos/ShimmerDemo'
import { SwapDemo } from './demos/SwapDemo'
import { ThrowDemo } from './demos/ThrowDemo'
import { UndoDemo } from './demos/UndoDemo'
import { WashDemo } from './demos/WashDemo'
import './tokens-scene.css'

export const meta: SceneMeta = {
  id: 'tokens',
  title: '令牌图鉴',
  order: 80,
  summary: '每个核心动效令牌一个条目：当前值、最小演示、减少动效时的替代表现。',
  tokens: CORE_TOKEN_NAMES,
  stage: { width: 'fluid' }
}

export default function TokensScene(): React.JSX.Element {
  return (
    <div className="mx-auto max-w-[1180px]">
      <p className="mb-3 text-meta text-ink-fg-2">
        拖动调参面板的滑杆，用到那个令牌的演示会在停手后自动重播。可用按键：
        <kbd className="mx-1 font-mono text-ink-fg-1">←</kbd>
        <kbd className="mr-1 font-mono text-ink-fg-1">→</kbd>抛出卡片，
        <kbd className="mx-1 font-mono text-ink-fg-1">Z</kbd>撤销，
        <kbd className="mx-1 font-mono text-ink-fg-1">Esc</kbd>退出待确认（先点一下舞台）。
      </p>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(330px,1fr))] gap-3">
        <TokenCard
          name="press"
          tech="motion/react · 弹簧（按下缩放 + 其余压暗）"
          reducedNote="不缩放，只压暗其余选项"
          hint="可以亲手按住任一按钮"
        >
          {(k) => <PressDemo playKey={k} />}
        </TokenCard>
        <TokenCard
          name="swap"
          tech="motion/react · 弹簧 · AnimatePresence"
          reducedNote="原地 120 ms 淡入淡出，不位移"
        >
          {(k) => <SwapDemo playKey={k} />}
        </TokenCard>
        <TokenCard
          name="panel"
          tech="motion/react · 弹簧（进出场）"
          reducedNote="120 ms 淡入，不位移、不缩放"
        >
          {(k) => <PanelDemo playKey={k} />}
        </TokenCard>
        <TokenCard name="layout" tech="motion/react · layout 动画" reducedNote="直接到位">
          {(k) => <LayoutDemo playKey={k} />}
        </TokenCard>
        <TokenCard
          name="deal"
          tech="motion/react · layout 弹簧 + 错开延迟"
          reducedNote="全部一起 120 ms 淡入，不错开、不位移"
        >
          {(k) => <DealDemo playKey={k} />}
        </TokenCard>
        <TokenCard
          name="throw"
          tech="motion/react · 拖动 + EASE_OUT 补间（按速度反推时长）"
          reducedNote="120 ms 淡出，下一张 120 ms 淡入，不能拖"
          hint="拖动卡片，或按 ← →；动画中再按会直接跳到终态"
        >
          {(k) => <ThrowDemo playKey={k} />}
        </TokenCard>
        <TokenCard
          name="arm"
          tech="motion/react · standard 补间"
          reducedNote="直接切换，收件人一行照常出现"
          hint="点「发送」进入待确认，再点一次排队"
        >
          {(k) => <ArmDemo playKey={k} />}
        </TokenCard>
        <TokenCard
          name="morph"
          tech="motion/react · standard 补间 + CSS 转环"
          reducedNote="图标直接切换，环不转，写明「第 n / 3 步」"
        >
          {(k) => <MorphDemo playKey={k} />}
        </TokenCard>
        <TokenCard
          name="reveal"
          tech="GSAP · 时间线 stagger"
          reducedNote="一次显示"
          hint="显现途中点一下或按任意键：立即全部显示"
        >
          {(k) => <RevealDemo playKey={k} />}
        </TokenCard>
        <TokenCard
          name="shimmer"
          tech="共享 ShimmerText · 字形高光"
          reducedNote="文字静态加粗，环静止，写明「第 2 / 5 步」"
        >
          {() => <ShimmerDemo />}
        </TokenCard>
        <TokenCard
          name="undo"
          tech="CSS 一次性动画 + 定时器编排"
          reducedNote="保留数字倒计时，去掉进度条动画"
        >
          {(k) => <UndoDemo playKey={k} />}
        </TokenCard>
        <TokenCard
          name="wash"
          tech="GSAP · 补间"
          reducedNote="静态高亮，到时直接去掉；「助手更新」标注保留"
        >
          {(k) => <WashDemo playKey={k} />}
        </TokenCard>
      </div>
    </div>
  )
}
