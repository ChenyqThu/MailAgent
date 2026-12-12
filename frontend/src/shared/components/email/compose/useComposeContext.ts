// 面板关闭之后仍要用到的上下文（撤销发送、重新打开等提示要用）。

import { useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'

import { useMailApi } from '@shared/hooks/useMailApi'

import type { ComposeContext } from './reopenCompose'

export function useComposeContext(): ComposeContext {
  const mailApi = useMailApi()
  const queryClient = useQueryClient()
  // 详情列的组件测试和独立窗口都没有 RouterProvider。
  const router = useRouter({ warn: false }) as unknown as {
    history: { location: { pathname: string }; push(path: string): void }
  } | null
  return useMemo<ComposeContext>(
    () => ({
      api: mailApi,
      queryClient,
      showMail: () => {
        if (router !== null && router.history.location.pathname !== '/') router.history.push('/')
      }
    }),
    [mailApi, queryClient, router]
  )
}
