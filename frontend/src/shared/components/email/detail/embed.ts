// 邮件详情嵌在别的页面侧边时，由外层接手的事。不传时就是邮件页和独立窗口里的样子。
//
// 嵌着时不碰邮件页：不改它选中的那封、不开标签、不跳转。写了一半的回复没有标签可存，交给外层记着。

import type { ComposePlace } from '@shared/state/compose-recovery'

import type { ComposeTabDraft } from '../compose/composeTabDraft'

export interface EmailDetailEmbed {
  /** 直接进入回复。每次请求是一个新对象，处理过的不会再处理一遍。 */
  replyRequest: { readonly internalId: number } | null
  /** 写了一半的回复。`draft` 为 null = 撰写结束，那份作废。 */
  drafts: {
    read(internalId: number): ComposeTabDraft | null
    write(place: ComposePlace, draft: ComposeTabDraft | null): void
  }
  onSent(place: ComposePlace): void
  onMarkDone(internalId: number): void
  onArchive(internalId: number): void
  onMoveTo(internalId: number, imapName: string, label: string): void
  /** 看同一条线程里的另一封。 */
  onJump(internalId: number): void
  onClose(): void
}
