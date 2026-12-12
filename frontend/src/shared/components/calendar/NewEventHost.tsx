// 新建日程表单，全局单实例：日历页（工具栏、N、双击、空态按钮）、邮件「为这封邮件新建日程」
// 和 ⌘K 都经 openNewEvent 打开它。Windows 上没有日历界面，不挂。

import { calendarUiEnabled, detectUiPlatform } from '@shared/lib/mailBackend'
import { closeNewEvent, openNewEvent, useNewEventStore } from '@shared/state/new-event'

import { EventFormModal } from './EventFormModal'

const resume = (): void => openNewEvent({ resumeDraft: true })

export function NewEventHost(): React.ReactElement | null {
  const request = useNewEventStore((s) => s.request)
  if (!calendarUiEnabled(detectUiPlatform())) return null
  return (
    <EventFormModal
      open={request !== null}
      onClose={closeNewEvent}
      occurrence={null}
      defaultStart={request?.start}
      defaultAllDay={request?.allDay}
      prefill={request ?? undefined}
      resumeDraft={request?.resumeDraft}
      onResume={resume}
    />
  )
}
