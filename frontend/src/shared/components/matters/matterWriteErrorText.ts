// 事项写操作失败 → 给人看的原因和下一步。只收录事项域特有、或需要说清后果的错误码，
// 其余交给 describeError 的通用说法。后台运行的错误码不归这里，用 runErrorText。

import type { TFunction } from 'i18next'

import { describeError } from '@shared/lib/describeError'
import { asWriteError } from '@shared/lib/ipcErrors'
import { toastFailure } from '@shared/lib/toastFailure'

const KEY_BY_CODE: Readonly<Record<string, string>> = {
  E_VERSION_CONFLICT: 'matters.toast.conflict',
  E_UPDATE_STALE: 'matters.toast.conflict',
  E_CHILD_NOT_FOUND: 'matters.errors.childNotFound',
  E_MATTER_NOT_FOUND: 'matters.errors.matterNotFound',
  E_INVALID_STATE: 'matters.errors.invalidState',
  E_DISPATCH_ACTIVE: 'matters.errors.dispatchActive',
  E_DEP_BLOCKED: 'matters.errors.depBlocked',
  E_DEP_CYCLE: 'matters.errors.depCycle',
  E_ITEM_MOVE_BLOCKED: 'matters.errors.itemMoveBlocked',
  E_BUDGET_TASK: 'matters.errors.budgetTask',
  E_BUDGET_DAILY: 'matters.errors.budgetDaily'
}

export function matterWriteErrorText(error: unknown, t: TFunction): string {
  const { code } = asWriteError(error)
  const key = code === undefined ? undefined : KEY_BY_CODE[code]
  return key === undefined ? describeError(error, t).message : t(key)
}

/** 事项写操作失败的提示：标题写哪个动作没成功，原始报错只在「复制详情」里。 */
export function toastMatterFailure(title: string, error: unknown, t: TFunction): void {
  toastFailure({ title, error, t, detail: matterWriteErrorText(error, t) })
}
