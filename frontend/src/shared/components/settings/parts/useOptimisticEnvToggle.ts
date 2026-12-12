// 写 .env 的开关：拨动立即翻转，写入期间不锁开关；连拨几下按顺序写，失败退回已存的值。

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { inOrder } from '@shared/lib/inOrder'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess } from '@shared/state/toast'

import { envErrorDetail } from './envWrite'

/** `write` 里直接写 `applyEnvPatch({ 键名: … })`：键名必须是字面量，
 *  tests/main/env_keys_ui_coverage.test.ts 靠它认出这个开关。 */
export function useOptimisticEnvToggle(
  name: string,
  write: (next: boolean) => Promise<void>
): { pending: boolean | null; toggle: (next: boolean) => void } {
  const { t } = useTranslation()
  const [pending, setPending] = React.useState<boolean | null>(null)
  const latest = React.useRef(0)

  function toggle(next: boolean): void {
    const seq = ++latest.current
    setPending(next)
    // 只有最后一次拨动结束时才放下乐观值，不然中途会闪回旧状态。
    const settle = (): void => {
      if (seq === latest.current) setPending(null)
    }
    void inOrder(`env-toggle:${name}`, () => write(next)).then(
      () => {
        settle()
        toastSuccess(t(next ? 'settings.toggledOn' : 'settings.toggledOff', { name }))
      },
      (error: unknown) => {
        settle()
        toastFailure({
          title: t('settings.toggleFailed', { name }),
          error,
          t,
          detail: envErrorDetail(error, t)
        })
      }
    )
  }

  return { pending, toggle }
}
