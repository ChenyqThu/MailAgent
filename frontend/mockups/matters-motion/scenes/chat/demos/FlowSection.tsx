// 第 1 段：一个回合里的流光。
// 现在：回合头像行、思考块、工具组头各自按自己的条件流光，同一刻可以有三处在动。
// 改后：同一时刻只有一处流光，优先级是回合头像行、思考块、工具组头；其余写同样的字，但是静态。
// 左栏挂真实的 AssistantMessage，右栏用同一份消息数据和同一套工具卡，只把流光的归属换掉。

import { createContext, useContext, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MessagePrimitive, useAuiState } from '@assistant-ui/react'

import type { TurnStage, TurnStagePart } from '@shared/assistant/runtime/useTurnStage'
import { narrateToolCall, summarizeToolActions } from '@shared/assistant/tools/toolNarration'

import { useReplay } from '../../../lab'
import { FETCH_INPUT, FLOW_STEPS, THINK_HEADING, flowMessages } from '../data'
import { ChatHarness, getAssistantPartComponents, useKeepAlive } from '../host'
import { BUBBLE_CLASS, GroupReplica, PresenceReplica, ThinkReplica } from '../replicas'
import { useStepper } from '../stepper'
import { Caption, Compare, Pane, Section, StepBar, Toggle } from '../ui'

const FlowCtx = createContext(0)

type Owner = 'presence' | 'think' | 'group' | null

/** 同一时刻只有一处流光：回合头像行有话可说就归它，否则思考块，再否则工具组头 */
function shimmerOwner(o: { presence: boolean; thinking: boolean; group: boolean }): Owner {
  if (o.presence) return 'presence'
  if (o.thinking) return 'think'
  if (o.group) return 'group'
  return null
}

function FlowAfterMessage(): React.JSX.Element {
  const step = useContext(FlowCtx)
  const { t } = useTranslation()
  const parts = useAuiState((s) => s.message.parts) as readonly TurnStagePart[]
  const comps = useMemo(() => getAssistantPartComponents(), [])

  const stage: TurnStage = step === 0 ? 'thinking' : step === 3 ? 'writing' : 'calling-tool'
  // 头像行的话和聊天侧一致：思考时取思考标题，调用工具时取正在跑的那一个工具
  const presenceText =
    stage === 'thinking'
      ? t('chat.turnNarration.thinkingHeading', { heading: THINK_HEADING })
      : stage === 'writing'
        ? t('chat.runStatus.writing')
        : narrateToolCall({ toolName: 'web_fetch', args: FETCH_INPUT }, t)

  const reasoningIndex = parts.findIndex((p) => p.type === 'reasoning')
  const reasoning = reasoningIndex >= 0 ? parts[reasoningIndex] : undefined
  const thinkingActive = reasoning?.status?.type === 'running'
  const toolIndices = parts.flatMap((p, i) => (p.type === 'tool-call' ? [i] : []))
  const textIndex = parts.findIndex((p) => p.type === 'text')
  const groupRunning = step === 1 || step === 2

  const owner = shimmerOwner({
    presence: presenceText.length > 0,
    thinking: thinkingActive,
    group: groupRunning
  })

  return (
    <MessagePrimitive.Root className="group mb-4 flex w-full flex-col items-start">
      <PresenceReplica
        className="mb-1.5"
        stage={stage}
        text={presenceText}
        shimmer={owner === 'presence'}
      />
      <div className={BUBBLE_CLASS}>
        {reasoning && (
          <ThinkReplica
            text={String(reasoning.text ?? '')}
            active={thinkingActive}
            shimmer={owner === 'think'}
          />
        )}
        {toolIndices.length >= 2 && (
          <GroupReplica
            running={groupRunning}
            shimmer={owner === 'group'}
            count={toolIndices.length}
            summary={summarizeToolActions(
              toolIndices.map((i) => parts[i]).filter((p): p is TurnStagePart => p !== undefined),
              t
            )}
          >
            {toolIndices.map((i) => (
              <MessagePrimitive.PartByIndex key={i} index={i} components={comps} />
            ))}
          </GroupReplica>
        )}
        {textIndex >= 0 && <MessagePrimitive.PartByIndex index={textIndex} components={comps} />}
      </div>
    </MessagePrimitive.Root>
  )
}

export function FlowSection(): React.JSX.Element {
  const st = useStepper([2600, 2800, 2800, 2200])
  useReplay(st.play)
  const [period, setPeriod] = useState<'now' | 'token'>('token')
  const messages = useKeepAlive(
    useMemo(() => flowMessages(st.step), [st.step]),
    true
  )

  return (
    <Section
      id="flow"
      title="一个回合里的流光"
      desc="一个回合从思考、调用工具到写正文，现在最多三处同时在流光；改后同一时刻只有一处。"
      onFirstView={st.play}
    >
      <StepBar
        stepper={st}
        labels={FLOW_STEPS}
        extra={
          <Toggle
            label="流光一周"
            value={period}
            onChange={setPeriod}
            options={[
              { value: 'now', label: '现状（1.8 秒和 2.6 秒）' },
              { value: 'token', label: '令牌（1.6 秒线性）' }
            ]}
          />
        }
      />
      <Compare
        left={
          <Pane side="now" title="现在" badge="真实组件" minHeight={190}>
            <ChatHarness key={st.epoch} id="flow-now" status="streaming" messages={messages} />
          </Pane>
        }
        right={
          <Pane side="after" title="改后" badge="真实工具卡，外壳照抄" minHeight={190}>
            <div className="chat-after" data-shimmer={period}>
              <FlowCtx.Provider value={st.step}>
                <ChatHarness
                  key={st.epoch}
                  id="flow-after"
                  status="streaming"
                  messages={messages}
                  Assistant={FlowAfterMessage}
                />
              </FlowCtx.Provider>
            </div>
          </Pane>
        }
      />
      <Caption>
        第 3
        步是为了对比而构造的状态：回合里思考和调用工具未必会同时进行。「现状」下三处流光各走各的周期，彼此不同步；
        改后只留回合头像行那一处。流光优先级在本场景里按这一段的画面本地判断，没有使用「运行」场景里按最近认领的那套全局认领。
      </Caption>
    </Section>
  )
}
