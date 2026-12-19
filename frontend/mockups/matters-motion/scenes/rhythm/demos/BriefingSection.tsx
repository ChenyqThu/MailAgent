// 第一节：简报条。展开时下面的内容被平滑推开；正文按段显现；一旦滚动、按键或点击，立即全部显示。

import { useState } from 'react'
import { LayoutGroup, motion } from 'motion/react'

import { CATCH_UP, DECK_DECISIONS, MORNING_BRIEFING } from '../../../fixtures'
import { useLabMotion } from '../../../lab'
import {
  BriefingBar,
  BriefingPushDown,
  type BriefingAction,
  type RevealEndReason
} from '../BriefingBar'
import { CountSwap } from '../CountSwap'
import { Section, WELL_CLASS } from '../Section'
import { PressButton, Segmented } from '../ui'

type Kind = 'morning' | 'catchup'

function describe(a: BriefingAction): string {
  switch (a.type) {
    case 'next-step':
      return `下一步：${a.itemId}${a.decisionId ? ` → ${a.decisionId}` : ''}`
    case 'review-decisions':
      return `逐张过：${a.source === 'morning' ? '晨间简报' : '补课'}，${a.count} 张`
    case 'open-meeting':
      return `打开会议 ${a.meetingId}`
    case 'open-item':
      return `打开 ${a.itemId}${a.decisionId ? ` → ${a.decisionId}` : ''}`
  }
}

export function BriefingSection(): React.JSX.Element {
  const m = useLabMotion()
  const [kind, setKind] = useState<Kind>('morning')
  const [expanded, setExpanded] = useState(false)
  const [revealed, setRevealed] = useState(false)
  const [endReason, setEndReason] = useState<RevealEndReason | null>(null)
  const [playKey, setPlayKey] = useState(0)
  const [last, setLast] = useState<string | null>(null)

  const replay = (): void => {
    setRevealed(false)
    setEndReason(null)
    setPlayKey((k) => k + 1)
    setExpanded(true)
  }
  const switchKind = (k: Kind): void => {
    setKind(k)
    setRevealed(false)
    setEndReason(null)
    setPlayKey((n) => n + 1)
  }

  const status = !expanded
    ? revealed
      ? endReason === 'skipped'
        ? '已跳过'
        : '已读过'
      : '未开始'
    : revealed
      ? endReason === 'skipped'
        ? '已跳过，全部显示'
        : '已播完'
      : '播放中'

  return (
    <Section
      id="briefing"
      title="简报条"
      desc="收起时一行，展开后正文按段出现，下面的内容被平滑推开。"
      actions={
        <>
          <Segmented
            label="简报类型"
            value={kind}
            onChange={switchKind}
            options={[
              { value: 'morning', label: '晨间简报' },
              { value: 'catchup', label: '补课' }
            ]}
          />
          <PressButton onClick={() => setExpanded((v) => !v)}>
            {expanded ? '收起' : '展开'}
          </PressButton>
          <PressButton onClick={replay}>重播显现</PressButton>
        </>
      }
    >
      {/* 固定高度、自己滚动的一块「今天」：展开时下面的内容被推向框外，框本身不变。layoutScroll 让滚动中的 layout 动画位置正确 */}
      <motion.div
        layoutScroll
        className={WELL_CLASS + ' h-[540px] overflow-y-auto overscroll-contain'}
        data-testid="today-frame"
      >
        <LayoutGroup>
          {kind === 'morning' ? (
            <BriefingBar
              kind="morning"
              briefing={MORNING_BRIEFING}
              expanded={expanded}
              onExpandedChange={setExpanded}
              revealed={revealed}
              onRevealedChange={(v, reason) => {
                setRevealed(v)
                setEndReason(reason)
              }}
              playKey={playKey}
              onAction={(a) => setLast(describe(a))}
            />
          ) : (
            <BriefingBar
              kind="catchup"
              catchUp={CATCH_UP}
              expanded={expanded}
              onExpandedChange={setExpanded}
              revealed={revealed}
              onRevealedChange={(v, reason) => {
                setRevealed(v)
                setEndReason(reason)
              }}
              playKey={playKey}
              onAction={(a) => setLast(describe(a))}
            />
          )}

          <BriefingPushDown className="mt-4 space-y-4">
            <div>
              <div className="mb-1.5 flex items-center gap-2 text-micro text-ink-fg-3">
                <span>需要我</span>
                <span className="tabular-nums">
                  <CountSwap value={3} />
                </span>
              </div>
              <div className="space-y-1.5">
                {DECK_DECISIONS.slice(0, 3).map((d) => (
                  <div
                    key={d.id}
                    className="rounded-[var(--r-card)] border border-ink-border/50 bg-ink-3 px-3 py-2.5 dark:border-ink-border/30 dark:bg-ink-2"
                  >
                    <p className="truncate text-micro text-ink-fg-3">
                      {d.source.matter} · {d.source.via}
                    </p>
                    <p className="mt-0.5 text-aux font-medium text-ink-fg">{d.question}</p>
                  </div>
                ))}
              </div>
            </div>
            <div>
              <div className="mb-1.5 text-micro text-ink-fg-3">今天其余的会议和截止</div>
              <div className="space-y-1 rounded-[var(--r-card)] border border-ink-border/50 bg-ink-3 px-3 py-2.5 dark:border-ink-border/30 dark:bg-ink-2">
                {[
                  ['周四 14:00', '季度方案评审'],
                  ['周五', '预算初稿截止'],
                  ['下周一', '签采购单']
                ].map(([when, what]) => (
                  <div key={what} className="flex gap-3 text-meta text-ink-fg-1">
                    <span className="w-[68px] shrink-0 text-ink-fg-3">{when}</span>
                    {what}
                  </div>
                ))}
              </div>
            </div>
          </BriefingPushDown>
        </LayoutGroup>
      </motion.div>

      <dl className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-micro text-ink-fg-3">
        <div className="flex gap-1.5">
          <dt>展开</dt>
          <dd className="text-ink-fg-1" data-testid="brief-expanded">
            {expanded ? '是' : '否'}
          </dd>
        </div>
        <div className="flex gap-1.5">
          <dt>按段显现</dt>
          <dd className="text-ink-fg-1" data-testid="brief-reveal">
            {m.reduced && expanded ? '一次显示' : status}
          </dd>
        </div>
        <div className="flex min-w-0 gap-1.5">
          <dt>最近点击</dt>
          <dd className="truncate text-ink-fg-1" data-testid="brief-last">
            {last ?? '无'}
          </dd>
        </div>
        <p className="basis-full">显现途中点一下、按任意键或滚动：立即全部显示。</p>
      </dl>
    </Section>
  )
}
