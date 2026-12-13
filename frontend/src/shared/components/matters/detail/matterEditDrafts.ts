// 事项详情里没保存的编辑草稿，按「事项 + 哪个编辑器」暂存在内存里，不落盘。
// 编辑中切到别的事项或别的详情标签页，卡片会卸载；回来时从这里恢复编辑态和草稿，
// 保存或取消时清掉。与 useDraft 的 memory 作用域是同一份存储，键可以互通。

import { clearDraft, readDraft, writeDraft } from '@shared/hooks/useDraft'

export function readMatterEditDraft<T>(key: string): T | undefined {
  return readDraft<T>(key)
}

export function writeMatterEditDraft(key: string, value: unknown): void {
  writeDraft(key, value)
}

export function clearMatterEditDraft(key: string): void {
  clearDraft(key)
}

/** 进展记录框的草稿键：新记一条用 'new'，编辑已有的用那条的 id。 */
export function progressDraftKey(matterId: string, entryId: number | 'new'): string {
  return `${matterId}:progress:${entryId}`
}
