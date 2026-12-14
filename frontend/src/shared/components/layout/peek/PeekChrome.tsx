// peek 浮层里各域清单的共用件（task 09-01-sidebar-fluid-optimization）。
//
// 三个投影变体（邮件 / 通讯录 / 对话）没有自己的页头，用这里的 41px 头 + 骨架 + 空态；
// 走同一组件的域（事项 / 团队 / 报告）与 nav 域（DomainPanel）自带页头，不用。
// 清单按 isPending → isError → 空 的顺序判断：读失败用 PeekError，不落进 PeekEmpty。
// 刷新失败但手里还有上一次的数据时照常显示旧列表（浮层只是看一眼，不再加过期提示）。

import { useTranslation } from 'react-i18next'
import { RefreshCw } from 'lucide-react'

import { Button } from '@shared/components/ui/button'

export interface PeekListProps {
  /** 点行导航后关闭浮层（导航本身由各清单自己做）。 */
  onNavigate(): void
}

export function PeekHeader({ title, meta }: { title: string; meta?: string }): React.ReactElement {
  return (
    <div className="nav-panel-header gap-1.5">
      <span className="flex-1 min-w-0 text-[13px] font-semibold text-ink-fg truncate">{title}</span>
      {meta !== undefined && meta !== '' && (
        <span className="shrink-0 text-micro font-mono text-ink-fg-3">{meta}</span>
      )}
    </div>
  )
}

/** 未访问过的域：先骨架后到数据（30px 灰条 × 8）。 */
export function PeekSkeleton(): React.ReactElement {
  return (
    <div className="nav-peek-skeleton" aria-hidden="true" data-nav-peek-skeleton>
      {Array.from({ length: 8 }, (_, i) => (
        <i key={i} />
      ))}
    </div>
  )
}

export function PeekEmpty({ text }: { text: string }): React.ReactElement {
  return <div className="px-4 py-6 text-center text-aux text-ink-fg-3">{text}</div>
}

/** 清单没读出来：一句话 + 「重新加载」（调对应 query 的 refetch）。不传 `text` 用各域共用的文案。 */
export function PeekError({
  text,
  onReload
}: {
  text?: string
  onReload(): void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-6 text-center">
      <span className="text-aux text-ink-fg-2">{text ?? t('nav.peekError')}</span>
      <Button variant="secondary" size="sm" onClick={onReload}>
        <RefreshCw strokeWidth={2} />
        {t('common.reload')}
      </Button>
    </div>
  )
}
