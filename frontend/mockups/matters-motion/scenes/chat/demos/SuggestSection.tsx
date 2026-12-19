// 第 6 段：回答后的跟进建议。
// 现在：真实的 FollowupSuggestions，回合一结束就和操作条一起整体淡入。
// 改后：建议按钮按 deal 的间隔依次进场。按钮的内容、判据和点击行为不变（还是同一个 ThreadPrimitive.Suggestion）。

import { useMemo } from 'react'
import { MessagePrimitive, ThreadPrimitive, useAuiState } from '@assistant-ui/react'
import { motion } from 'motion/react'
import { CornerDownRight } from 'lucide-react'

import { extractFollowupPrompts } from '@shared/assistant/followups'
import { AssistantActionBar } from '@shared/assistant/components/action-bar'

import { useReplay } from '../../../lab'
import { useStagger } from '../../rhythm/exports'
import { SUGGEST_STEPS, suggestMessages } from '../data'
import { ChatHarness, getAssistantPartComponents } from '../host'
import { BUBBLE_CLASS } from '../replicas'
import { useStepper } from '../stepper'
import { Caption, Compare, Pane, Section, StepBar } from '../ui'

function SuggestAfterMessage(): React.JSX.Element {
  const stagger = useStagger()
  const comps = useMemo(() => getAssistantPartComponents(), [])
  const role = useAuiState((s) => s.message.role)
  const content = useAuiState((s) => s.message.content)
  const isLast = useAuiState((s) => s.message.isLast)
  const isRunning = useAuiState((s) => s.thread.isRunning)
  const prompts = useMemo(() => extractFollowupPrompts({ role, content }), [role, content])
  return (
    <MessagePrimitive.Root className="group mb-4 flex w-full flex-col items-start">
      <div className={BUBBLE_CLASS}>
        <MessagePrimitive.Parts components={comps} />
        <AssistantActionBar inlineOnHover />
      </div>
      {isLast && !isRunning && prompts.length > 0 && (
        <div data-testid="followup-suggestions-after" className="mt-2 flex flex-wrap gap-2">
          {prompts.map((fu, i) => (
            <motion.div key={`${i}-${fu}`} {...stagger.enterProps(i)}>
              <ThreadPrimitive.Suggestion
                prompt={fu}
                autoSend
                className="inline-flex items-center gap-1.5 rounded-full border border-ink-border-soft bg-ink-2 px-3 py-1.5 text-aux text-ink-fg-1 transition-colors duration-fast hover:bg-ink-3"
              >
                <CornerDownRight size={13} strokeWidth={1.75} className="shrink-0 text-coral" />
                {fu}
              </ThreadPrimitive.Suggestion>
            </motion.div>
          ))}
        </div>
      )}
    </MessagePrimitive.Root>
  )
}

export function SuggestSection(): React.JSX.Element {
  const st = useStepper([2400, 3600])
  useReplay(st.play)
  const { messages, running } = useMemo(() => suggestMessages(st.step), [st.step])
  const status = running ? 'streaming' : 'ready'

  return (
    <Section
      id="suggest"
      title="回答后的跟进建议"
      desc="回合结束后，跟进建议怎么出现。"
      onFirstView={st.play}
    >
      <StepBar stepper={st} labels={SUGGEST_STEPS} />
      <Compare
        left={
          <Pane side="now" title="现在" badge="真实组件" minHeight={170}>
            <div className="chat-no-presence">
              <ChatHarness key={st.epoch} id="suggest-now" status={status} messages={messages} />
            </div>
          </Pane>
        }
        right={
          <Pane side="after" title="改后" badge="真实按钮，外壳照抄" minHeight={170}>
            <div className="chat-no-presence">
              <ChatHarness
                key={st.epoch}
                id="suggest-after"
                status={status}
                messages={messages}
                Assistant={SuggestAfterMessage}
              />
            </div>
          </Pane>
        }
      />
      <Caption>
        左栏的跟进建议和操作条共用 380 毫秒的整体淡入；右栏的按钮各自进场，间隔取 deal
        令牌，最多错开的项数也按令牌。
        点击建议会走聊天侧同一条发送通路，这里的发送被接到空函数上，不会有任何请求。
        回合头像行在这一段两栏都隐藏。
      </Caption>
    </Section>
  )
}
