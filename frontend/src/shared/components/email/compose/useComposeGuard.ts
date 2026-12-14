// 关闭撰写的守卫：没有改动直接关；有改动交给面板存草稿，面板说能关就关（草稿在后台存），
// 说不能关（附件还在上传、正在发送）就留在撰写里。
// 面板自己的关闭（Esc、保存草稿）和外部的关闭（写新邮件浮窗的遮罩与 ×、关标签）都走这里。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

/** 外部关闭方持有的句柄，引用恒定。 */
export interface ComposeGuardHandle {
  isDirty: () => boolean
  /** 可以关时调 `proceed`；关不成（存草稿失败、附件还在上传）时调 `onAbort`，
   *  挂着等结果的关闭请求要在那里收回，否则 ⌘W 会一直没反应。 */
  attemptClose: (proceed: () => void, onAbort?: () => void) => void
}

interface UseComposeGuardArgs {
  /** 有没有未保存的内容。 */
  isDirty: () => boolean
  /** 准备关闭并存草稿。能关时返回收尾动作，紧接着关闭执行；不能关时返回 null，原因由它自己提示。 */
  saveBeforeClose: () => Promise<(() => void) | null>
  /** 没有改动、直接关闭之前调用。 */
  onCleanClose: () => void
}

export interface ComposeGuard {
  attemptClose: ComposeGuardHandle['attemptClose']
  /** 不管有没有改动都先存成草稿再关（「保存草稿」按钮）。 */
  saveAndClose: (proceed: () => void) => void
  handle: ComposeGuardHandle
  /** 正在准备关闭（等内容放进表单、等前一次保存返回）。 */
  closing: boolean
}

interface CloseRequest {
  proceed: () => void
  onAbort?: () => void
}

export function useComposeGuard({
  isDirty,
  saveBeforeClose,
  onCleanClose
}: UseComposeGuardArgs): ComposeGuard {
  const [closing, setClosing] = useState(false)
  const requestRef = useRef<CloseRequest | null>(null)
  const mountedRef = useRef(true)
  // 句柄被外部长期持有，所以引用恒定，内部读最新的回调。
  const latestRef = useRef({ saveBeforeClose, onCleanClose })
  useEffect(() => {
    latestRef.current = { saveBeforeClose, onCleanClose }
  })
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const saveAndClose = useCallback((proceed: () => void, onAbort?: () => void): void => {
    // 存草稿期间又来一次关闭（Esc 之后再按 ⌘W）：以后来的为准，只存一次。
    const saving = requestRef.current !== null
    requestRef.current?.onAbort?.()
    requestRef.current = { proceed, onAbort }
    if (saving) return
    setClosing(true)
    void latestRef.current
      .saveBeforeClose()
      .catch(() => null)
      .then((finish) => {
        const request = requestRef.current
        requestRef.current = null
        setClosing(false)
        finish?.()
        // 存的时候用户已经去了别处：草稿存好了，但不要再替他关现在看着的东西。
        if (finish !== null && mountedRef.current) request?.proceed()
        else request?.onAbort?.()
      })
  }, [])

  const attemptClose = useCallback(
    (proceed: () => void, onAbort?: () => void): void => {
      if (isDirty()) {
        saveAndClose(proceed, onAbort)
        return
      }
      latestRef.current.onCleanClose()
      proceed()
    },
    [isDirty, saveAndClose]
  )

  const handle = useMemo<ComposeGuardHandle>(
    () => ({ isDirty, attemptClose }),
    [isDirty, attemptClose]
  )
  return { attemptClose, saveAndClose, handle, closing }
}
