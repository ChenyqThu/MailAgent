// 事项信息卡：演示「留痕」。运行过程中某几步会改它的字段，被改的字段高亮一次后淡出，旁边标注「助手更新 · 刚刚」。
// 字段值由运行状态推出（产出到了、全部完成、受阻），不另存。

import type { ActivityRun } from '@shared/agent-activity'

import { matterById } from '../../fixtures'
import { WashField } from './WashField'

export interface MatterFieldView {
  key: string
  label: string
  value: string
  updated: boolean
}

/** 运行状态 → 事项字段。导出给想换个版式展示的人。 */
export function matterFields(
  run: ActivityRun,
  matterId: string,
  outcome: 'done' | 'blocked' | 'open' = 'open'
): MatterFieldView[] {
  const matter = matterById(matterId)
  const has = (id: string): boolean => run.outputs.some((o) => o.id === id)
  const status =
    outcome === 'done'
      ? '周四 14:00 评审，材料已备齐，3 个问题待决。'
      : outcome === 'blocked'
        ? '周四 14:00 评审，看板数据没取到，需要处理。'
        : (matter?.status ?? '')
  return [
    { key: 'status', label: '现状', value: status, updated: outcome !== 'open' },
    {
      key: 'plan',
      label: '方案',
      value: has('o-diff') ? 'v3 · 比 v2 改了 2 处，3 处待定' : 'v3 · 还没和 v2 比对',
      updated: has('o-diff')
    },
    {
      key: 'board',
      label: '看板数据',
      value: has('o-board') ? '12 家门店 · 上周' : '还没取',
      updated: has('o-board')
    },
    {
      key: 'agenda',
      label: '议程',
      value: has('o-agenda') ? '6 项议程 · 3 个待决问题' : '还没写',
      updated: has('o-agenda')
    }
  ]
}

export interface MatterInfoCardProps {
  run: ActivityRun
  matterId: string
  outcome?: 'done' | 'blocked' | 'open'
  className?: string
}

export function MatterInfoCard({
  run,
  matterId,
  outcome = 'open',
  className
}: MatterInfoCardProps): React.JSX.Element {
  const matter = matterById(matterId)
  const fields = matterFields(run, matterId, outcome)
  return (
    <section
      data-matter-card=""
      className={`run-surface run-frame rounded-[var(--r-card)] p-3 ${className ?? ''}`}
    >
      <header className="px-2 pb-1.5">
        <p className="text-micro text-ink-fg-3">事项</p>
        <h3 className="text-aux font-medium text-ink-fg">{matter?.title}</h3>
        <p className="mt-0.5 text-micro text-ink-fg-2">下一个节点 · {matter?.due}</p>
      </header>
      <div className="run-fields">
        {fields.map((f) => (
          <WashField
            key={f.key}
            label={f.label}
            value={f.value}
            updated={f.updated}
            className={f.key === 'status' ? 'run-field-wide' : undefined}
          />
        ))}
      </div>
    </section>
  )
}
