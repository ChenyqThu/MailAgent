// 设置项旁边的保存状态：「保存中 / 已保存 / 保存失败」。成功只在这里说，不弹提示；失败另有提示说明原因。

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { cn } from '@shared/lib/cn'

import type { SaveStatus } from './saveStatus'

const TONE: Record<Exclude<SaveStatus, 'idle'>, string> = {
  saving: 'text-ink-fg-3',
  saved: 'text-ok',
  failed: 'text-fail'
}

export function SavedIndicator({ status }: { status: SaveStatus }): React.ReactElement {
  const { t } = useTranslation()
  // 淡出期间继续显示上一句，不然文字会先消失、只剩空白在淡出。
  const [shown, setShown] = React.useState<Exclude<SaveStatus, 'idle'> | null>(null)
  if (status !== 'idle' && status !== shown) setShown(status)
  return (
    <span aria-live="polite" className="shrink-0 font-sans text-aux">
      {shown !== null && (
        <span
          aria-hidden={status === 'idle'}
          className={cn(
            'transition-opacity duration-150',
            status === 'idle' ? 'opacity-0' : 'opacity-100',
            TONE[shown]
          )}
        >
          {t(`settings.envField.${shown}`)}
        </span>
      )}
    </span>
  )
}
