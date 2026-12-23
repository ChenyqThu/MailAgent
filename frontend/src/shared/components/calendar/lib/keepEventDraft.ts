import type { TFunction } from 'i18next'

import { useToastStore } from '@shared/state/toast'

import { saveEventDraft, type EventFormDraft } from './eventFormDrafts'

/** 没保存就关掉：内容存成草稿，提示里能接着写（不是撤销，不进 ⌘Z）。 */
export function keepEventDraft(
  key: string,
  values: EventFormDraft,
  t: TFunction,
  onResume: (() => void) | undefined
): void {
  saveEventDraft(key, values)
  useToastStore.getState().push({
    title: t('calendar.form.draft.kept', '已收起未保存的日程「{title}」', {
      title: values.summary.trim().slice(0, 30) || t('calendar.shared.untitled', '未命名日程')
    }),
    ttlMs: 6000,
    ...(onResume
      ? { action: { label: t('calendar.form.draft.resume', '继续编辑'), onClick: onResume } }
      : {})
  })
}
