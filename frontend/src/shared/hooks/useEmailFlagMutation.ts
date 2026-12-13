// 邮件状态（已读 / 旗标 / 处理状态）的唯一写入口：行内旗标、S / U / E、详情工具栏、自动标已读
// 和批量栏都走这里。点下去列表与详情一起变，失败一起回滚并提示，结束后重拉。
//
// 影响多封、或会让邮件离开当前视图的写入传 `undo`：成功提示带「撤销」，撤销 = 按写入前的快照
// 逐项写回。就地切换（同一个按钮或按键就能改回来）不传，成功时不提示。

import { useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'

import type { EmailFlagOpts } from '@shared/api/types'
import { pickNeighbor } from '@shared/hooks/useListContinuity'
import { useMailApi } from '@shared/hooks/useMailApi'
import { patchCache, useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import { offerUndo } from '@shared/lib/deferredCommit'
import { isMainListKey } from '@shared/lib/emailInvalidation'
import { qk } from '@shared/lib/queryKeys'
import { useActiveEmail } from '@shared/state/active-email'
import { toastSuccess } from '@shared/state/toast'

const STATUS_DONE = '已完成'
const STATUS_SYNCED = '已同步'

/** 列表行、邮件详情、AI 字段里与状态有关的列。详情不带 processing_status。 */
export interface EmailFlagFields {
  is_read: boolean
  is_flagged: boolean
  processing_status?: string | null
}

type FlagRow = EmailFlagFields & { internal_id: number }
type FlagOpts = Pick<EmailFlagOpts, 'isRead' | 'isFlagged' | 'processingStatus'>

// ── 旗标三态 ─────────────────────────────────────────────────────────────

export type FlagState = 'none' | 'flagged' | 'done'

/** 「已完成」优先：后端保证已完成的邮件不带旗，旧数据里两者并存时按完成显示。 */
export function flagStateOf(
  row: Pick<EmailFlagFields, 'is_flagged' | 'processing_status'>
): FlagState {
  if (row.processing_status === STATUS_DONE) return 'done'
  return row.is_flagged ? 'flagged' : 'none'
}

export const MARK_DONE_OPTS: FlagOpts = { isFlagged: false, processingStatus: STATUS_DONE }

/** 旗标按钮和 S 键的下一步：标旗 → 标记完成 → 取消完成。 */
export function nextFlagOpts(state: FlagState): FlagOpts {
  if (state === 'none') return { isFlagged: true }
  if (state === 'flagged') return MARK_DONE_OPTS
  return { isFlagged: false, processingStatus: STATUS_SYNCED }
}

/** 下一步动作的文案键，用作提示和读屏标签。 */
export const FLAG_NEXT_LABEL_KEY: Readonly<Record<FlagState, string>> = {
  none: 'toolbar.toggleFlag',
  flagged: 'toolbar.flagNext.done',
  done: 'toolbar.flagNext.clear'
}

// ── 缓存读写 ─────────────────────────────────────────────────────────────

function isFlagRow(value: unknown): value is FlagRow {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as { internal_id?: unknown }).internal_id === 'number'
  )
}

/**
 * 从缓存里读这些邮件现在的状态。正在显示的列表最新（主列表先于补充查询），其次是详情；没在
 * 显示的列表不会随推送重拉，可能是旧值，只用来兜底。
 */
export function readEmailFlags(
  client: QueryClient,
  ids: ReadonlyArray<number>
): Map<number, EmailFlagFields> {
  const wanted = new Set(ids)
  const found = new Map<number, EmailFlagFields>()
  const collect = (row: unknown): void => {
    if (!isFlagRow(row) || !wanted.has(row.internal_id)) return
    const known = found.get(row.internal_id)
    if (known) {
      // 先读到的是详情、又没有处理状态，就用后面的补上。
      if (known.processing_status === undefined) known.processing_status = row.processing_status
      return
    }
    found.set(row.internal_id, {
      is_read: row.is_read,
      is_flagged: row.is_flagged,
      processing_status: row.processing_status
    })
  }
  const lists = client.getQueryCache().findAll({ queryKey: qk.emails.all() })
  const collectLists = (active: boolean, main: boolean): void => {
    for (const query of lists) {
      if (query.isActive() !== active || isMainListKey(query.queryKey) !== main) continue
      if (Array.isArray(query.state.data)) query.state.data.forEach(collect)
    }
  }
  collectLists(true, true)
  collectLists(true, false)
  for (const id of ids) {
    const detail = client.getQueryData(qk.email.detail(id))
    if (!isFlagRow(detail)) continue
    const ai = client.getQueryData<{ processing_status?: string | null } | null>(qk.email.ai(id))
    collect({ ...detail, processing_status: detail.processing_status ?? ai?.processing_status })
  }
  collectLists(false, true)
  collectLists(false, false)
  return found
}

/** 折叠线程在列表上是一行：任一成员带旗就是「已标旗」，否则看这封自己是否已完成。 */
function rowFlagState(
  internalId: number,
  members: ReadonlyArray<number> | undefined,
  flags: Map<number, EmailFlagFields>
): FlagState {
  const own = flagStateOf(flags.get(internalId)!)
  if (!members) return own
  if (members.some((id) => flags.get(id)?.is_flagged === true)) return 'flagged'
  return own === 'done' ? 'done' : 'none'
}

/** 这封邮件的旗标状态，在折叠的线程里时与列表上那一行一致。不知道是否已完成时返回 null。 */
export function threadFlagState(client: QueryClient, internalId: number): FlagState | null {
  const members = useActiveEmail.getState().collapsedThreads.get(internalId)
  const flags = readEmailFlags(client, members ?? [internalId])
  if (flags.get(internalId)?.processing_status === undefined) return null
  return rowFlagState(internalId, members, flags)
}

/** S 键、详情工具栏和 ⌘K 的旗标切换，与行内旗标同一套：折叠线程从「已标旗」往下走就是整条线程
 *  办完，其余成员一并摘旗，并给撤销（一起还原）。读不到状态时返回 null。 */
export function threadFlagToggle(
  client: QueryClient,
  internalId: number,
  /** 整条线程办完时撤销提示的标题。 */
  doneTitle: string
): EmailFlagWrite | null {
  const members = useActiveEmail.getState().collapsedThreads.get(internalId)
  const flags = readEmailFlags(client, members ?? [internalId])
  if (!flags.has(internalId)) return null
  const state = rowFlagState(internalId, members, flags)
  const opts = nextFlagOpts(state)
  if (!members || state !== 'flagged') return { ids: [internalId], opts }
  return {
    ids: [internalId],
    opts,
    cascadeIds: members.filter((id) => id !== internalId),
    undo: { title: () => doneTitle }
  }
}

/** 改写一份缓存数据里命中的行：列表逐行改，详情和 AI 字段是单个对象。 */
function mapRows(data: unknown, change: (row: FlagRow) => FlagRow): unknown {
  if (Array.isArray(data)) return data.map((row) => (isFlagRow(row) ? change(row) : row))
  return isFlagRow(data) ? change(data) : data
}

function applyOpts<T extends EmailFlagFields>(row: T, opts: FlagOpts): T {
  // 给已完成的邮件标旗 = 重新当作待办，后端会把处理状态改回「已同步」。
  const status =
    opts.processingStatus ??
    (opts.isFlagged && row.processing_status === STATUS_DONE ? STATUS_SYNCED : undefined)
  return {
    ...row,
    ...(opts.isRead !== undefined && { is_read: opts.isRead }),
    ...(opts.isFlagged !== undefined && { is_flagged: opts.isFlagged }),
    ...(status !== undefined && { processing_status: status })
  }
}

// ── 写入 ─────────────────────────────────────────────────────────────────

export interface EmailFlagWrite {
  ids: ReadonlyArray<number>
  opts: FlagOpts
  /** 给出时（哪怕是空数组）服务端把 `ids` 所在线程其余成员的旗一并摘掉；这里列出界面上
   *  已知的成员，让它们同一帧变。 */
  cascadeIds?: ReadonlyArray<number>
  /** 和 `cascadeIds` 一起用：只有这几封（折叠线程的母行）连带线程其余成员，`ids` 里的其他邮件
   *  单独写，免得摘掉它们所在线程里列表上另有一行的邮件的旗。不给时 `ids` 全部连带。 */
  cascadeFrom?: ReadonlyArray<number>
  undo?: {
    title: (updated: number) => string
    /** 界面恢复之后调用，用来把选中项换回来。 */
    onUndo?: () => void
  }
  /** 回滚之后调用。 */
  onFailed?: () => void
}

interface FlagResult {
  updated_ids?: number[]
  not_found?: number[]
}

interface FlagVariables extends EmailFlagWrite {
  before: Map<number, EmailFlagFields>
}

/** 撤销要发的写入：只写回这次真正改变的字段（含一并摘掉的线程成员的旗），取值相同的邮件合成
 *  一次请求。有邮件不知道原来的状态时返回 null —— 撤销不完整，就不提供。 */
function undoWrites(
  ids: ReadonlyArray<number>,
  { before, opts, cascadeIds = [] }: FlagVariables
): Array<{ ids: number[]; opts: FlagOpts }> | null {
  const groups = new Map<string, { ids: number[]; opts: FlagOpts }>()
  const cascade = cascadeIds.filter((id) => !ids.includes(id))
  for (const id of [...ids, ...cascade]) {
    const old = before.get(id)
    if (old === undefined) return null
    const now = ids.includes(id) ? applyOpts(old, opts) : { ...old, is_flagged: false }
    const restore: FlagOpts = {
      ...(now.is_read !== old.is_read && { isRead: old.is_read }),
      ...(now.is_flagged !== old.is_flagged && { isFlagged: old.is_flagged }),
      // 接口不接受空的处理状态，没有记录过的写回「已同步」（与取消完成一致）。
      ...(now.processing_status !== old.processing_status && {
        processingStatus: old.processing_status || STATUS_SYNCED
      })
    }
    if (Object.keys(restore).length === 0) continue
    const key = JSON.stringify(restore)
    const group = groups.get(key)
    if (group) group.ids.push(id)
    else groups.set(key, { ids: [id], opts: restore })
  }
  return [...groups.values()]
}

export function useEmailFlagMutation(): {
  write: (write: EmailFlagWrite) => void
  isPending: boolean
} {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const client = useQueryClient()

  const sendRaw = async (ids: ReadonlyArray<number>, opts: EmailFlagOpts): Promise<FlagResult> =>
    ((await (ids.length === 1
      ? mailApi.email.flag(ids[0]!, opts)
      : mailApi.email.flag(null, { ids: [...ids], ...opts }))) as FlagResult | null) ?? {}
  // 一封都没找到时接口仍然返回成功。
  const assertFound = (result: FlagResult): FlagResult => {
    if (result.not_found?.length && !result.updated_ids?.length) {
      throw Object.assign(new Error('email not found'), { code: 'E_NOT_FOUND' })
    }
    return result
  }
  const send = async (ids: ReadonlyArray<number>, opts: EmailFlagOpts): Promise<FlagResult> =>
    assertFound(await sendRaw(ids, opts))

  const { mutate, isPending } = useOptimisticMutation<FlagResult, FlagVariables>({
    mutationFn: async ({ ids, opts, cascadeIds, cascadeFrom }) => {
      if (!cascadeIds) return send(ids, opts)
      const threads = cascadeFrom ? ids.filter((id) => cascadeFrom.includes(id)) : ids
      const singles = ids.filter((id) => !threads.includes(id))
      // 两次写入合起来判断「一封都没找到」：一半全没找到时另一半已经写进去了，不能整批回滚。
      const results: FlagResult[] = await Promise.all([
        threads.length > 0 ? sendRaw(threads, { ...opts, cascadeThread: true }) : {},
        singles.length > 0 ? sendRaw(singles, opts) : {}
      ])
      return assertFound({
        updated_ids: results.flatMap((r) => r.updated_ids ?? []),
        not_found: results.flatMap((r) => r.not_found ?? [])
      })
    },
    optimistic: ({ ids, opts, cascadeIds }) => {
      const targets = new Set(ids)
      const cascade = new Set(cascadeIds)
      const update = (data: unknown): unknown =>
        mapRows(data, (row) => {
          if (targets.has(row.internal_id)) return applyOpts(row, opts)
          return cascade.has(row.internal_id) ? { ...row, is_flagged: false } : row
        })
      return [
        patchCache(qk.emails.all(), update),
        ...[...targets, ...cascade]
          .flatMap((id) => [qk.email.detail(id), qk.email.ai(id)])
          .filter((key) => client.getQueryData(key) !== undefined)
          .map((key) => patchCache(key, update, { exact: true }))
      ]
    },
    errorTitle: t('toolbarToast.updateFail'),
    onSuccess: (result, variables, { undo }) => {
      const missing = new Set(result.not_found)
      if (missing.size > 0) {
        const restore = (data: unknown): unknown =>
          mapRows(data, (row) => {
            const old = missing.has(row.internal_id) && variables.before.get(row.internal_id)
            return old ? { ...row, ...old } : row
          })
        client.setQueriesData({ queryKey: qk.emails.all() }, restore)
        for (const id of missing) client.setQueryData(qk.email.detail(id), restore)
      }
      if (!variables.undo) return
      const updated = variables.ids.filter((id) => !missing.has(id))
      const title = variables.undo.title(updated.length)
      const detail = missing.size > 0 ? t('batchToast.notFound', { n: missing.size }) : undefined
      const writes = undoWrites(updated, variables)
      if (writes === null || writes.length === 0) {
        toastSuccess(title, detail)
        return
      }
      const { onUndo } = variables.undo
      offerUndo({
        title,
        detail,
        undo: () => {
          const done = undo(() => Promise.all(writes.map((w) => send(w.ids, w.opts))))
          onUndo?.()
          return done
        }
      })
    },
    onError: (_error, { onFailed }) => onFailed?.()
  })

  const write = useCallback(
    (next: EmailFlagWrite): void =>
      mutate({
        ...next,
        before: readEmailFlags(client, [...next.ids, ...(next.cascadeIds ?? [])])
      }),
    [client, mutate]
  )
  return useMemo(() => ({ write, isPending }), [write, isPending])
}

/**
 * 「标记完成」：工具栏按钮、⌘K 和 E 键共用。正在看的就是这封时先换到相邻的一封；撤销时换回来，
 * 除非用户已经自己选了别的邮件。这封在折叠的线程里时，列表上那一行代表整条线程，标记完成就是
 * 整条线程办完：其余成员一并摘旗（与行内旗标一致），撤销时一起还原。
 */
export function useMarkEmailDone(): (internalId: number) => void {
  const { t } = useTranslation()
  const { write } = useEmailFlagMutation()
  return useCallback(
    (internalId: number): void => {
      const members = useActiveEmail.getState().collapsedThreads.get(internalId)
      const restoreSelection = selectNeighbor(internalId)
      write({
        ids: [internalId],
        opts: MARK_DONE_OPTS,
        cascadeIds: members?.filter((id) => id !== internalId),
        undo: { title: () => t('toolbarToast.markDoneOk'), onUndo: restoreSelection }
      })
    },
    [t, write]
  )
}

/** 正在看的就是 `internalId` 时换到下一封（没有就上一封），不开新标签。返回的函数把选中项
 *  换回来；期间选中项又变过就不动。 */
export function selectNeighbor(
  internalId: number,
  /** 一起离开列表的邮件（如整条折叠线程），都不能当相邻的一封。 */
  leaving: ReadonlyArray<number> = [internalId]
): () => void {
  const { activeInternalId, orderedIds, visibleIds, setActive } = useActiveEmail.getState()
  if (activeInternalId !== internalId) return () => {}
  const stays = (id: number): boolean => id !== internalId && !leaving.includes(id)
  // 先找有自己一行的：换到折叠线程里的旧邮件，列表上的高亮不会动，看起来像没反应。
  const neighbor =
    pickNeighbor(orderedIds, visibleIds.filter(stays), internalId) ??
    pickNeighbor(orderedIds, orderedIds.filter(stays), internalId)
  if (neighbor === null) return () => {}
  setActive(neighbor, { mode: 'replace' })
  return () => {
    if (useActiveEmail.getState().activeInternalId !== neighbor) return
    // 这封可能要等重拉才回到列表里，navTarget 让列表别把选中项抢回第一封，并滚到它。
    setActive(internalId, { mode: 'replace', navTarget: true })
  }
}
