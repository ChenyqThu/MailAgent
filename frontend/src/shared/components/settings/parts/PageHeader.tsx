// 设置子页的页头：标题、一句说明，左边留给插图，右边放整页的操作。
// 正文容器已经限宽并留了左右边距，这里去掉公共页头自带的那一份。

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { PageHeader as UiPageHeader } from '@shared/components/ui/PageHeader'
import { cn } from '@shared/lib/cn'
import type { SettingsPageId } from '@shared/lib/settingsPages'

import { settingsPageIntroKey, settingsPageTitleKey } from '../settingsTabMeta'

interface PageHeaderProps {
  page: SettingsPageId
  illustration?: React.ReactNode
  actions?: React.ReactNode
  className?: string
}

export function PageHeader({
  page,
  illustration,
  actions,
  className
}: PageHeaderProps): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div className={cn('flex items-center gap-4', className)}>
      {illustration}
      <UiPageHeader
        width="full"
        title={t(settingsPageTitleKey(page))}
        description={t(settingsPageIntroKey(page))}
        actions={actions}
        className="min-w-0 flex-1 p-0"
      />
    </div>
  )
}
