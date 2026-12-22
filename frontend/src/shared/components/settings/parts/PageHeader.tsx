// 设置分节的页面标题。正文容器已经限宽并留了左右边距，这里只去掉公共页头自带的那一份。

import * as React from 'react'

import { PageHeader as UiPageHeader } from '@shared/components/ui/PageHeader'
import { cn } from '@shared/lib/cn'

interface PageHeaderProps {
  title: React.ReactNode
  description?: React.ReactNode
  className?: string
}

export function PageHeader({ title, description, className }: PageHeaderProps): React.ReactElement {
  return (
    <UiPageHeader
      width="full"
      title={title}
      description={description || undefined}
      className={cn('mb-6 px-0 pb-0 pt-0', className)}
    />
  )
}
