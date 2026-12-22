// 放到稍后的一条建议：说清楚什么时候再提，也可以现在就处理。

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import {
  declineSuggestion,
  organizeSuggestion,
  startSuggestion,
  undoSuggestion,
  type AssistantOwner
} from '@shared/api/assistant'
import { Button } from '@shared/components/ui/button'
import { offerUndo } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import type { LaterSuggestionDto } from '@shared/types/openapi.gen'

import { refreshMatter } from '../matters/matterMutation'
import { toastMatterFailure } from '../matters/matterWriteErrorText'
import { laterUntilText } from './laterText'
import { useTasksView } from './tasksStore'

type Choice = AssistantOwner | 'organize' | 'decline'

export function TaskLaterDetail({
  suggestion,
  assistantAvailable,
  now,
  locale
}: {
  suggestion: LaterSuggestionDto
  assistantAvailable: boolean
  now: number
  locale: string
}): React.ReactElement {
  const { t } = useTranslation()
  const client = useQueryClient()
  const { id, title, why, next_step: nextStep, later_until_ms: until } = suggestion
  const answer = useMutation({
    mutationFn: (choice: Choice) =>
      choice === 'decline'
        ? declineSuggestion(id)
        : choice === 'organize'
          ? organizeSuggestion(id)
          : startSuggestion(id, choice),
    onSuccess: ({ suggestion: done, dispatch_error_code: dispatchError }, choice) => {
      const matterId = done.started_matter_public_id ?? suggestion.matter_public_id
      const refresh = (): void => {
        if (matterId) void refreshMatter(client, matterId)
        else void client.invalidateQueries({ queryKey: qk.matters.tasks() })
      }
      refresh()
      if (choice === 'decline' || choice === 'organize') return
      if (done.started_item_id !== null) useTasksView.getState().select(done.started_item_id)
      offerUndo({
        title: t(choice === 'agent' ? 'tasks.later.handed' : 'tasks.later.started', { title }),
        undo: () => undoSuggestion(id),
        onUndone: refresh
      })
      if (dispatchError) {
        toastFailure({
          title: t('matters.assistant.owner.dispatchFailed'),
          error: null,
          t,
          detail: null
        })
      }
    },
    onError: (error) => toastMatterFailure(t('matters.toast.saveFailed'), error, t)
  })
  const button = (choice: Choice, label: string): React.ReactElement => (
    <Button
      size="sm"
      variant={choice === 'decline' || choice === 'me' ? 'ghost' : 'default'}
      pending={answer.isPending && answer.variables === choice}
      disabled={answer.isPending}
      onClick={() => answer.mutate(choice)}
    >
      {label}
    </Button>
  )
  return (
    <div className="space-y-3 rounded-[var(--r-card)] bg-[var(--surface-card)] px-5 py-4">
      {until !== null ? (
        <p className="text-aux text-ink-fg-2">
          {t('tasks.later.until', { time: laterUntilText(until, now, locale) })}
        </p>
      ) : null}
      {why ? <p className="break-words text-body text-ink-fg">{why}</p> : null}
      {nextStep ? <p className="break-words text-aux text-ink-fg-2">{nextStep}</p> : null}
      <div className="flex flex-wrap items-center gap-1.5">
        {suggestion.kind === 'organize' ? (
          button('organize', t('decisions.option.organize'))
        ) : (
          <>
            {assistantAvailable ? button('agent', t('decisions.option.startAgent')) : null}
            {button('me', t('decisions.option.startMe'))}
          </>
        )}
        {button('decline', t('decisions.option.decline'))}
      </div>
    </div>
  )
}
