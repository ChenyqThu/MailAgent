// 事项页的对话栏收起后要记住，跨重启。单独成模块的原因同 matterLastSelected。

const MATTER_CHAT_OPEN_STORAGE_KEY = 'matters:chatOpen'

export function readMatterChatOpen(): boolean {
  try {
    return typeof localStorage === 'undefined'
      ? true
      : localStorage.getItem(MATTER_CHAT_OPEN_STORAGE_KEY) !== 'false'
  } catch {
    return true
  }
}

export function writeMatterChatOpen(open: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(MATTER_CHAT_OPEN_STORAGE_KEY, String(open))
  } catch {
    // localStorage 不可用时只在这次打开期间有效。
  }
}
