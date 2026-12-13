import { useEffect, useRef } from 'react'
import {
  hashKey,
  partialMatchKey,
  useMutation,
  useQueryClient,
  type QueryClient,
  type QueryKey,
  type UseMutationResult
} from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { toastFailure } from '@shared/lib/toastFailure'

export interface CachePatch {
  queryKey: QueryKey
  /** 只认这一个键，不碰以它为前缀的其他缓存。 */
  exact?: boolean
  update: (current: unknown) => unknown
}

/**
 * 声明一处要乐观改写的缓存。`queryKey` 按前缀匹配，命中的每条缓存都会改写（同一份列表
 * 常按筛选条件、时区等存成多条）；还没加载过的缓存不会被改写。`update` 要返回新对象，
 * 不要原地修改。
 *
 * 键下面还挂着别的数据时传 `exact: true`（邮件详情 `['email', id]` 下面有正文、译文），
 * 不然这些数据在途的读取会被一起取消、重拉。
 */
export function patchCache<T>(
  queryKey: QueryKey,
  update: (current: T) => T,
  { exact = false }: { exact?: boolean } = {}
): CachePatch {
  return { queryKey, exact, update: update as (current: unknown) => unknown }
}

export interface OptimisticContext {
  /**
   * 成功之后做「撤销」：先把这次改写从缓存里撤掉（界面立刻恢复），再调 `write`（反向接口），
   * 结束后重拉。反向接口失败时重拉会把界面带回真实状态，返回的 Promise 照样 reject。
   */
  undo(write: () => Promise<unknown>): Promise<unknown>
}

// ── 重叠的写入 ───────────────────────────────────────────────────────────
// 连续操作时几次写入会重叠。A 先结束、B 还在途时，A 触发的重拉拿回来的数据里还没有 B；A
// 回滚时写回的快照里也没有 B。两种都会让 B 刚改好的行闪回旧样子，所以：
//   · 同一组键上还有写入在途就先不重拉，等最后一个结束再拉；
//   · 回滚之后，把更晚的写入按顺序重新套上去。

/** 一次写入对缓存做的改写，以及紧接在它后面的那一次。 */
interface Layer {
  patches: ReadonlyArray<CachePatch>
  /** 改写之前的缓存，按 queryKey 的 hash 索引。 */
  before: Map<string, { queryKey: QueryKey; data: unknown }>
  reverted: boolean
  next: Layer | null
}

/** 一次写入涉及的缓存。 */
type Target = Pick<CachePatch, 'queryKey' | 'exact'>

interface WriteLog {
  /** 在途的写入，每个元素是那次写入涉及的键。 */
  inFlight: Set<ReadonlyArray<Target>>
  /** 该重拉、但还有写入在途而推迟的键。 */
  owed: Target[]
  /** 最近一次改写。只有后一次被前一次引用，用不到的旧改写会随 mutation 一起回收。 */
  last: Layer | null
}

const writeLogs = new WeakMap<QueryClient, WriteLog>()

function writeLogOf(client: QueryClient): WriteLog {
  let log = writeLogs.get(client)
  if (!log) {
    log = { inFlight: new Set(), owed: [], last: null }
    writeLogs.set(client, log)
  }
  return log
}

/** 登记一次在途的写入。返回的函数在写入结束时调用：重拉这些键，还被占用的推迟。 */
function beginWrite(client: QueryClient, targets: ReadonlyArray<Target>): () => void {
  const log = writeLogOf(client)
  log.inFlight.add(targets)
  return () => {
    log.inFlight.delete(targets)
    const busy = [...log.inFlight].flat()
    const due = new Map(
      [...log.owed, ...targets].map(({ queryKey, exact = false }) => [
        hashKey([exact, queryKey]),
        { queryKey, exact }
      ])
    )
    log.owed = []
    for (const target of due.values()) {
      const key = target.queryKey
      if (
        busy.some(
          ({ queryKey: other }) => partialMatchKey(key, other) || partialMatchKey(other, key)
        )
      ) {
        log.owed.push(target)
      } else {
        void client.invalidateQueries(target)
      }
    }
  }
}

function covers(patch: CachePatch, queryKey: QueryKey): boolean {
  return patch.exact
    ? hashKey(patch.queryKey) === hashKey(queryKey)
    : partialMatchKey(queryKey, patch.queryKey)
}

function patchData(layer: Layer, queryKey: QueryKey, data: unknown): unknown {
  return layer.patches.reduce(
    (current, patch) => (covers(patch, queryKey) ? patch.update(current) : current),
    data
  )
}

/** 改写缓存，返回回滚函数。 */
function applyPatches(client: QueryClient, patches: ReadonlyArray<CachePatch>): () => void {
  const layer: Layer = { patches, before: new Map(), reverted: false, next: null }
  for (const patch of patches) {
    const { queryKey: target, exact } = patch
    for (const [queryKey, data] of client.getQueriesData({ queryKey: target, exact })) {
      if (data !== undefined) layer.before.set(hashKey(queryKey), { queryKey, data })
    }
  }
  const patched = [...layer.before.values()].map(
    ({ queryKey, data }) => [queryKey, patchData(layer, queryKey, data)] as const
  )
  for (const [queryKey, data] of patched) client.setQueryData(queryKey, data)

  const log = writeLogOf(client)
  if (log.last) log.last.next = layer
  log.last = layer

  return () => {
    layer.reverted = true
    for (const [hash, { queryKey, data: before }] of layer.before) {
      let data = before
      for (let later = layer.next; later; later = later.next) {
        // 更早的改写撤掉了，后面这些改写「之前」的样子也跟着变。
        const own = later.before.get(hash)
        if (own) own.data = data
        if (!later.reverted) data = patchData(later, queryKey, data)
      }
      // 先取消在途的读请求，不然它返回时会把刚写回的值再盖掉。
      void client.cancelQueries({ queryKey, exact: true })
      client.setQueryData(queryKey, data)
    }
  }
}

// ── hook ─────────────────────────────────────────────────────────────────

export interface OptimisticMutationOptions<TData, TVariables> {
  mutationFn: (variables: TVariables) => Promise<TData>
  /** 这次写入要改哪些缓存、改成什么样（通常是列表一处、详情一处）。 */
  optimistic: (variables: TVariables) => ReadonlyArray<CachePatch>
  /** 失败提示的标题，写清哪个动作没成功。原因和下一步由 describeError 补在第二行。一个
   *  mutation 管好几种动作时传函数。 */
  errorTitle: string | ((variables: TVariables) => string)
  /** 本领域特有的失败原因；返回 undefined 就用 describeError 的通用说法，返回 null 表示
   *  标题已经说清，不要第二行。 */
  errorDetail?: (error: Error) => string | null | undefined
  /** 失败提示上带「重试」，点了用同样的参数再试一次。「复制详情」一直都有。只有部分失败
   *  值得重试时传函数，按这次的错误判断。 */
  retryable?: boolean | ((error: Error) => boolean)
  onSuccess?: (data: TData, variables: TVariables, context: OptimisticContext) => void
  /** 在回滚和失败提示之后调用，只用来做额外的善后，不要再提示一遍。 */
  onError?: (error: Error, variables: TVariables) => void
}

interface OptimisticWrite extends OptimisticContext {
  revert(): void
  finish(): void
}

/**
 * 乐观更新的统一写法：点下去界面立刻变，失败回滚并提示，结束后只重拉受影响的键。
 *
 *   const dismiss = useOptimisticMutation({
 *     mutationFn: (ids: number[]) => api.today.dismiss(ids),
 *     optimistic: (ids) => [
 *       patchCache<TodayData>(qk.today.all(), (d) => ({ ...d, reply: withoutIds(d.reply, ids) }))
 *     ],
 *     errorTitle: t('today.replyActionFailed'),
 *     onSuccess: ({ operationId }, _ids, { undo }) =>
 *       offerUndo({
 *         title: t('today.replyDismissed'),
 *         undo: () => undo(() => api.today.undo(operationId))
 *       })
 *   })
 *
 * 行已经乐观改好，就不要再用 `isPending` 把整组按钮禁用；只锁正在改的那一项。连续操作时
 * 几次写入可以重叠，`update` 会在别的写入回滚时重新执行，所以只能依赖传入的 `current` 和
 * 这次写入的参数。
 */
export function useOptimisticMutation<TData, TVariables = void>(
  options: OptimisticMutationOptions<TData, TVariables>
): UseMutationResult<TData, Error, TVariables, OptimisticContext> {
  const { t } = useTranslation()
  const client = useQueryClient()
  const retryRef = useRef<(variables: TVariables) => void>(() => {})

  const mutation = useMutation<TData, Error, TVariables, OptimisticWrite>({
    mutationFn: options.mutationFn,
    onMutate: async (variables) => {
      const patches = options.optimistic(variables)
      const targets = patches.map(({ queryKey, exact }) => ({ queryKey, exact }))
      // 在等「取消读请求」之前就登记，不然别的写入恰好这时结束，它触发的重拉会盖掉乐观值。
      const finish = beginWrite(client, targets)
      try {
        // 先取消在途的读请求，不然它稍后返回会把乐观值盖回旧值。
        await Promise.all(targets.map((target) => client.cancelQueries(target)))
        const revert = applyPatches(client, patches)
        return {
          revert,
          finish,
          undo: async (write) => {
            const finishUndo = beginWrite(client, [...targets])
            revert()
            try {
              return await write()
            } finally {
              finishUndo()
            }
          }
        }
      } catch (error) {
        finish()
        throw error
      }
    },
    onError: (error, variables, context) => {
      context?.revert()
      toastFailure({
        title:
          typeof options.errorTitle === 'function'
            ? options.errorTitle(variables)
            : options.errorTitle,
        error,
        t,
        detail: options.errorDetail?.(error),
        action: (
          typeof options.retryable === 'function' ? options.retryable(error) : options.retryable
        )
          ? { label: t('common.retry'), onClick: () => retryRef.current(variables) }
          : undefined
      })
      options.onError?.(error, variables)
    },
    onSuccess: (data, variables, context) => options.onSuccess?.(data, variables, context),
    onSettled: (_data, _error, _variables, context) => context?.finish()
  })

  const { mutate } = mutation
  useEffect(() => {
    retryRef.current = mutate
  }, [mutate])

  return mutation
}

/** Select、Switch 这类控件在请求进行中显示刚选的值，请求结束后回到服务端的值。
 *  不走乐观缓存的 mutation 用它，控件不会在请求期间弹回旧值。 */
export function pendingValue<V>(mutation: { isPending: boolean; variables?: V }, server: V): V {
  return (mutation.isPending ? mutation.variables : undefined) ?? server
}
