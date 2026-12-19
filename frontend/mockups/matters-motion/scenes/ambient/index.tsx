// 场景：环境表面（spec §6.6、§8.6）。
// App 不在前台时，助手通过托盘图标、托盘弹窗、迷你窗和系统通知出现。四个表面读同一条「需要我」队列：
// 在任一表面作答，其他表面同步更新。一件事怎样送达，由紧急程度和在场状态按送达表决定（rhythm/delivery.ts）。
//
//   在场状态 × 来事 → 通知横幅 / 托盘圆点或角标 / 迷你窗展开 / 先待着 / 不显示
//
// 共用状态在 hub.ts；各表面是 Desktop.tsx 里摆的几个组件。

import { useState } from 'react'

import { type SceneMeta, useFocusStage, useReplay } from '../../lab'
import { useDeck } from '../deck/api'
import { Controls, EventLog, Ledger } from './Controls'
import { Desktop } from './Desktop'
import { INITIAL_CARDS, useAmbientHub, useAmbientView } from './hooks'
import { TaskRunners } from './TaskRunners'

export const meta: SceneMeta = {
  id: 'ambient',
  title: '环境表面',
  order: 50,
  summary:
    'App 不在前台时，助手怎样出现：托盘图标、托盘弹窗、迷你窗、系统通知，读同一条队列，按送达表反应。',
  tokens: ['panel', 'swap', 'layout', 'press', 'arm', 'throw'],
  stage: { width: 720, align: 'top' }
}

export default function AmbientScene(): React.JSX.Element {
  const deck = useDeck({ cards: INITIAL_CARDS })
  const hub = useAmbientHub(deck)
  const view = useAmbientView(hub, deck)
  const focusStage = useFocusStage()
  const [epoch, setEpoch] = useState(0)

  // 调试与自动化：开发时可以在控制台里驱动同一套入口
  if (import.meta.env.DEV) {
    const w = window as unknown as { __ambient?: { hub: typeof hub; deck: typeof deck } }
    w.__ambient = { hub, deck }
  }

  useReplay(() => {
    hub.reset()
    setEpoch((n) => n + 1)
    focusStage()
  })

  return (
    <div className="am-scene min-w-0" data-ambient-scene="">
      <Controls hub={hub} view={view} />
      <Desktop key={epoch} hub={hub} deck={deck} view={view} />
      <p className="mt-2 text-micro leading-5 text-ink-fg-3">
        点菜单栏右侧的托盘图标展开托盘弹窗。托盘弹窗开着时不再另弹通知（人已经在看队列）。通知上的「打开」在真实
        App 里会唤起主窗口并定位到这张卡，这里用托盘弹窗代替。
      </p>
      <div className="mt-5 flex flex-wrap items-start gap-x-8 gap-y-5">
        <Ledger hub={hub} view={view} />
        <EventLog view={view} />
      </div>
      <TaskRunners hub={hub} specs={view.hub.taskSpecs} />
    </div>
  )
}
