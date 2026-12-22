// 行动项前置依赖的纯函数：哪些前置还没完成、给人看的那一句、可添加的候选。
// 「前置完成」只看前置的状态是 done；canceled 不算完成，要用户自己解除依赖（阶段 3 契约 9.1）。

import type { TFunction } from 'i18next'

import type { MatterItem } from '@shared/api/types/matter'
import type { MatterItemDepDto } from '@shared/types/openapi.gen'
import { qk } from '@shared/lib/queryKeys'

/** 失效或读取这个键经这里，不在同一行写 qk.matters.（matterRefreshGate 的规则） */
export function matterItemDepsKey(publicId: string): readonly ['matters', 'item-deps', string] {
  return qk.matters.itemDeps(publicId)
}

/** 后端一条前置依赖作为后置行动项视角下的一行 */
export type ItemDep = MatterItemDepDto

/** 一条行动项最多几个前置（阶段 3 契约 9.1，服务端 `MAX_DEPS_PER_ITEM`）。到了就不给加，免得撞 409 */
export const MAX_DEPS_PER_ITEM = 8

/** 还没取到依赖时用的空表（引用稳定） */
export const NO_DEPS: readonly ItemDep[] = []

export function depsOf(deps: readonly ItemDep[], itemId: number): ItemDep[] {
  return deps.filter((dep) => dep.item_id === itemId)
}

/** 还没完成的前置：状态不是 done（含已取消） */
export function blockersOf(deps: readonly ItemDep[], itemId: number): ItemDep[] {
  return depsOf(deps, itemId).filter((dep) => dep.depends_on_status !== 'done')
}

/** 有前置，而且全部完成 */
export function allDepsDone(deps: readonly ItemDep[], itemId: number): boolean {
  const own = depsOf(deps, itemId)
  return own.length > 0 && own.every((dep) => dep.depends_on_status === 'done')
}

/**
 * 被挡住时的那一句：芯片和「交给助手」的说明共用。标题是用户内容，只做字符串拼接，
 * 由调用方当纯文本渲染。
 */
export function blockedSentence(blockers: readonly ItemDep[], t: TFunction): string {
  const [first] = blockers
  if (first === undefined) return ''
  if (blockers.length === 1) {
    return first.depends_on_status === 'canceled'
      ? t('assistant.task.deps.canceled')
      : t('assistant.task.deps.blockedOne', { title: first.depends_on_title })
  }
  return t('assistant.task.deps.blockedMany', {
    title: first.depends_on_title,
    count: blockers.length
  })
}

export function depStatusText(status: string, t: TFunction): string {
  if (status === 'done') return t('assistant.task.deps.status.done')
  if (status === 'canceled') return t('assistant.task.deps.status.canceled')
  return t('assistant.task.deps.status.open')
}

/** 悬停时列出全部没完成的前置，一行一个 */
export function blockersTip(blockers: readonly ItemDep[], t: TFunction): string {
  return blockers
    .map((dep) => `${dep.depends_on_title}（${depStatusText(dep.depends_on_status, t)}）`)
    .join('\n')
}

/** 沿依赖往上走，能不能从 `from` 走到 `target` */
function reaches(deps: readonly ItemDep[], from: number, target: number): boolean {
  const seen = new Set<number>()
  const stack = [from]
  while (stack.length > 0) {
    const current = stack.pop() as number
    if (current === target) return true
    if (seen.has(current)) continue
    seen.add(current)
    for (const dep of depsOf(deps, current)) stack.push(dep.depends_on_item_id)
  }
  return false
}

/**
 * 可添加为前置的候选：本事项里没删的行动项，排除自己、已有的、会成环的。
 * 成环由服务端最终判定，这里只是少给一些必然被拒的选项。
 */
export function depCandidates(
  items: readonly MatterItem[],
  deps: readonly ItemDep[],
  itemId: number
): MatterItem[] {
  const existing = new Set(depsOf(deps, itemId).map((dep) => dep.depends_on_item_id))
  return items.filter(
    (candidate) =>
      candidate.kind === 'action' &&
      candidate.deleted_at === null &&
      candidate.id !== itemId &&
      !existing.has(candidate.id) &&
      !reaches(deps, candidate.id, itemId)
  )
}
