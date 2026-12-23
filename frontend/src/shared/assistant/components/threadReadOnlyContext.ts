// 对话是不是只读，给每条消息里的组件读（追问建议、重新生成）：它们由 assistant-ui 的 `components` 表
// 实例化，拿不到线程组件的 props。没有 provider 时是能继续发的对话。

import { createContext, useContext } from 'react'

export const ThreadReadOnlyContext = createContext(false)

export function useThreadReadOnly(): boolean {
  return useContext(ThreadReadOnlyContext)
}
