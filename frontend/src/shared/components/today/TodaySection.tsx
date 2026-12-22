// 今日页的一节：标题行加内容。有内容时展开进来，没有了收起再消失。

import { useTranslation } from 'react-i18next'

import { StatusChip } from '@shared/components/feedback/StatusChip'
import { CollapsibleRegion } from '@shared/components/ui/collapsible'
import type { TodaySectionId } from '@shared/state/today-section'

export function TodaySection({
  id,
  show,
  failed,
  note,
  status,
  action,
  children
}: {
  id: TodaySectionId
  show: boolean
  /** 这一节的数据没读出来，或只读出来一部分 */
  failed: boolean
  note?: string
  /** 标题后面占满余下宽度的内容（「需要我」的牌堆动静） */
  status?: React.ReactNode
  /** 标题行最右侧的入口（「需要我」的快速添加） */
  action?: React.ReactNode
  children: React.ReactNode
}): React.ReactElement {
  const { t } = useTranslation()
  const headingId = `today-section-${id}`
  const section = (
    <section
      data-testid="today-section"
      data-section={id}
      aria-labelledby={headingId}
      className="scroll-mt-4"
    >
      <div className="mb-1.5 flex min-h-6 items-center gap-2">
        <h2 id={headingId} className="text-aux font-semibold text-ink-fg-2">
          {t(`today.nav.${id}`)}
        </h2>
        {status ?? <span className="flex-1" />}
        {failed ? (
          <StatusChip tone="warn" label={t('today.sectionFailed')} />
        ) : (
          note !== undefined && <span className="text-aux text-ink-fg-3">{note}</span>
        )}
        {action}
      </div>
      {children}
    </section>
  )
  // 牌堆飞出去的牌会超出这一栏，不能放在会裁剪的折叠区里；这一节也从不收起。
  if (id === 'decide') return <div className="pt-7">{section}</div>
  return (
    // 折叠区会裁掉超出的部分，行的悬停底色左右各多出 10px，这里先让出来。
    <CollapsibleRegion
      expanded={show}
      unmountOnExit
      className="-mx-2.5"
      bodyClassName="px-2.5 pt-7"
    >
      {section}
    </CollapsibleRegion>
  )
}
