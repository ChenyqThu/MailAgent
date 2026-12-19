// 第 2 段：工具卡状态槽。
// 现在：转圈的图标往上滚出去，结束态的图标从下面滚进来（真实 ToolTraceCard 里的 RollSwap）。
// 改后：同一个图标原地变形，转圈的环收成对勾，失败收成方块；已拒绝和已过期沿用现有图标，淡变过去。
// 左栏直接渲染真实的 ToolTraceCard（给它整套 props，不经运行时）：已过期那一态走不通运行时，
// 转换器会丢掉 approval.resolution。

import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AnimatePresence, motion } from 'motion/react'
import {
  Ban,
  CheckSquare,
  CircleSlash,
  FileText,
  Flag,
  Link2,
  Search,
  Terminal
} from 'lucide-react'

import { classifyTool, type ToolKind } from '@shared/components/chat/tool_steps'
import { cn } from '@shared/lib/cn'
import { ToolTraceCard } from '@shared/assistant/tools/generic/ToolTraceCard'
import { describeToolError } from '@shared/assistant/tools/_cardShell.lib'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import {
  extractRepresentativeArg,
  formatToolDisplayTitle
} from '@shared/assistant/tools/toolNarration'

import { StepIcon, type StepIconState } from '../../../parts/StepIcon'
import { useLabMotion, useReplay } from '../../../lab'
import { useChatLocale } from '../host'
import { Stopwatch } from '../replicas'
import { useStepper } from '../stepper'
import { Caption, Compare, Pane, Section, StepBar, Toggle } from '../ui'

type Tone = 'live' | 'ok' | 'error' | 'denied' | 'cancelled'

interface Card {
  id: string
  tool: string
  args: Record<string, unknown>
  end: Tone | null
}

const CARDS: readonly Card[] = [
  { id: 'c1', tool: 'email_search_fulltext', args: { query: '澜山物流 报价单' }, end: 'ok' },
  { id: 'c2', tool: 'email_get', args: { message_id: 'msg-2025-0314' }, end: 'error' },
  {
    id: 'c3',
    tool: 'web_fetch',
    args: { url: 'https://example.test/lanshan/terms' },
    end: 'denied'
  },
  { id: 'c4', tool: 'web_search', args: { query: '澜山物流 燃油附加费 公告' }, end: 'cancelled' },
  { id: 'c5', tool: 'kos_query', args: { query: '澜山物流 合同 续约' }, end: null }
]

const STEPS = [
  '都在进行中',
  '第 1 张完成',
  '第 2 张失败',
  '第 3 张被拒绝',
  '第 4 张已过期'
] as const

function toneAt(card: Card, index: number, step: number): Tone {
  return card.end !== null && step > index ? card.end : 'live'
}

type TraceProps = React.ComponentProps<typeof ToolTraceCard>

function traceProps(card: Card, tone: Tone): TraceProps {
  const base: TraceProps = {
    type: 'tool-call',
    toolCallId: card.id,
    toolName: card.tool,
    args: card.args as TraceProps['args'],
    argsText: JSON.stringify(card.args),
    result: undefined,
    isError: false,
    status: { type: 'running' },
    addResult: () => {},
    resume: () => {},
    respondToApproval: async () => {}
  }
  switch (tone) {
    case 'live':
      return base
    case 'ok':
      return { ...base, result: { ok: true, count: 4 }, status: { type: 'complete' } }
    case 'error':
      return {
        ...base,
        result: { error: 'message not found' },
        isError: true,
        status: { type: 'complete' }
      }
    case 'denied':
      return {
        ...base,
        result: { error: 'Tool approval denied' },
        isError: true,
        status: { type: 'complete' },
        approval: { id: `apr-${card.id}`, approved: false, reason: '用户拒绝' }
      }
    case 'cancelled':
      return {
        ...base,
        result: { error: 'Tool approval denied' },
        isError: true,
        status: { type: 'complete' },
        approval: { id: `apr-${card.id}`, resolution: 'expired' }
      }
  }
}

// ── 右栏：同一行的版面，状态槽换成 StepIcon 变形 ─────────────────────────

const KIND_COLOR: Record<ToolKind, string> = {
  search: 'text-ink-fg-1',
  read: 'text-info',
  task: 'text-coral',
  write: 'text-coral',
  cmd: 'text-ai',
  link: 'text-ok'
}

function KindIcon({ kind }: { kind: ToolKind }): React.JSX.Element {
  switch (kind) {
    case 'read':
      return <FileText size={13} strokeWidth={2} />
    case 'task':
      return <CheckSquare size={13} strokeWidth={2} />
    case 'write':
      return <Flag size={13} strokeWidth={2} />
    case 'cmd':
      return <Terminal size={13} strokeWidth={2} />
    case 'link':
      return <Link2 size={13} strokeWidth={2} />
    default:
      return <Search size={13} strokeWidth={2} />
  }
}

const TONE_CHIP: Record<Tone, string> = {
  live: 'bg-ink-1',
  ok: 'bg-ink-1',
  error: 'bg-fail/10 text-fail',
  denied: 'bg-ink-3 text-ink-fg-3',
  cancelled: 'bg-ink-3 text-ink-fg-3'
}

const TONE_LABEL_KEY: Record<Tone, string> = {
  live: 'chat.toolStep.statusRunning',
  ok: 'chat.toolStep.statusOk',
  error: 'chat.toolStep.statusError',
  denied: 'chat.toolStep.statusDenied',
  cancelled: 'chat.toolStep.statusExpired'
}

type ReducedSwap = 'instant' | 'fade'

function stepState(tone: Tone): StepIconState | null {
  return tone === 'live' ? 'running' : tone === 'ok' ? 'done' : tone === 'error' ? 'failed' : null
}

function EndIcon({ tone }: { tone: Tone }): React.JSX.Element {
  return tone === 'cancelled' ? (
    <CircleSlash size={13} strokeWidth={2} className="text-ink-fg-3" />
  ) : (
    <Ban size={13} strokeWidth={2} className="text-ink-fg-3" />
  )
}

function StatusSlotAfter({
  tone,
  reducedSwap
}: {
  tone: Tone
  reducedSwap: ReducedSwap
}): React.JSX.Element {
  const m = useLabMotion()
  const { t } = useTranslation()
  const state = stepState(tone)

  const inner = m.reduced ? (
    // 减少动效：不变形，按所选方式换图标
    <AnimatePresence initial={false} mode="popLayout">
      <motion.span
        key={tone}
        className="col-start-1 row-start-1 grid place-items-center"
        initial={{ opacity: reducedSwap === 'fade' ? 0 : 1 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: reducedSwap === 'fade' ? 0 : 1 }}
        transition={reducedSwap === 'fade' ? m.fade : m.instant}
      >
        {state !== null ? <StepIcon state={state} size={14} /> : <EndIcon tone={tone} />}
      </motion.span>
    </AnimatePresence>
  ) : (
    // 常规：圆形图标和禁止图标叠在一起，按状态交叉淡变，圆形图标自己做形状变形
    <>
      <motion.span
        className="col-start-1 row-start-1 grid place-items-center"
        initial={false}
        animate={{ opacity: state !== null ? 1 : 0 }}
        transition={m.tween('morph')}
      >
        <StepIcon state={state ?? 'done'} size={14} />
      </motion.span>
      <motion.span
        className="col-start-1 row-start-1 grid place-items-center"
        initial={false}
        animate={{ opacity: state === null ? 1 : 0 }}
        transition={m.tween('morph')}
      >
        <EndIcon tone={tone === 'cancelled' ? 'cancelled' : 'denied'} />
      </motion.span>
    </>
  )

  return (
    <span
      className="grid w-3.5 shrink-0 place-items-center"
      role="img"
      aria-label={t(TONE_LABEL_KEY[tone])}
      data-status-slot={tone}
    >
      <span className="relative grid h-3.5 w-3.5 place-items-center">{inner}</span>
    </span>
  )
}

function RowAfter({
  card,
  tone,
  reducedSwap
}: {
  card: Card
  tone: Tone
  reducedSwap: ReducedSwap
}): React.JSX.Element {
  const { t } = useTranslation()
  const kind = classifyTool(card.tool)
  const preview = extractRepresentativeArg(card.tool, card.args)
  const muted = tone === 'denied' || tone === 'cancelled'
  // 失败说明和左栏同一来源：同一份失败结果，同一个翻译函数
  const failureReason =
    tone === 'error' ? describeToolError(traceProps(card, tone).result, t) : null
  const failure =
    tone === 'error'
      ? [t('chat.toolStep.statusError'), failureReason?.message].filter(Boolean).join(' · ')
      : null
  return (
    <div className="my-1.5 min-w-0">
      <div className="group flex w-full items-center gap-2.5 py-1 text-left">
        <span
          className={cn(
            'grid h-5 w-5 shrink-0 place-items-center rounded-md',
            TONE_CHIP[tone],
            tone === 'live' || tone === 'ok' ? KIND_COLOR[kind] : undefined
          )}
        >
          <KindIcon kind={kind} />
        </span>
        <span
          className={cn(
            'min-w-0 flex-1 truncate text-aux',
            muted ? 'text-ink-fg-3' : 'text-ink-fg'
          )}
        >
          {formatToolDisplayTitle(card.tool, t)}
          {preview ? (
            <span className="ml-1.5 rounded bg-ink-3 px-1 py-0.5 font-mono text-meta text-ink-fg-2">
              {preview}
            </span>
          ) : null}
        </span>
        <Stopwatch live={tone === 'live'} keepAfterSettle title={t('chat.toolStep.duration')} />
        <StatusSlotAfter tone={tone} reducedSwap={reducedSwap} />
      </div>
      {failure !== null && (
        <div className="flex items-center gap-1 pl-[30px]">
          <p className="min-w-0 flex-1 truncate text-meta text-fail" title={failure}>
            {failure}
          </p>
          {failureReason !== null && failureReason.details !== '' && (
            <CopyDetailsButton details={failureReason.details} />
          )}
        </div>
      )}
    </div>
  )
}

export function SlotSection(): React.JSX.Element {
  const st = useStepper([2200, 2200, 2200, 2200, 1500])
  useReplay(st.play)
  const zh = useChatLocale()
  const [reducedSwap, setReducedSwap] = useState<ReducedSwap>('fade')
  const tones = useMemo(() => CARDS.map((c, i) => toneAt(c, i, st.step)), [st.step])

  return (
    <Section
      id="slot"
      title="工具卡状态槽"
      desc="工具卡右端的状态图标，从「滚出再滚入」改成同一个图标原地变形。"
      onFirstView={st.play}
    >
      <StepBar
        stepper={st}
        labels={STEPS}
        extra={
          <Toggle
            label="减少动效时"
            value={reducedSwap}
            onChange={setReducedSwap}
            options={[
              { value: 'instant', label: '直接替换' },
              { value: 'fade', label: '120 毫秒淡变' }
            ]}
          />
        }
      />
      <Compare
        left={
          <Pane side="now" title="现在" badge="真实组件" minHeight={230}>
            {zh && (
              <div key={st.epoch}>
                {CARDS.map((c, i) => (
                  <ToolTraceCard key={c.id} {...traceProps(c, tones[i] ?? 'live')} />
                ))}
              </div>
            )}
          </Pane>
        }
        right={
          <Pane side="after" title="改后" badge="照抄外壳，图标是原型部件" minHeight={230}>
            {zh && (
              <div key={st.epoch}>
                {CARDS.map((c, i) => (
                  <RowAfter
                    key={c.id}
                    card={c}
                    tone={tones[i] ?? 'live'}
                    reducedSwap={reducedSwap}
                  />
                ))}
              </div>
            )}
          </Pane>
        }
      />
      <Caption>
        产品里只有五种行内状态：进行中、完成、失败、已拒绝、已过期，其中后四种是结束态，所以第 5
        张卡一直停在进行中作对照。
        「已拒绝」「已过期」两边都是现有的两个图标；原型的步骤图标没有这两个状态，右栏用淡变过渡过去。
        失败态两栏的图标不同：左栏是现有的 ✕，右栏是原型步骤图标的「失败」，一个失败色的小方块。
        这是需要负责人判断的差别之一；失败说明那一行、复制详情和结束后保留的耗时，两栏一致。
        右栏的行是照抄左栏 ToolTraceCard
        的行布局，没有展开详情。减少动效的切换只在打开「减少动效」时生效。
      </Caption>
    </Section>
  )
}
