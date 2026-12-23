// 详情抽屉的头：身份（组织者、与会者，或事项、Agent 排程）、标题、关闭。

import type { ReactNode, Ref } from 'react'
import { useTranslation } from 'react-i18next'

import { X } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'

interface Props {
  role: ReactNode
  title: string
  titleRef?: Ref<HTMLHeadingElement>
  onClose: () => void
}

export function DetailHeader({ role, title, titleRef, onClose }: Props): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div className="flex shrink-0 items-start gap-2 pb-4 pl-5 pr-3 pt-3.5">
      <div className="min-w-0 flex-1">
        <div className="text-aux leading-7 text-ink-fg-2">{role}</div>
        <h2
          ref={titleRef}
          className="break-words text-subj font-semibold text-ink-fg outline-none"
          tabIndex={-1}
          data-autofocus
        >
          {title || t('calendar.shared.untitled', '未命名日程')}
        </h2>
      </div>
      <HoverTip asChild text={t('calendar.drawer.closeTitle', '关闭')} shortcut="calClose">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-7 shrink-0 px-0 text-ink-fg-2"
          onClick={onClose}
          aria-label={t('calendar.shared.closeAria', '关闭')}
        >
          <X />
        </Button>
      </HoverTip>
    </div>
  )
}
