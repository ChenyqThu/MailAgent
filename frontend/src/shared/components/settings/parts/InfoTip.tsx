// 标题旁的小图标，悬停或键盘聚焦时显示补充说明。只放影响结果、但不必一直占着版面的限制。

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { Info } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'

export function InfoTip({ about, text }: { about: string; text: string }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <HoverTip asChild multiline text={text}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={t('settings.moreInfo', { label: about })}
        className="-my-1 ml-0.5 size-6 px-0 align-middle text-ink-fg-2 [&_svg]:size-3.5"
      >
        <Info aria-hidden />
      </Button>
    </HoverTip>
  )
}
