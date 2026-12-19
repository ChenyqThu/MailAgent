// 「主对话：现在和改后」：把聊天侧现在的动效和改后的方案并排放，看同一段脚本在两边怎么走。
// 左栏「现在」尽量直接挂聊天侧的真实组件（真实的消息渲染，假的消息列表，不连后端），
// 挂不起来的才照抄 class，并在栏头标明。右栏「改后」用原型自己的部件拼，动效数值都取自 useLabMotion()。
// 依据：docs/plans/matters-assistant/chat-motion-audit.md 第 5 节。

import { useLabMotion, type SceneMeta } from '../../lab'
import { DeckSection } from './demos/DeckSection'
import { FlowSection } from './demos/FlowSection'
import { FoldSection } from './demos/FoldSection'
import { PresenceSection } from './demos/PresenceSection'
import { SlotSection } from './demos/SlotSection'
import { SuggestSection } from './demos/SuggestSection'
import './chat.css'

export const meta: SceneMeta = {
  id: 'chat',
  title: '主对话：现在和改后',
  order: 65,
  summary:
    '聊天侧现在的六处动效和改后方案并排：流光、工具卡状态槽、审批牌堆、回合头像行、时间线收起、跟进建议。',
  tokens: ['shimmer', 'morph', 'swap', 'layout', 'deal', 'reveal'],
  stage: { width: 'fluid', align: 'top' }
}

const NAV: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'flow', label: '流光' },
  { id: 'slot', label: '工具卡状态槽' },
  { id: 'deck', label: '审批牌堆' },
  { id: 'presence', label: '回合头像行' },
  { id: 'fold', label: '时间线收起' },
  { id: 'suggest', label: '跟进建议' }
]

export default function ChatScene(): React.JSX.Element {
  const m = useLabMotion()
  const go = (id: string): void => {
    document
      .querySelector(`[data-section="${id}"]`)
      ?.scrollIntoView({ block: 'start', behavior: m.reduced ? 'auto' : 'smooth' })
  }
  return (
    <div className="space-y-9">
      <nav aria-label="本场景的分节" className="-mt-1 flex flex-wrap gap-1.5">
        {NAV.map((n) => (
          <button
            key={n.id}
            type="button"
            onClick={() => go(n.id)}
            className="chat-focus h-6 rounded-full border border-ink-border/60 px-2.5 text-meta text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg dark:border-ink-border/40"
          >
            {n.label}
          </button>
        ))}
      </nav>
      <p className="text-meta leading-5 text-ink-fg-2">
        左栏的真实组件用的是系统的「减少动效」设置，不跟随外壳上的减少动效开关和播放速度；右栏跟随外壳。
        要看减少动效下左栏的样子，请在系统设置里打开它再刷新。
      </p>
      <FlowSection />
      <SlotSection />
      <DeckSection />
      <PresenceSection />
      <FoldSection />
      <SuggestSection />
    </div>
  )
}
