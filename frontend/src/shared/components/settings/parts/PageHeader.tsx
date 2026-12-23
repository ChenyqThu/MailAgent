// 设置子页的页头：插图、标题、一句说明，右边放整页的操作。
// 正文容器已经限宽并留了左右边距，这里去掉公共页头自带的那一份。

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { PageHeader as UiPageHeader } from '@shared/components/ui/PageHeader'
import { cn } from '@shared/lib/cn'
import type { SettingsPageId } from '@shared/lib/settingsPages'

import { PageScene, type PageSceneHandle } from '../PageScene'
import { settingsPageIntroKey, settingsPageTitleKey } from '../settingsTabMeta'

interface PageHeaderProps {
  page: SettingsPageId
  actions?: React.ReactNode
  className?: string
}

export function PageHeader({ page, actions, className }: PageHeaderProps): React.ReactElement {
  const { t } = useTranslation()
  const scene = React.useRef<PageSceneHandle>(null)
  return (
    <div
      className={cn('flex items-center gap-[18px] [container-type:inline-size]', className)}
      onPointerEnter={() => scene.current?.play()}
    >
      {/* 说明一行不足 20 个汉字就收起插图：插图 168、间距 18、说明 260，有操作时再给操作留 314。 */}
      <PageScene
        ref={scene}
        id={page}
        className={cn(
          'hidden',
          actions == null
            ? '[@container_(min-width:446px)]:flex'
            : '[@container_(min-width:760px)]:flex'
        )}
      />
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
