// 事项清单列的表头：页面名称和「新建」。搜索、筛选在下面一行（MatterList）。

import { useTranslation } from 'react-i18next'
import { Plus } from 'lucide-react'

import { HoverTip } from '@shared/components/ui/HoverTip'

export function MatterViewNav({ onCreate }: { onCreate(): void }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div className="flex h-11 shrink-0 items-center pl-4 pr-2" data-matter-view-nav>
      <h1 className="min-w-0 flex-1 truncate text-body font-semibold text-ink-fg">
        {t('matters.nav')}
      </h1>
      <HoverTip asChild text={t('matters.create.title')} shortcut="mattersNew" side="bottom">
        <button
          type="button"
          onClick={onCreate}
          aria-label={t('matters.create.title')}
          className="inline-flex size-[30px] shrink-0 items-center justify-center rounded-[var(--r-ctl)] text-ink-fg-1 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.06] hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
        >
          <Plus size={16} />
        </button>
      </HoverTip>
    </div>
  )
}
