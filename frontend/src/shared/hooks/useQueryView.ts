// 一次读取的五种状态。读取中、失败、内容可能过期都不能显示成空、0 或默认值，所以不直接拿
// `data ?? []` 去渲染，先归成 QueryView 再按 status 分支（或交给 QueryBoundary）。

export type QueryView<T> =
  /** 还没读到。 */
  | { status: 'pending' }
  /** 没读出来，手里也没有可看的内容。 */
  | { status: 'error'; error: unknown; retry: () => void; retrying: boolean }
  /** 刷新失败，但上一次读到的内容还在：照常显示，并说明可能已过期。 */
  | { status: 'stale'; data: T; error: unknown; updatedAt: number; retry: () => void }
  /** 确认读到了，是空的。只有这时才显示空态、0 或默认值。 */
  | { status: 'empty'; data: T }
  | { status: 'ready'; data: T }

/** useQuery / useInfiniteQuery 的返回值直接满足；不走 TanStack Query 的读取见 useAsyncView。 */
export interface QueryViewSource<T> {
  data: T | undefined
  error: unknown
  isError: boolean
  isFetching: boolean
  dataUpdatedAt: number
  refetch: () => unknown
  /** useInfiniteQuery：下一页没读出来。已读到的内容不算过期，由 ListCoverage 说明没读全。 */
  isFetchNextPageError?: boolean
}

export interface QueryViewOptions<T> {
  /** 什么算「空」。默认：数组看长度，其余都不算空。 */
  isEmpty?: (data: T) => boolean
}

export function queryView<T>(q: QueryViewSource<T>, opts: QueryViewOptions<T> = {}): QueryView<T> {
  const retry = (): void => void q.refetch()
  if (q.data !== undefined) {
    const data = q.data
    const empty = opts.isEmpty ? opts.isEmpty(data) : Array.isArray(data) && data.length === 0
    if (!q.isError || q.isFetchNextPageError) {
      return empty ? { status: 'empty', data } : { status: 'ready', data }
    }
    // 上一次读到的是空、这次刷新又失败：没有可保留的内容，也不能再说「没有」。
    if (!empty) {
      return { status: 'stale', data, error: q.error, updatedAt: q.dataUpdatedAt, retry }
    }
  }
  if (q.isError) return { status: 'error', error: q.error, retry, retrying: q.isFetching }
  return { status: 'pending' }
}

export function useQueryView<T>(q: QueryViewSource<T>, opts?: QueryViewOptions<T>): QueryView<T> {
  return queryView(q, opts)
}

/** 计数只在读到了的时候才有：读取中和失败返回 null，计数位置不显示或显示「…」，不要写 0。
 *  内容可能过期（stale）时仍按手里的内容计。 */
export function knownCount<T>(view: QueryView<T>, count: (data: T) => number): number | null {
  return view.status === 'pending' || view.status === 'error' ? null : count(view.data)
}
