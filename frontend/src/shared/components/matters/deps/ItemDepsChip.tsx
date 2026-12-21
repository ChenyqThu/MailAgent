// 行动项行上的依赖提示：被没完成的前置挡住时一个芯片，前置都完成后一句「可以开始」。
// 标题是用户或助手写的文字，一律当纯文本渲染，不解析链接和 Markdown。

import { useTranslation } from 'react-i18next'

import { HoverTip } from '@shared/components/ui/HoverTip'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'

import { blockedSentence, blockersTip, type ItemDep } from './itemDepsModel'

export function ItemDepsChip({
  blockers
}: {
  blockers: readonly ItemDep[]
}): React.ReactElement | null {
  const { t } = useTranslation()
  const microCls = useCjkMonoSwap('text-micro')
  if (blockers.length === 0) return null
  return (
    <HoverTip asChild multiline text={blockersTip(blockers, t)}>
      <span
        data-testid="item-deps-chip"
        // 可聚焦，键盘也能看到全部前置
        tabIndex={0}
        className={cn(
          'inline-block min-w-0 max-w-[18rem] truncate rounded-[var(--r-ctl)] border border-warn/30 px-2 py-0.5 text-warn',
          microCls
        )}
      >
        {blockedSentence(blockers, t)}
      </span>
    </HoverTip>
  )
}

/** 前置都完成、归属是助手、还没开跑的那一条 */
export function ItemDepsReady(): React.ReactElement {
  const { t } = useTranslation()
  const microCls = useCjkMonoSwap('text-micro')
  return (
    <span data-testid="item-deps-ready" className={cn('text-ok', microCls)}>
      {t('assistant.task.deps.ready')}
    </span>
  )
}
