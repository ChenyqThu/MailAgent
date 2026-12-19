// 「简报和节奏规则」：信息出现的先后。简报怎么读起来不累、很多东西同时变化时怎么不乱、新内容怎么不打断人。
// spec §6.4、§6.6、§8.7、§8.10。
//
// 可复用的组件和 hook 见 ./exports.ts（「今天」工作台直接从那里引）。

import { useLabMotion, type SceneMeta } from '../../lab'
import { BriefingSection } from './demos/BriefingSection'
import { CalmSection } from './demos/CalmSection'
import { CountSection } from './demos/CountSection'
import { DeliverySection } from './demos/DeliverySection'
import { StaggerSection } from './demos/StaggerSection'
import './rhythm.css'

export const meta: SceneMeta = {
  id: 'rhythm',
  title: '简报和节奏规则',
  order: 60,
  summary: '简报条与按段显现、列表错开、新内容不抢焦点、计数跳动、送达表。',
  tokens: ['reveal', 'panel', 'deal', 'swap', 'layout', 'press'],
  stage: { width: 720, align: 'top' }
}

const NAV: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'briefing', label: '简报条' },
  { id: 'stagger', label: '错开规则' },
  { id: 'calm', label: '不抢焦点' },
  { id: 'count', label: '计数跳动' },
  { id: 'delivery', label: '送达表' }
]

export default function RhythmScene(): React.JSX.Element {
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
            className="rh-focus h-6 rounded-full border border-ink-border/60 px-2.5 text-meta text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg dark:border-ink-border/40"
          >
            {n.label}
          </button>
        ))}
      </nav>
      <BriefingSection />
      <StaggerSection />
      <CalmSection />
      <CountSection />
      <DeliverySection />
    </div>
  )
}
