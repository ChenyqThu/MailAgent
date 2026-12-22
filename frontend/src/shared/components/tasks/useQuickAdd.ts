// 顶上的输入框：先进收集箱，选了交给助手的再派给它。写入期间列表里先有一行，失败就撤掉。

import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { setItemOwner } from '@shared/api/assistant'
import { openMatterInbox } from '@shared/api/matters'
import { resolveApiBaseUrl } from '@shared/lib/apiBaseUrl'
import { toastFailure } from '@shared/lib/toastFailure'

import { useMattersApi } from '../matters/hooks'
import { refreshMatter } from '../matters/matterMutation'
import { toastMatterFailure } from '../matters/matterWriteErrorText'
import { queueTaskWrite } from '../matters/queueTaskWrite'
import type { AddingTask } from './taskRows'
import { useTasksView, type NewTaskOwner } from './tasksStore'

let serial = 0

export interface QuickAdd {
  adding: readonly AddingTask[]
  /** 没加成时 reject，写的字放回输入框。提示已经弹过。 */
  add(title: string, owner: NewTaskOwner): Promise<void>
  /** 列表里已经有这几条了 */
  settle(itemIds: ReadonlySet<number>): void
}

export function useQuickAdd(): QuickAdd {
  const { t } = useTranslation()
  const client = useQueryClient()
  const api = useMattersApi()
  const [adding, setAdding] = useState<readonly AddingTask[]>([])

  const patch = (key: string, change: Partial<AddingTask>): void =>
    setAdding((rows) => rows.map((row) => (row.key === key ? { ...row, ...change } : row)))

  const add = async (title: string, owner: NewTaskOwner): Promise<void> => {
    const key = `adding:${++serial}`
    const before = useTasksView.getState().selected
    setAdding((rows) => [{ key, title, owner, itemId: null, written: false }, ...rows])
    useTasksView.getState().select(key)
    let inboxId: string
    let itemId: number
    try {
      inboxId = (await openMatterInbox(resolveApiBaseUrl())).matter.public_id
      const { item } = await queueTaskWrite(client, api, inboxId, (expectedVersion) =>
        api.createItem(inboxId, { kind: 'action', title }, { expectedVersion })
      )
      itemId = item!.id
      patch(key, { itemId })
    } catch (error) {
      setAdding((rows) => rows.filter((row) => row.key !== key))
      const { selected, select } = useTasksView.getState()
      if (selected === key && before !== null) select(before)
      toastMatterFailure(t('tasks.addFailed'), error, t)
      throw error
    }
    if (owner === 'agent') {
      // 任务已经加上了，只是没交出去：不退回输入框，免得再加一遍。
      try {
        const { dispatch_error_code } = await setItemOwner(inboxId, itemId, 'agent')
        if (dispatch_error_code) {
          toastFailure({
            title: t('matters.assistant.owner.dispatchFailed'),
            error: null,
            t,
            detail: null
          })
        }
      } catch (error) {
        toastMatterFailure(t('matters.assistant.owner.failed'), error, t)
      }
    }
    patch(key, { written: true })
    void refreshMatter(client, inboxId)
  }

  return {
    adding,
    add,
    settle: (itemIds) =>
      setAdding((rows) => {
        const rest = rows.filter((row) => !row.written || !itemIds.has(row.itemId!))
        return rest.length === rows.length ? rows : rest
      })
  }
}
