import { createContext, useContext } from 'react'

/**
 * 这个对话此刻看不看得见。对话窗最小化后不卸载，只是藏起来，里面登记的 ⌘K 命令要跟着停用，
 * 否则会在看不见的地方批准、拒绝或新建对话。独立窗口和 /sessions 页没有提供者，恒为 true。
 */
export const ChatSurfaceVisibleContext = createContext(true)

export function useChatSurfaceVisible(): boolean {
  return useContext(ChatSurfaceVisibleContext)
}
