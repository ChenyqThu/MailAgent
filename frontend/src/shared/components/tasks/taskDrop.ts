import { TASK_DROP_INBOX } from '../matters/move/taskDrag'
import type { TaskGroup } from './taskRows'

/** 按事项分组时，任务可以拖到哪一组上；别的分法没有「放到哪」这回事。 */
export function groupDropId({ label }: TaskGroup): string | null {
  if (label.by !== 'matter' || label.matter === null) return null
  return label.matter.builtin === 'inbox' ? TASK_DROP_INBOX : label.matter.publicId
}
