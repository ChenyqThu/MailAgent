// 顶栏最右的「问 AI」。点击动作在 assistant/modal/askAi（和 ⌘J、Mac 菜单同一个）。
//
// 助手的状态也在这里：有事等用户决定时画点、名称带件数；没有时，正在执行的状态进提示和
// 读屏名称。事项功能关着时两样都不出现。

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { toggleAskAi, useOnChatPage } from '@shared/assistant/modal/askAi'
import { AnimatedIconActiveProvider, SparklesIcon } from '@shared/components/icons'
import { useMattersEnabled, useRunningItemDispatches } from '@shared/components/matters/hooks'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useDecisionQueue } from '@shared/decisions/useDecisionQueue'
import { useAIChatPanel } from '@shared/state/ai-chat-panel'

/** 和「今日」页同一个查询键，共用缓存。 */
const ALL_DECISIONS = {}

export function AskAiButton(): React.ReactElement {
  const { t } = useTranslation()
  const mattersEnabled = useMattersEnabled()
  const decisions = useDecisionQueue(ALL_DECISIONS, 'today', mattersEnabled)
  // query-optional: 只决定提示里写不写「正在执行」，读不到就不写
  const running = useRunningItemDispatches(mattersEnabled)
  const panelVisible = useAIChatPanel((s) => s.visible)
  const onChatPage = useOnChatPage()
  const [iconActive, setIconActive] = useState(false)

  const waiting = mattersEnabled ? decisions.cards.length : 0
  const working = mattersEnabled && (running.data?.items.length ?? 0) > 0
  const label =
    waiting > 0
      ? t('titleBar.askAi.waiting', { count: waiting })
      : working
        ? t('titleBar.askAi.running')
        : t('titleBar.askAi.label')

  return (
    <HoverTip asChild side="bottom" text={label} shortcut="openAiPanel">
      <button
        type="button"
        className="topbar-btn"
        onClick={toggleAskAi}
        onPointerEnter={() => setIconActive(true)}
        onPointerLeave={() => setIconActive(false)}
        aria-label={label}
        aria-pressed={panelVisible && !onChatPage}
        data-ask-ai=""
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        <AnimatedIconActiveProvider active={iconActive}>
          <SparklesIcon size={16} />
        </AnimatedIconActiveProvider>
        {waiting > 0 && <span className="topbar-dot" aria-hidden="true" />}
      </button>
    </HoverTip>
  )
}
