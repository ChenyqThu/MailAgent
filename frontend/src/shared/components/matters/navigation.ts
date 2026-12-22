import { create } from 'zustand'

import type { MatterResourceListItem } from '@shared/api/types/matter'

interface MatterNavigationState {
  targetPublicId: string | null
  /** 打开事项后接着打开这份提案的审阅弹窗（「今天」页牌面的「去事项页逐项看」） */
  reviewUpdateId: number | null
  /** 打开事项后接着展开这条任务。 */
  itemId: number | null
  open(publicId: string, opts?: { reviewUpdateId?: number; itemId?: number }): void
  clear(): void
}

export const useMatterNavigation = create<MatterNavigationState>((set) => ({
  targetPublicId: null,
  reviewUpdateId: null,
  itemId: null,
  open: (targetPublicId, opts) =>
    set({
      targetPublicId,
      reviewUpdateId: opts?.reviewUpdateId ?? null,
      itemId: opts?.itemId ?? null
    }),
  clear: () => set({ targetPublicId: null, reviewUpdateId: null, itemId: null })
}))

export type MatterCitationTarget =
  | { kind: 'email'; emailId: number }
  | { kind: 'resource'; item: MatterResourceListItem }

export function resolveMatterCitationTarget(item: MatterResourceListItem): MatterCitationTarget {
  if (item.resource.kind === 'email' && item.resource.external_key.startsWith('email:')) {
    const emailId = Number(item.resource.external_key.slice('email:'.length))
    if (Number.isInteger(emailId) && emailId > 0) return { kind: 'email', emailId }
  }
  return { kind: 'resource', item }
}
