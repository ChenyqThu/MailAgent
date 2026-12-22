// 列表里不是任务的那几种：整件事项的决策卡、放到稍后的建议、正在加的一条。样子和任务行一样。

import type { ReactNode } from 'react'

import { cn } from '@shared/lib/cn'

import { TASK_ROW_ATTR } from '../matters/detail/taskFocus'
import type { TaskKey } from './tasksStore'

export function PlainTaskRow({
  rowKey,
  icon,
  title,
  line,
  end,
  current,
  onActivate
}: {
  rowKey: TaskKey
  icon: ReactNode
  title: string
  line: ReactNode
  end?: ReactNode
  current: boolean
  onActivate(): void
}): React.ReactElement {
  return (
    <div
      // 整行都能点；键盘和读屏走标题那颗按钮。
      onClick={(event) => {
        if (!(event.target as Element).closest('button')) onActivate()
      }}
      className={cn(
        'flex cursor-default items-center gap-[5px] rounded-[var(--r-card)] pl-[5px] pr-2.5 transition-colors duration-fast ease-standard',
        current ? '[background-image:var(--sel-wash)]' : 'hover:bg-ink-fg/[0.04]'
      )}
    >
      <span className="grid size-7 shrink-0 place-items-center text-ink-fg-2">{icon}</span>
      <div className="min-w-0 flex-1 py-[7px]">
        {/* eslint-disable-next-line mailagent/no-raw-control -- 和同一列里的任务行（MatterTaskRow）一个样子，那边换成 ListRow 时一起换 */}
        <button
          type="button"
          {...{ [TASK_ROW_ATTR]: rowKey }}
          aria-current={current || undefined}
          onClick={onActivate}
          className="block w-full truncate rounded-[var(--r-ctl)] text-left text-body leading-5 text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
        >
          {title}
        </button>
        <p className="truncate text-aux text-ink-fg-3">{line}</p>
      </div>
      <span className="flex shrink-0 items-center gap-2.5 text-meta tabular-nums text-ink-fg-3">
        {end}
      </span>
    </div>
  )
}
