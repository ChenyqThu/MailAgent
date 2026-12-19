// 把聊天侧的真实组件挂进原型：用 assistant-ui 的运行时加一份假的消息列表，不连后端。
// 做法照 frontend/tests/shared/assistant/TurnProcessGroup.test.tsx 的 Harness：
// 运行时拿到的是一份伪造的 useChat 返回值，发送、停止、审批回应都接到本场景自己的回调上。

import { useEffect, useMemo, useState } from 'react'
import { AssistantRuntimeProvider, MessagePrimitive, ThreadPrimitive } from '@assistant-ui/react'
import { useAISDKRuntime } from '@assistant-ui/react-ai-sdk'

import i18n from '@shared/i18n'
import {
  DEFAULT_ASSISTANT_IDENTITY,
  primeAssistantIdentity
} from '@shared/assistant/assistantIdentity'
import { AssistantMessage } from '@shared/assistant/components/message'
import { getAssistantPartComponents } from '@shared/assistant/tools/registerToolUIs'

/** AI SDK 的 UIMessage 形状；本场景只构造需要的几种 part，所以用宽松类型 */
export interface FakeMessage {
  id: string
  role: 'user' | 'assistant'
  parts: Array<Record<string, unknown>>
}

export type FakeStatus = 'ready' | 'submitted' | 'streaming'

export interface ApprovalResponse {
  id: string
  approved: boolean
}

type ChatHelpers = Parameters<typeof useAISDKRuntime>[0]

function stubChatHelpers(
  id: string,
  status: FakeStatus,
  messages: readonly FakeMessage[],
  onApproval: (r: ApprovalResponse) => void
): ChatHelpers {
  return {
    status,
    messages,
    error: undefined,
    setMessages: () => {},
    sendMessage: async () => {},
    regenerate: async () => {},
    stop: () => {},
    addToolResult: () => {},
    addToolOutput: () => {},
    addToolApprovalResponse: ({ id: approvalId, approved }: ApprovalResponse) => {
      onApproval({ id: approvalId, approved })
    },
    id
  } as unknown as ChatHelpers
}

const BUBBLE =
  'max-w-[80%] rounded-2xl rounded-br-md bg-[rgb(var(--c-accent))] px-3.5 py-2 text-body leading-relaxed text-[rgb(var(--c-accent-fg))] [overflow-wrap:anywhere]'

/** 两栏共用的用户气泡：样式抄 message.tsx 的 UserMessage，去掉附件和操作条 */
export function FakeUser(): React.JSX.Element {
  return (
    <MessagePrimitive.Root className="mb-4 flex w-full flex-col items-end">
      <div className={BUBBLE}>
        <MessagePrimitive.Parts />
      </div>
    </MessagePrimitive.Root>
  )
}

/** 界面语言固定中文。切换完成前返回 false，调用方先不渲染，免得闪出英文 */
export function useChatLocale(): boolean {
  const [ready, setReady] = useState(i18n.language === 'zh-CN')
  useEffect(() => {
    if (ready) return
    let live = true
    void i18n.changeLanguage('zh-CN').then(() => {
      if (live) setReady(true)
    })
    return () => {
      live = false
    }
  }, [ready])
  return ready
}

/** 真实回合头像行 15 秒内 parts 没有新引用就会按真实逻辑转成「仍在等待响应」并停止流光。
 *  停留在某一步看对比时不该因此和右栏对不上：active 时每隔几秒换一份内容不变的新消息
 *  （parts 是新引用，可见内容、流光数量都不变），让左栏一直处于有动静的状态。
 *  间隔取真实时间，不跟播放速度走：产品那条 15 秒线本身也是真实时间。 */
const KEEP_ALIVE_MS = 4_000

export function useKeepAlive(
  messages: readonly FakeMessage[],
  active: boolean
): readonly FakeMessage[] {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => setTick((n) => n + 1), KEEP_ALIVE_MS)
    return () => window.clearInterval(timer)
  }, [active])
  return useMemo(
    () =>
      tick === 0
        ? messages
        : messages.map((m) => ({ ...m, parts: m.parts.map((p) => ({ ...p })) })),
    [messages, tick]
  )
}

/** 回合头像行读主 agent 身份时会请求后端；先写入默认值，让它在 TTL 内不发请求 */
const IDENTITY_REFRESH_MS = 30_000

export function ChatHarness({
  id,
  status,
  messages,
  Assistant = AssistantMessage,
  onApproval
}: {
  id: string
  status: FakeStatus
  messages: readonly FakeMessage[]
  /** 缺省是邮件侧栏对话用的真实助手消息；右栏传自己的版本 */
  Assistant?: React.ComponentType
  onApproval?: (r: ApprovalResponse) => void
}): React.JSX.Element | null {
  // 身份在子树挂载之前写入（只会执行一次），子组件首次挂载读到的就是默认值，不会去请求后端；
  // 缓存 60 秒过期，挂载期间每 30 秒再写一次
  const zh = useChatLocale()
  useState(() => {
    primeAssistantIdentity(DEFAULT_ASSISTANT_IDENTITY)
    return null
  })
  useEffect(() => {
    const timer = window.setInterval(
      () => primeAssistantIdentity(DEFAULT_ASSISTANT_IDENTITY),
      IDENTITY_REFRESH_MS
    )
    return () => window.clearInterval(timer)
  }, [])
  if (!zh) return null
  return (
    <HarnessBody
      id={id}
      status={status}
      messages={messages}
      Assistant={Assistant}
      onApproval={onApproval}
    />
  )
}

function HarnessBody({
  id,
  status,
  messages,
  Assistant,
  onApproval
}: {
  id: string
  status: FakeStatus
  messages: readonly FakeMessage[]
  Assistant: React.ComponentType
  onApproval: ((r: ApprovalResponse) => void) | undefined
}): React.JSX.Element {
  const runtime = useAISDKRuntime(stubChatHelpers(id, status, messages, (r) => onApproval?.(r)))
  const components = useMemo(
    () => ({ UserMessage: FakeUser, AssistantMessage: Assistant }),
    [Assistant]
  )
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root className="min-w-0">
        <ThreadPrimitive.Messages components={components} />
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  )
}

/** 右栏要渲染真实工具卡时用：和聊天侧同一份 part 组件表 */
export { getAssistantPartComponents }
