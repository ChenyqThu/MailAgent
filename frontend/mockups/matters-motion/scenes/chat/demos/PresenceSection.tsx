// 第 4 段：回合头像行。
// 现在：真实的 TurnPresenceRow。28 px 头像只换表情，文案硬切，完成时庆祝 2.5 秒再淡出。
// 改后：头像外面叠原型的指示层（在看、在做、卡住、出错各不相同），文案上移换句，
// 进行中的句子流光、离场的旧句改成静态；等待批准时只有圆点，不写字（聊天侧的规矩，不变）。
// 28 px 的头像在原型部件里没有这一档，右栏用 32 px 的标记缩到 0.875 倍近似，界面上标明。

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'

import { toolTitleKey } from '@shared/components/chat/tool_steps'
import { CELEBRATE_HOLD_MS, TurnPresenceRow } from '@shared/assistant/components/TurnPresence'
import type { TurnStage } from '@shared/assistant/runtime/useTurnStage'
import { cn } from '@shared/lib/cn'

import { AssistantMark, type AssistantState } from '../../../parts/AssistantMark'
import { useLabMotion, useLabSequence, useReplay } from '../../../lab'
import { useChatLocale } from '../host'
import { Shim, Stopwatch } from '../replicas'
import { useStepper } from '../stepper'
import { Caption, Compare, Pane, Section, StepBar, Toggle } from '../ui'

type Stage = Exclude<TurnStage, 'idle'> | 'done'

const STAGES: readonly Stage[] = [
  'connecting',
  'thinking',
  'calling-tool',
  'awaiting-approval',
  'stalled',
  'error',
  'writing',
  'done'
]

const STAGE_LABELS = [
  '连接中',
  '思考',
  '调用工具',
  '等待批准',
  '卡住',
  '出错',
  '写正文',
  '完成'
] as const

const TOOL_NAME = 'email_search_fulltext'
const ERROR_REASON = 'upstream request timed out'

const MARK_STATE: Record<Stage, AssistantState> = {
  connecting: 'checking',
  thinking: 'checking',
  'calling-tool': 'running',
  'awaiting-approval': 'waiting',
  writing: 'drafting',
  stalled: 'stuck',
  error: 'error',
  done: 'done'
}

const LIVE_STAGES: ReadonlySet<Stage> = new Set([
  'connecting',
  'thinking',
  'calling-tool',
  'writing',
  'stalled'
])

/** 离场的旧句改成静态，换句的一瞬间不会有两处流光 */
function LabelLine({
  text,
  shimmer,
  tone
}: {
  text: string
  shimmer: boolean
  tone: 'normal' | 'fail'
}): React.JSX.Element {
  const present = useIsPresent()
  const m = useLabMotion()
  return (
    <motion.span
      className={cn('block truncate', tone === 'fail' && 'text-aux text-fail')}
      initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={m.reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
      transition={m.reduced ? m.fade : m.spring('swap')}
    >
      {tone === 'fail' ? text : <Shim on={shimmer && present} shiny text={text} />}
    </motion.span>
  )
}

function PresenceAfter({ stage, size }: { stage: Stage; size: 28 | 32 }): React.JSX.Element | null {
  const { t } = useTranslation()
  const m = useLabMotion()
  const seq = useLabSequence()
  const [phase, setPhase] = useState<'live' | 'fading' | 'gone'>('live')
  const [prevStage, setPrevStage] = useState<Stage>(stage)
  if (prevStage !== stage) {
    setPrevStage(stage)
    setPhase(stage === 'done' && m.reduced ? 'gone' : 'live')
  }

  // 完成：先停一会儿，再淡出整行。节拍和聊天侧一致；减少动效时不庆祝、不淡出，行直接消失
  useEffect(() => {
    if (stage !== 'done' || m.reduced) return
    return seq.after(CELEBRATE_HOLD_MS, () => setPhase('fading'))
  }, [stage, m.reduced, seq])

  const toolKey = toolTitleKey(TOOL_NAME)
  const tool = toolKey === null ? TOOL_NAME : t(toolKey)
  let text: string | null = null
  let shimmer = false
  let tone: 'normal' | 'fail' = 'normal'
  switch (stage) {
    case 'connecting':
      text = t('chat.runStatus.connecting')
      shimmer = true
      break
    case 'thinking':
      text = t('chat.status.thinking', { name: 'AI' })
      shimmer = true
      break
    case 'calling-tool':
      text = t('chat.runStatus.callingTool', { tool })
      shimmer = true
      break
    case 'writing':
      text = t('chat.runStatus.writing')
      shimmer = true
      break
    case 'stalled':
      text = t('chat.status.waiting')
      break
    case 'error':
      text = `${t('chat.status.error')} · ${ERROR_REASON}`
      tone = 'fail'
      break
    default:
      text = null
  }

  if (phase === 'gone') return null
  const scaled = size === 28
  return (
    <motion.div
      data-testid="turn-presence-after"
      data-stage={stage}
      className="flex items-center gap-2 text-ink-fg-3"
      initial={false}
      animate={{ opacity: phase === 'fading' ? 0 : 1 }}
      transition={m.reduced ? m.instant : m.tween('reveal')}
      onAnimationComplete={() => {
        if (phase === 'fading') setPhase('gone')
      }}
    >
      <span
        className={cn('relative inline-block shrink-0', scaled ? 'h-7 w-7' : 'h-8 w-8')}
        data-mark-size={size}
      >
        <span className={cn(scaled && 'absolute left-0 top-0 origin-top-left scale-[0.875]')}>
          <AssistantMark state={MARK_STATE[stage]} size={32} />
        </span>
      </span>
      <span className="relative inline-grid min-w-0 overflow-hidden text-aux">
        <AnimatePresence mode="popLayout" initial={false}>
          {text !== null && <LabelLine key={text} text={text} shimmer={shimmer} tone={tone} />}
        </AnimatePresence>
      </span>
      <Stopwatch live={LIVE_STAGES.has(stage)} />
    </motion.div>
  )
}

function PresenceNow({ stage }: { stage: Stage }): React.JSX.Element {
  const idle = stage === 'done'
  const real: TurnStage = idle ? 'idle' : stage
  return (
    <TurnPresenceRow
      stage={real}
      stallLevel={1}
      completed={idle}
      toolName={TOOL_NAME}
      errorReason={ERROR_REASON}
    />
  )
}

export function PresenceSection(): React.JSX.Element {
  const st = useStepper([1800, 2200, 2200, 2200, 2200, 2200, 2200, 3600])
  useReplay(st.play)
  const zh = useChatLocale()
  const [size, setSize] = useState<'28' | '32'>('28')
  const stage = STAGES[st.step] ?? 'connecting'

  return (
    <Section
      id="presence"
      title="回合头像行"
      desc="头像和文案怎么表达回合走到了哪一阶段，完成时怎么收尾。"
      onFirstView={st.play}
    >
      <StepBar
        stepper={st}
        labels={STAGE_LABELS}
        extra={
          <Toggle
            label="头像"
            value={size}
            onChange={setSize}
            options={[
              { value: '28', label: '28（32 缩小近似）' },
              { value: '32', label: '32' }
            ]}
          />
        }
      />
      <Compare
        left={
          <Pane side="now" title="现在" badge="真实组件" minHeight={96}>
            {zh && <PresenceNow key={st.epoch} stage={stage} />}
          </Pane>
        }
        right={
          <Pane side="after" title="改后" badge="原型部件" minHeight={96}>
            {zh && <PresenceAfter key={st.epoch} stage={stage} size={size === '28' ? 28 : 32} />}
          </Pane>
        }
      />
      <Caption>
        原型的助手标记只有 16、22、32、48 四档，没有 28：右栏选 28 时是 32 的标记缩到 0.875
        倍，指示层的线宽和圆点也一起缩，只是近似。
        等待批准时右栏只有角标圆点，不写字；卡住和出错是静态文字，不流光。完成后停留的时长沿用聊天侧的
        2.5 秒；
        左栏的庆祝只在从进行中的阶段落到完成时出现，从「出错」跳到「完成」不庆祝，这是聊天侧本来的行为。
      </Caption>
    </Section>
  )
}
