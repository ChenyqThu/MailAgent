// 事项页「状态」标签里的「助手正在做」：每个派发一份步骤流，标题用行动项标题。
// 跑完收成一行摘要；等回答的那一份带「去回答」，点了把这条派发的卡提到「需要我」最前。
// 没有运行时整节不显示。
//
// 步骤标题、工作说明、行动项标题都来自模型或用户，只当纯文本渲染（阶段 1B 契约 S5）。

import { useTranslation } from 'react-i18next'

import { ActivityStepList } from '@shared/agent-activity'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'

import { MatterSectionLabel } from '../detail/MatterDetailControls'
import type { MatterRunStepsEntry } from '../steps/runSteps'

export function MatterAssistantWork({
  entries,
  itemTitles,
  onGoAnswer
}: {
  entries: readonly MatterRunStepsEntry[]
  /** 行动项编号到标题 */
  itemTitles: ReadonlyMap<number, string>
  onGoAnswer(dispatchId: number): void
}): React.ReactElement | null {
  const { t } = useTranslation()
  const metaCls = useCjkMonoSwap('text-meta')
  if (entries.length === 0) return null
  return (
    <section data-testid="matter-assistant-work">
      <MatterSectionLabel>{t('matters.assistant.workTitle')}</MatterSectionLabel>
      <div className="divide-y divide-ink-border-soft overflow-hidden rounded-[var(--r-card)] border border-ink-border-soft bg-ink-1/65">
        {entries.map((entry) => (
          <div key={entry.dispatchId} data-dispatch={entry.dispatchId} className="px-4 py-3">
            <div className="flex min-h-5 items-center gap-2">
              <span className={cn('min-w-0 flex-1 truncate text-ink-fg', metaCls)}>
                {itemTitles.get(entry.itemId)}
              </span>
              {entry.outcome === 'awaiting_input' ? (
                <button
                  type="button"
                  data-go-answer=""
                  onClick={() => onGoAnswer(entry.dispatchId)}
                  className={cn(
                    'shrink-0 rounded-[var(--r-ctl)] px-1 font-medium text-coral hover:bg-coral/10',
                    metaCls
                  )}
                >
                  {t('agentActivity.goAnswer')}
                </button>
              ) : null}
            </div>
            <ActivityStepList
              run={entry.run}
              claimKey={`matter-run:${entry.dispatchId}`}
              className="mt-1"
            />
          </div>
        ))}
      </div>
    </section>
  )
}
