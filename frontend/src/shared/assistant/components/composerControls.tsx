// 把对话面板持有的状态（思考强度、模型、@ 提及、附件）递给输入框：输入框在 runtime provider 里面，
// 拿不到面板的 props。没有挂 provider 时 useChatComposerControls() 返回 null，输入框只剩文字和发送。

import { ChatComposerControlsContext, type ChatComposerControls } from './composerControlsContext'

// 🔴 不在这里 re-export hook/类型：re-export 非组件同样触发 only-export-components，
// 本文件必须只导出 Provider。消费方直接从 './composerControlsContext' 取。

export function ChatComposerControlsProvider({
  value,
  children
}: {
  value: ChatComposerControls
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <ChatComposerControlsContext.Provider value={value}>
      {children}
    </ChatComposerControlsContext.Provider>
  )
}
