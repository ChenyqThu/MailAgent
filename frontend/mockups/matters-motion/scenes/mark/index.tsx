// 助手标记场景（spec §8.2、§8.6）：状态矩阵、切换演练区、三处上下文、托盘图标。
// 标记本体是产品的共享组件 @shared/agent-activity，托盘图标在 parts/TrayGlyph；这里只做展示。

import { useMemo, useState } from 'react'

import type { AssistantState } from '@shared/agent-activity'

import { type SceneMeta } from '../../lab'
import { MenuBarContext, PageTop, TaskRows } from './Contexts'
import { Drill, type DemoState } from './Drill'
import { Matrix } from './Matrix'
import { LoopContext, type LoopOwner, Section } from './shared'
import { TraySection } from './TraySection'
import './mark-scene.css'

export const meta: SceneMeta = {
  id: 'mark',
  title: '助手标记',
  order: 40,
  summary: '八种状态、状态之间的变形过渡，以及它出现在页面顶部、任务行和菜单栏里的样子。',
  tokens: ['swap', 'morph'],
  stage: { width: 720, align: 'top' }
}

export default function MarkScene(): React.JSX.Element {
  const [owner, setOwner] = useState<LoopOwner>('drill')
  const [playRow, setPlayRow] = useState<AssistantState>('running')
  const [cur, setCur] = useState<AssistantState>('resting')
  const [detail, setDetail] = useState<string | undefined>(undefined)
  const [count, setCount] = useState(2)
  const [dnd, setDnd] = useState(false)

  const loop = useMemo(() => ({ owner, setOwner }), [owner])
  const demo: DemoState = { cur, detail, count, setCur, setDetail, setCount }

  return (
    <LoopContext.Provider value={loop}>
      <p className="mb-4 text-meta text-ink-fg-2">
        同一时刻全页只有一处在循环（光环、三个点、眨眼），其余停在静帧；点哪一块，循环就交给哪一块。
      </p>

      <Section
        id="matrix"
        title="状态矩阵"
        note="八种状态 × 四个尺寸。点一行让这一行动起来。"
      >
        <Matrix playRow={playRow} onPlayRow={setPlayRow} />
      </Section>

      <Section
        id="drill"
        title="切换演练"
        note="点任一状态，标记从当前状态过渡过去。身体、光环和三个点由头像自己变化；标记框不动。"
      >
        <Drill {...demo} />
      </Section>

      <Section id="ctx" title="上下文" note="三处都跟着上面的状态走。">
        <div className="space-y-3">
          <PageTop {...demo} />
          <TaskRows {...demo} />
          <MenuBarContext {...demo} dnd={dnd} onDnd={setDnd} />
        </div>
      </Section>

      <Section
        id="tray"
        title="托盘图标"
        note="单色三态，免打扰加月牙角标。深色和浅色菜单栏各一条，16、18、22 px。"
      >
        <TraySection />
      </Section>
    </LoopContext.Provider>
  )
}
