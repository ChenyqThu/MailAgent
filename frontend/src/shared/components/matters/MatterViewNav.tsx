// 事项清单列的列表头：页面名称和「新建」。搜索、筛选在下面一行（MatterList）。
//
// 「新建」= `.list-cta`（收件箱「写邮件」同一配色）。可视文字压短成「新建」，无障碍名与悬停提示
// 仍是完整的「新建事项」。同一个动作还有 N 键和 ⌘K「新建事项」。

import { useTranslation } from 'react-i18next'
import { Plus } from 'lucide-react'

import { HoverTip } from '@shared/components/ui/HoverTip'

export function MatterViewNav({ onCreate }: { onCreate(): void }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div
      // 底色与下方 `MatterList` 的 section 同档（同一列，两段各铺一层，见 MattersWorkspace
      // 里列容器不铺底色的注释）。
      className="flex shrink-0 items-center border-b border-ink-border bg-ink-1/55 py-1.5 pl-4 pr-1.5"
      data-matter-view-nav
    >
      <h1 className="min-w-0 flex-1 truncate text-body font-semibold text-ink-fg">
        {t('matters.nav')}
      </h1>
      <HoverTip asChild text={t('matters.create.title')} shortcut="mattersNew" side="bottom">
        <button
          type="button"
          onClick={onCreate}
          aria-label={t('matters.create.title')}
          className="row list-cta relative flex h-[30px] shrink-0 items-center gap-2 rounded-[var(--r-ctl)] px-2 text-left text-body font-medium transition-colors duration-fast"
        >
          <Plus size={14} className="shrink-0" />
          <span>{t('matters.create.short')}</span>
        </button>
      </HoverTip>
    </div>
  )
}
