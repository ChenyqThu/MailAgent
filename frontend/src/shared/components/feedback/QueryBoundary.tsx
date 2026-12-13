// 一次读取的四种界面：读取中、没读出来、内容可能过期、读到了（空或有内容）。按 QueryView 的
// status 各走各的分支，`empty` 只在确认读到是空时才出现，children 只在手里有内容时才渲染。
//
//   const view = useQueryView(query)
//   <QueryBoundary view={view} errorTitle={t('x.loadFailed')} empty={<EmptyState … />}>
//     {(rows) => <List rows={rows} />}
//   </QueryBoundary>

import type { ReactNode } from 'react'

import type { QueryView } from '@shared/hooks/useQueryView'

import { Skeleton } from './LoadingSkeleton'
import { QueryErrorState } from './QueryErrorState'
import { StaleDataNotice } from './StaleDataNotice'

interface QueryBoundaryProps<T> {
  view: QueryView<T>
  /** 没读出来时的标题，说清是什么没读出来。原因和「重新加载」由这里补。 */
  errorTitle: ReactNode
  /** 确认读到是空时显示什么。 */
  empty: ReactNode
  /** 读取中显示什么。默认三行骨架。 */
  pending?: ReactNode
  /** 读取中和没读出来的占位撑满所在的 flex 容器。 */
  fill?: boolean
  children: (data: T) => ReactNode
}

export function QueryBoundary<T>({
  view,
  errorTitle,
  empty,
  pending,
  fill,
  children
}: QueryBoundaryProps<T>): React.ReactElement {
  switch (view.status) {
    case 'pending':
      return <>{pending ?? <Skeleton className={fill ? 'flex-1 p-3' : 'p-3'} />}</>
    case 'error':
      return (
        <QueryErrorState
          title={errorTitle}
          error={view.error}
          onRetry={view.retry}
          retrying={view.retrying}
          fill={fill}
        />
      )
    case 'empty':
      return <>{empty}</>
    case 'stale':
      return (
        <>
          <StaleDataNotice updatedAt={view.updatedAt} onRetry={view.retry} />
          {children(view.data)}
        </>
      )
    case 'ready':
      return <>{children(view.data)}</>
  }
}
