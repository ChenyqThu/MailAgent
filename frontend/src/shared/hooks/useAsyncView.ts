// 不走 TanStack Query 的读取（托盘窗口没有 QueryClientProvider、直接走 IPC 的状态）用它，
// 得到和 useQueryView 同一个 QueryView 结构，界面分支写法不变。

import { useCallback, useEffect, useEffectEvent, useState, type DependencyList } from 'react'

import { queryView, type QueryView, type QueryViewOptions } from './useQueryView'

interface AsyncState<T> {
  /** 这份结果是按第几组依赖读的。 */
  key: number
  data: T | undefined
  error: unknown
  isError: boolean
  isFetching: boolean
  dataUpdatedAt: number
}

const INITIAL = {
  key: -1,
  data: undefined,
  error: null,
  isError: false,
  isFetching: true,
  dataUpdatedAt: 0
}

function sameDeps(a: DependencyList, b: DependencyList): boolean {
  return a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
}

/** `deps` 变了就丢掉手里的内容重新读（那是另一份数据）；`reload()` 是同一份数据再读一次，
 *  失败时保留上一次的内容并标成可能过期。 */
export function useAsyncView<T>(
  load: () => Promise<T>,
  deps: DependencyList,
  opts?: QueryViewOptions<T>
): QueryView<T> & { reload: () => void } {
  // 依赖由调用方给，和 useEffect 的第二个参数同一个意思；每换一组，key 加一。
  const [seenDeps, setSeenDeps] = useState(deps)
  const [key, setKey] = useState(0)
  if (!sameDeps(seenDeps, deps)) {
    setSeenDeps(deps)
    setKey((n) => n + 1)
  }
  const [reloads, setReloads] = useState(0)
  const [state, setState] = useState<AsyncState<T>>(INITIAL)
  const runLoad = useEffectEvent(load)

  useEffect(() => {
    // 只认最后一次发起的读取：依赖变了、重读了、卸载了，先前那次的结果都不再写进来。
    let superseded = false
    Promise.resolve()
      .then(() => runLoad())
      .then(
        (data) => {
          if (superseded) return
          setState({
            key,
            data,
            error: null,
            isError: false,
            isFetching: false,
            dataUpdatedAt: Date.now()
          })
        },
        (error: unknown) => {
          if (superseded) return
          setState((prev) => ({
            ...(prev.key === key ? prev : INITIAL),
            key,
            error,
            isError: true,
            isFetching: false
          }))
        }
      )
    return () => {
      superseded = true
    }
  }, [key, reloads])

  const reload = useCallback(() => {
    setState((prev) => ({ ...prev, isFetching: true }))
    setReloads((n) => n + 1)
  }, [])
  // 依赖刚变、新的还没读回来：手里那份是另一组依赖的，不能拿来显示。
  const current = state.key === key ? state : INITIAL
  return { ...queryView({ ...current, refetch: reload }, opts), reload }
}
