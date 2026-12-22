// 第 5 行：撤销倒计时条。真实的撤销条（UndoTray），由一个只有一张对外卡的牌堆状态机驱动：
// 触发就是「发送」，卡片进入 5 秒的撤销窗口，条上有「5 秒后发送」和撤销按钮。
// 正常：底边有一条线性收短的进度条，数字每秒一跳。
// 减少动效：去掉进度条，数字倒计时和撤销按钮照旧。

import { useRef } from 'react'

import { DECK_TIMING_DEFAULTS } from '@shared/lib/motion-tokens'

import { useLabSequence } from '../../../lab'
import { DECK_CARDS, UndoTray, toDecisionModel, useDeck } from '../../deck/api'
import { type Bus, useBusEffect } from '../bus'

const CARD = DECK_CARDS.find((c) => c.id === 'dc-reply-lin')!

export function UndoDemo({ bus }: { bus: Bus }): React.JSX.Element {
  // 只用它的撤销条：牌堆本身不画
  const deck = useDeck({ cards: [CARD] })
  const seq = useLabSequence()
  const pendingSend = useRef<(() => void) | null>(null)
  useBusEffect(bus, () => {
    pendingSend.current?.()
    deck.reset([toDecisionModel(CARD)])
    // 刚换上来的牌要等过 frontGuardMs 状态机才接受发送；两个定时器走同一个时钟、时长相同，先排的先到
    pendingSend.current = seq.after(DECK_TIMING_DEFAULTS.frontGuardMs, () => {
      pendingSend.current = null
      deck.primary({ via: 'auto' })
    })
  })
  return (
    <div>
      <p className="mb-2 text-meta text-ink-fg-2">
        草稿：发给林若溪、抄送沈嘉禾的邮件。按右上角的按钮「发送」。
      </p>
      <UndoTray store={deck} density="compact" />
    </div>
  )
}
