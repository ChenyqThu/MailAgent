// 事项详情里没保存的编辑草稿，按「事项 + 哪个编辑器」暂存在内存里，不落盘。
// 编辑中切到别的事项或别的详情标签页，卡片会卸载；回来时从这里恢复编辑态和草稿，
// 保存或取消时清掉。

const drafts = new Map<string, unknown>()

export function readMatterEditDraft<T>(key: string): T | undefined {
  return drafts.get(key) as T | undefined
}

export function writeMatterEditDraft(key: string, value: unknown): void {
  drafts.set(key, value)
}

export function clearMatterEditDraft(key: string): void {
  drafts.delete(key)
}
