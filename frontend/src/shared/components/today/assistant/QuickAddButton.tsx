// 「需要我」一节标题行右侧的「快速添加」（阶段 2 契约 10.6）。只管开合，面板挂在牌堆上方。

import { useTranslation } from 'react-i18next'
import { Plus } from 'lucide-react'

import { Button } from '@shared/components/ui/button'

import { QUICK_ADD_PANEL_ID, useQuickAdd } from './quickAddStore'

export function QuickAddButton(): React.ReactElement {
  const { t } = useTranslation()
  const open = useQuickAdd((s) => s.open)
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="h-6 shrink-0 px-2"
      data-quick-add-toggle
      aria-expanded={open}
      aria-controls={open ? QUICK_ADD_PANEL_ID : undefined}
      onClick={() => {
        const store = useQuickAdd.getState()
        if (open) store.close()
        else store.openPanel()
      }}
    >
      <Plus strokeWidth={2} />
      {t('assistant.quickAdd.open')}
    </Button>
  )
}
