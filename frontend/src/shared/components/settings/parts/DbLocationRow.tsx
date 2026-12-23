// 「本地数据位置」：只读显示正在用的数据库文件。有自定义位置时可以恢复默认（8 秒内可撤销）。
//
// 主进程在启动时定下用哪个文件，恢复默认要重新打开 App 才生效；这里用 nextPath 和 path 的差别
// 说明「还没生效」，不另外记状态。

import * as React from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type { DbLocation } from '@shared/api/types'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { FolderOpenIcon, RefreshCwIcon } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Surface } from '@shared/components/ui/Surface'
import { useMailApi } from '@shared/hooks/useMailApi'
import { offerUndo } from '@shared/lib/deferredCommit'
import { describeError } from '@shared/lib/describeError'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastError, toastSuccess } from '@shared/state/toast'

import { Row } from './Row'

export function DbLocationRow(): React.ReactElement | null {
  const { t } = useTranslation()
  const api = useMailApi()
  const qc = useQueryClient()
  const revealRef = React.useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = React.useState(false)
  const readLocation = api.admin?.dbLocation
  const q = useQuery({
    queryKey: qk.admin.dbLocation(),
    queryFn: () => readLocation!(),
    enabled: Boolean(readLocation),
    retry: false
  })
  // 网页版没有本机文件，不显示这一行。
  if (!readLocation) return null

  const location = q.data
  const reload = (): Promise<void> => qc.invalidateQueries({ queryKey: qk.admin.dbLocation() })

  async function handleReveal(): Promise<void> {
    try {
      if (!(await api.admin.revealDb?.())) {
        toastError(t('settings.advanced.dbPath.revealFailed'))
      }
    } catch (error) {
      toastFailure({ title: t('settings.advanced.dbPath.revealFailed'), error, t })
    }
  }

  async function handleReset({ override }: DbLocation): Promise<void> {
    if (override === null) return
    setBusy(true)
    try {
      await api.settings.set({ dbPath: null })
      await reload()
      // 「恢复默认位置」随即消失，把焦点接到旁边的按钮上。
      revealRef.current?.focus()
      if (override.problem === 'folder') {
        // 文件夹从来没有生效过，主进程也不接受把它写回去。
        toastSuccess(t('settings.advanced.dbPath.cleared'))
        return
      }
      offerUndo({
        title: t('settings.advanced.dbPath.resetDone'),
        detail: t(
          override.problem === null
            ? 'settings.advanced.dbPath.resetDoneDetail'
            : 'settings.advanced.dbPath.clearedDetail'
        ),
        undo: async () => {
          const next = await api.settings.set({ dbPath: override.path })
          if (next.dbPath !== override.path) throw new Error(`dbPath rejected: ${override.path}`)
        },
        onUndone: () => void reload()
      })
    } catch (error) {
      toastFailure({ title: t('settings.advanced.dbPath.resetFailed'), error, t })
    } finally {
      setBusy(false)
    }
  }

  if (!location) {
    const described = q.isError ? describeError(q.error, t) : null
    return (
      <Row
        label={t('settings.advanced.dbPath.label')}
        helper={t('settings.advanced.dbPath.helper')}
      >
        {described === null ? (
          <span role="status" className="text-aux text-ink-fg-2">
            {t('settings.advanced.dbPath.loading')}
          </span>
        ) : (
          <div className="flex items-center gap-2">
            <span role="alert" className="text-aux text-fail">
              {t('settings.advanced.dbPath.loadError')}
            </span>
            <Button variant="secondary" size="sm" onClick={() => void q.refetch()}>
              <RefreshCwIcon size={14} />
              {t('common.reload')}
            </Button>
            {described.details !== '' && <CopyDetailsButton details={described.details} />}
          </div>
        )}
      </Row>
    )
  }

  return (
    <Row
      label={t('settings.advanced.dbPath.label')}
      helper={
        <>
          {t('settings.advanced.dbPath.helper')}
          <LocationNotes location={location} />
        </>
      }
    >
      <div className="flex w-[260px] flex-col items-end gap-2">
        <Surface
          data-testid="db-location-path"
          className="w-full select-text break-all rounded-[var(--r-ctl)] px-2.5 py-1.5 font-mono text-aux text-ink-fg"
        >
          {location.path}
        </Surface>
        <div className="flex flex-wrap justify-end gap-2">
          <Button ref={revealRef} variant="secondary" size="sm" onClick={() => void handleReveal()}>
            <FolderOpenIcon size={14} />
            {t('settings.advanced.dbPath.reveal')}
          </Button>
          {location.override !== null && location.source !== 'env' && (
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => void handleReset(location)}
            >
              {t('settings.advanced.dbPath.reset')}
            </Button>
          )}
        </div>
      </div>
    </Row>
  )
}

/** 路径下面的说明：为什么用这个文件、改动什么时候生效、恢复默认会发生什么。 */
function LocationNotes({ location }: { location: DbLocation }): React.ReactElement {
  const { t } = useTranslation()
  const { override, path, nextPath, defaultPath, defaultExists, source, exists } = location
  const notes: string[] = []
  if (source === 'env') {
    notes.push(t('settings.advanced.dbPath.fromEnv'))
  } else if (source === 'settings' && !exists) {
    // 启动后文件才不见的：这次启动仍指着它，没有改用默认位置。
    notes.push(t('settings.advanced.dbPath.gone'))
  } else if (override !== null && override.problem !== null) {
    notes.push(t(`settings.advanced.dbPath.problem.${override.problem}`, { path: override.path }))
  }
  if (nextPath !== path) notes.push(t('settings.advanced.dbPath.pending', { path: nextPath }))
  // 默认位置没有库时，恢复默认等于从空库重新同步，动手前和生效前都要看得到。
  if (path !== defaultPath && source === 'settings' && !defaultExists) {
    notes.push(t('settings.advanced.dbPath.defaultEmpty'))
  }
  return (
    <>
      {notes.map((note) => (
        <p key={note} className="mt-1 break-words text-aux text-warn">
          {note}
        </p>
      ))}
    </>
  )
}
