import { AssistantChatDock } from '@shared/assistant/modal/AssistantChatDock'

import { PageFrame } from './PageFrame'
import { ComposerAutoFocusContext } from '../agents/composerAutoFocus'
import { MattersWorkspace } from '../matters/MattersWorkspace'
import { useMatterChatColumn } from '../matters/useMatterChatColumn'

export function MattersLayout(): React.ReactElement {
  const placement = useMatterChatColumn()
  return (
    // rightDock —— 「问 AI」（⌘J）和「在对话中跟进」写的是 AI dock 的 store，这条路由必须自己有一份
    // dock 宿主，否则状态写下去这一屏没人读。放在 <main> 的兄弟位，dock 靠这个位置和正文并排；
    // relative 是窄窗口里 dock 浮起来时的参照。
    // 对话栏跟着事项自己打开、自己换会话，输入框不能趁机抢走焦点，否则 J/K 换事项按一下就停了。
    <ComposerAutoFocusContext.Provider value={placement === undefined}>
      <div className="relative flex min-h-0 min-w-0 flex-1">
        <PageFrame
          labelKey="matters.nav"
          mainClassName="flex-1 min-w-0 overflow-hidden"
          rightDock={<AssistantChatDock pinned={placement} />}
        >
          <MattersWorkspace />
        </PageFrame>
      </div>
    </ComposerAutoFocusContext.Provider>
  )
}
