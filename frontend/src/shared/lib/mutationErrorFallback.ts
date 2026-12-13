import { MutationCache } from '@tanstack/react-query'
import type { TFunction } from 'i18next'

import { errorToastCount } from '@shared/state/toast'

import { describeError } from './describeError'
import { toastFailure } from './toastFailure'

/**
 * 写操作失败的全局兜底：一次 mutation 失败了，而没有任何人弹过失败提示，就弹一条统一的，
 * 不让它静默失败。交给 `new QueryClient({ mutationCache })` 使用。
 *
 * 判断依据只有「有没有弹过失败提示」，不看有没有写 `onError`：很多 `onError` 只做善后
 * （回滚缓存、冲突后刷新），并没有告诉用户。下面三处弹过提示的都算：`useMutation` 的
 * `onError`、调用处的 `mutate(vars, { onError })`、`mutateAsync` 之后的 catch。
 *
 * 失败由界面就地呈现（表单里的错误行等）、或者本来就不该提示（用户主动取消）时，给
 * `useMutation` 加 `meta: { skipErrorFallback: true }`。
 */
export function createMutationCacheWithErrorFallback(t: TFunction): MutationCache {
  const toastsBeforeFailure = new WeakMap<object, number>()
  const cache = new MutationCache({
    onError: (_error, _variables, _context, mutation) => {
      toastsBeforeFailure.set(mutation, errorToastCount())
    }
  })
  cache.subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'error') return
    const { mutation } = event
    const before = toastsBeforeFailure.get(mutation)
    if (before === undefined) return
    toastsBeforeFailure.delete(mutation)
    if (mutation.meta?.skipErrorFallback === true) return
    const error: unknown = event.action.error
    // 调用处的 onError 这时已经同步跑完，mutateAsync 的 catch 还要再等几个微任务；
    // 推到下一个宏任务再看有没有人提示过。
    setTimeout(() => {
      if (errorToastCount() === before) {
        toastFailure({ title: describeError(error, t).message, error, t, detail: null })
      }
    }, 0)
  })
  return cache
}
