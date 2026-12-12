// 写剪贴板并记下结果。成功时按钮换成对勾 1.5 秒；失败（不在安全上下文、权限被拒）时
// `failed` 记下是哪一个，调用方必须说出来，不然用户会以为已经复制了。

import * as React from 'react'

const COPIED_VISIBLE_MS = 1500

interface CopyOptions {
  /** 只在真的写进剪贴板之后调用。 */
  onCopied?: () => void
  onFailed?: (error: unknown) => void
}

export function useClipboardCopy(): {
  copied: string | null
  failed: string | null
  copy: (value: string, which: string, opts?: CopyOptions) => void
} {
  const [copied, setCopied] = React.useState<string | null>(null)
  const [failed, setFailed] = React.useState<string | null>(null)
  const copy = React.useCallback((value: string, which: string, opts?: CopyOptions): void => {
    setFailed(null)
    let write: Promise<void>
    try {
      write = navigator.clipboard.writeText(value)
    } catch (error) {
      // 非安全上下文里 navigator.clipboard 是 undefined，同步就抛了。
      write = Promise.reject(error)
    }
    void write.then(
      () => {
        setCopied(which)
        opts?.onCopied?.()
        setTimeout(() => setCopied((c) => (c === which ? null : c)), COPIED_VISIBLE_MS)
      },
      (error: unknown) => {
        setCopied((c) => (c === which ? null : c))
        setFailed(which)
        opts?.onFailed?.(error)
      }
    )
  }, [])
  return { copied, failed, copy }
}
