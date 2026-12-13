// 不走 mutation 的写入（直接调 IPC、保存文件）的进行中状态：请求没回来之前再点一次不会发出
// 第二个请求，`pending` 接到 Button 的 pending 上；失败默认弹一条说清原因的提示。

import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { describeError } from '@shared/lib/describeError'
import { toastFailure } from '@shared/lib/toastFailure'

interface AsyncActionOptions {
  /** 失败提示的标题，说清是什么没做成。不给就用按错误类别归出的通用说法。 */
  errorTitle?: string
  /** 自己处理失败。给了就不再弹默认提示。 */
  onError?: (error: unknown) => void
}

export function useAsyncAction<A extends unknown[]>(
  fn: (...args: A) => Promise<unknown>,
  opts: AsyncActionOptions = {}
): { run: (...args: A) => void; pending: boolean } {
  const { t } = useTranslation()
  const [pending, setPending] = useState(false)
  // state 要等下一次渲染才变，同一帧里连点两次靠它挡不住。
  const running = useRef(false)

  const run = (...args: A): void => {
    if (running.current) return
    running.current = true
    setPending(true)
    Promise.resolve()
      .then(() => fn(...args))
      .catch((error: unknown) => {
        if (opts.onError) opts.onError(error)
        else if (opts.errorTitle !== undefined) {
          toastFailure({ title: opts.errorTitle, error, t })
        } else {
          toastFailure({ title: describeError(error, t).message, error, t, detail: null })
        }
      })
      .finally(() => {
        running.current = false
        setPending(false)
      })
  }

  return { run, pending }
}
