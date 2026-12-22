import { useTranslation } from 'react-i18next'

import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { StaleDataNotice } from '@shared/components/feedback/StaleDataNotice'

import { MattersWorkspaceSkeleton } from '../matters/MatterSkeleton'
import { useMatterFlags } from '../matters/hooks'
import { TasksBoard } from './TasksBoard'
import { useMatterTasks } from './useMatterTasks'

/** 事项功能的总闸管着这一页：关着时什么都不画，和事项页一样。 */
export function TasksPage(): React.ReactElement | null {
  const { t } = useTranslation()
  const { mattersEnabled, matterAgentEnabled, flagsPending, flagsError, refetchFlags } =
    useMatterFlags()
  if (mattersEnabled) return <Loaded assistantAvailable={matterAgentEnabled} />
  if (flagsPending) return <MattersWorkspaceSkeleton />
  if (flagsError) {
    return (
      <QueryErrorState
        fill
        title={t('matters.error.flagsTitle')}
        hint={t('matters.error.flagsHint')}
        onRetry={refetchFlags}
      />
    )
  }
  return null
}

function Loaded({ assistantAvailable }: { assistantAvailable: boolean }): React.ReactElement {
  const { t } = useTranslation()
  const tasks = useMatterTasks()
  const retry = (): void => void tasks.refetch()
  if (tasks.isError && tasks.data === undefined) {
    return (
      <QueryErrorState
        fill
        title={t('tasks.error.title')}
        hint={t('tasks.error.hint')}
        error={tasks.error}
        onRetry={retry}
      />
    )
  }
  return (
    <TasksBoard
      list={tasks.isPending ? undefined : tasks.data}
      onRefetch={() => tasks.refetch().then(({ data, isError }) => (isError ? undefined : data))}
      assistantAvailable={assistantAvailable}
      notice={
        tasks.isError ? (
          <StaleDataNotice className="mx-3 mt-1" updatedAt={tasks.dataUpdatedAt} onRetry={retry} />
        ) : null
      }
    />
  )
}
