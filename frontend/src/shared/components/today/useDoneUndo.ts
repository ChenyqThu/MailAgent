// 「已替你做的」里的撤销。点了先划掉，没撤成再还原；撤掉的服务端不再返回，这里留着，直到离开这一页。

import { useMemo, useState } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { undoSuggestion } from '@shared/api/assistant'
import { undoAutoAcceptedUpdate } from '@shared/api/matters'
import type { MattersApi, MatterUpdateUndoParts } from '@shared/api/types/matter'
import { keptText } from '@shared/components/matters/detail/useUndoTaskResult'
import { useMattersApi } from '@shared/components/matters/hooks'
import { isMatterStaleError, refreshMatter } from '@shared/components/matters/matterMutation'
import { toastMatterFailure } from '@shared/components/matters/matterWriteErrorText'
import { queueTaskWrite } from '@shared/components/matters/queueTaskWrite'
import { resolveApiBaseUrl } from '@shared/lib/apiBaseUrl'

import { sortDone, type TodayDoneRow, type TodayDoneUndo } from './todayDoneRows'

export interface DoneRowView extends TodayDoneRow {
  undone: boolean
  /** 后来改过、所以没有跟着改回去的部分 */
  kept?: string
}

interface Undone {
  row: TodayDoneRow
  kept?: string
}

/** 同一条任务撤销以后又被做完一次，是另一件事。 */
function identity(row: TodayDoneRow): string {
  return `${row.key}@${row.atMs}`
}

async function reopenTask(
  client: QueryClient,
  api: MattersApi,
  matterId: string,
  itemId: number
): Promise<void> {
  const write = (): Promise<unknown> =>
    queueTaskWrite(client, api, matterId, (expectedVersion) =>
      api.patchItem(matterId, itemId, { status: 'open', completed_at: null }, { expectedVersion })
    )
  try {
    await write()
  } catch (error) {
    if (!isMatterStaleError(error)) throw error
    await refreshMatter(client, matterId)
    await write()
  }
}

async function runUndo(
  client: QueryClient,
  api: MattersApi,
  { target, matterPublicId }: TodayDoneUndo
): Promise<MatterUpdateUndoParts | null> {
  switch (target.type) {
    case 'suggestion':
      await undoSuggestion(target.suggestion_id)
      return null
    case 'reopen':
      await reopenTask(client, api, matterPublicId, target.item_id)
      return null
    case 'update':
      return (await undoAutoAcceptedUpdate(resolveApiBaseUrl(), matterPublicId, target.update_id))
        .kept
  }
}

export function useDoneUndo(rows: readonly TodayDoneRow[]): {
  rows: DoneRowView[]
  undo(row: TodayDoneRow): void
} {
  const { t, i18n } = useTranslation()
  const client = useQueryClient()
  const api = useMattersApi()
  const [undone, setUndone] = useState<ReadonlyMap<string, Undone>>(new Map())

  const patch = (id: string, value: Undone | null): void =>
    setUndone((current) => {
      const next = new Map(current)
      if (value === null) next.delete(id)
      else next.set(id, value)
      return next
    })

  const undo = (row: TodayDoneRow): void => {
    const target = row.undo
    if (target === null) return
    const id = identity(row)
    patch(id, { row })
    runUndo(client, api, target)
      .then((kept) => {
        if (kept !== null) patch(id, { row, kept: keptText(kept, t, i18n.language) })
      })
      .catch((error: unknown) => {
        patch(id, null)
        toastMatterFailure(t('today.done.undoFailed'), error, t)
      })
      .finally(() => void refreshMatter(client, target.matterPublicId))
  }

  const merged = useMemo(() => {
    const live = new Set(rows.map(identity))
    const gone = [...undone].filter(([id]) => !live.has(id)).map(([, { row }]) => row)
    return sortDone([...rows, ...gone]).map((row): DoneRowView => {
      const hit = undone.get(identity(row))
      return { ...row, undone: hit !== undefined, kept: hit?.kept }
    })
  }, [rows, undone])

  return { rows: merged, undo }
}
