import { useTranslation } from 'react-i18next'

import { cn } from '@shared/lib/cn'
import { PanelRightIcon } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useSessionInspector } from './inspectorContext'

export interface InspectorTogglePillProps {
  /** 只留图标，给窄的标题栏和图标成排的操作条用。 */
  readonly compact?: boolean
  /** 没有内容也显示。默认空对话里不显示。 */
  readonly always?: boolean
  readonly className?: string
}

/** 开关对话工作区的按钮。 */
export function InspectorTogglePill({
  compact = false,
  always = false,
  className
}: InspectorTogglePillProps): React.JSX.Element | null {
  const { t } = useTranslation()
  const inspector = useSessionInspector()
  if (!inspector) return null

  const count = inspector.snapshot.totalItems
  if (count === 0 && !inspector.open && !always) return null

  const label = t('chat.inspector.toggle')
  return (
    <HoverTip asChild side="bottom" text={label} shortcut="inspectorToggle">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-testid="inspector-toggle-pill"
        aria-label={`${label} (${count})`}
        aria-expanded={inspector.open}
        onClick={inspector.toggle}
        className={cn(
          'relative text-ink-fg-2',
          compact && 'w-7 shrink-0 px-0',
          inspector.open && 'bg-ink-fg/[0.08] text-ink-fg',
          className
        )}
      >
        <PanelRightIcon />
        {!compact && (
          <>
            <span>{label}</span>
            {count > 0 && <span className="font-normal tabular-nums">{count}</span>}
          </>
        )}
        {compact && !inspector.open && inspector.snapshot.artifacts.length > 0 && (
          <span aria-hidden className="absolute right-1 top-1 size-1.5 rounded-full bg-coral/100" />
        )}
      </Button>
    </HoverTip>
  )
}
