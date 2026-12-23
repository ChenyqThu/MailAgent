// UserMdCompileSection — M3c 偏好编译触发面

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'

import { useMailApi } from '@shared/hooks/useMailApi'
import { toastSuccess } from '@shared/state/toast'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import type { CompileUserMdResult } from '@shared/api/types'
import { Button } from '@shared/components/ui/button'
import { Surface } from '@shared/components/ui/Surface'

import { Section } from '../parts/Section'
import { fetchUserMdCompileEnabled } from './shared'

export function UserMdCompileSection(): React.ReactElement | null {
  const { t } = useTranslation()
  const api = useMailApi()

  // All hooks must run unconditionally before any early return.
  const [compiling, setCompiling] = React.useState(false)
  const [result, setResult] = React.useState<CompileUserMdResult | null>(null)
  const [rollingBack, setRollingBack] = React.useState(false)

  const { data: enabled } = useQuery<boolean>({
    queryKey: qk.chat.config('userMdCompileEnabled'),
    queryFn: fetchUserMdCompileEnabled,
    staleTime: 30_000,
    retry: false
  })

  // flag-off（false / undefined）→ 字节级不渲染（DOM 无此区块）。
  if (!enabled) return null

  async function handleCompile(): Promise<void> {
    setCompiling(true)
    setResult(null)
    try {
      const r = await api.chat.compileUserMd()
      setResult(r)
    } catch (error) {
      toastFailure({ title: t('settings.userMdCompile.compileError'), error, t })
    } finally {
      setCompiling(false)
    }
  }

  async function handleRollback(): Promise<void> {
    if (!result) return
    setRollingBack(true)
    try {
      await api.chat.rollbackProfileDoc({ name: 'user', toHash: result.beforeHash })
      setResult(null)
      toastSuccess(t('settings.userMdCompile.rolledBackToast'))
    } catch (error) {
      toastFailure({ title: t('settings.userMdCompile.rollbackError'), error, t })
    } finally {
      setRollingBack(false)
    }
  }

  return (
    <Section title={t('settings.userMdCompile.title')} helper={t('settings.userMdCompile.desc')}>
      <div className="space-y-3 py-2.5">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void handleCompile()}
          pending={compiling}
          pendingLabel={t('settings.userMdCompile.compiling')}
          disabled={rollingBack}
        >
          {t('settings.userMdCompile.button')}
        </Button>

        {result && !result.changed ? (
          <p className="text-aux text-ink-fg-2">{t('settings.userMdCompile.noChange')}</p>
        ) : null}

        {result && result.changed ? (
          <div className="space-y-2">
            <p className="text-aux text-ink-fg-2">{t('settings.userMdCompile.diffLabel')}</p>
            <Surface>
              <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-aux leading-snug text-ink-fg-2">
                {result.before.trim()}
              </pre>
            </Surface>
            <Surface>
              <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-aux leading-snug text-ink-fg">
                {result.after.trim()}
              </pre>
            </Surface>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void handleRollback()}
              pending={rollingBack}
              pendingLabel={t('settings.userMdCompile.rollingBack')}
            >
              {t('settings.userMdCompile.rollback')}
            </Button>
          </div>
        ) : null}
      </div>
    </Section>
  )
}
