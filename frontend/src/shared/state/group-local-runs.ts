// 群聊里由界面发起的那一轮：没落库的气泡和「正在跑」。放在视图之外，离开群以后成员继续回复，
// 回来能接着看，也停得下来。键是会话 id（话题有自己的会话 id）。
//
// 气泡全部落库、这一轮也结束后整条删掉；没成功的和被停下的气泡留着，等用户重试、接着回复或放回输入框。

import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'

import type { GroupDraft } from '@shared/components/agents/groups/GroupComposer'

export interface GroupLocalBubble {
  key: string
  kind: 'user' | 'speaker'
  agentId?: string
  text: string
  /** stopped = 用户停止了本轮，这位成员只回了一半（不算失败）。 */
  status: 'streaming' | 'done' | 'failed' | 'stopped'
  /** 失败原因；没有原因时由气泡显示 unknownError。 */
  error?: string
  /** 原始报错，放在「查看技术详情」里。 */
  detail?: string
  /** 落库行的 id。消息流里已经有这一行时，本地气泡让位。 */
  messageId?: number | null
  /** 用户消息的原文、附件和资料引用：发送失败后重发或放回输入框要用。 */
  draft?: GroupDraft
}

type BubblesPatch = (bubbles: GroupLocalBubble[]) => GroupLocalBubble[]

interface GroupLocalRun {
  /** 所在的群：顶层群是它自己，话题是父群。 */
  groupId: number
  bubbles: GroupLocalBubble[]
  /** 正在跑的那一轮；null = 已经结束，只剩没成功的气泡。 */
  controller: AbortController | null
  /** 用户消息已经写进去，这一轮剩下的是成员逐个回复。 */
  replying: boolean
}

export interface GroupLocalRound {
  signal: AbortSignal
  update(patch: BubblesPatch): void
  /** 用户消息已写入，接下来是成员回复：发送框不再显示「发送中」，改为说明要等成员说完。 */
  startReplies(): void
  end(): void
}

const NO_BUBBLES: GroupLocalBubble[] = []

export const useGroupLocalRuns = create<{ runs: Readonly<Record<number, GroupLocalRun>> }>(() => ({
  runs: {}
}))

function patchRun(sessionId: number, patch: (run: GroupLocalRun) => GroupLocalRun): void {
  useGroupLocalRuns.setState(({ runs }) => {
    const { [sessionId]: run, ...rest } = runs
    if (run == null) return { runs }
    const next = patch(run)
    return {
      runs:
        next.controller == null && next.bubbles.length === 0 ? rest : { ...rest, [sessionId]: next }
    }
  })
}

/** 开始一轮。这个会话已经有一轮在跑时返回 null，调用方什么都不做。 */
export function beginGroupRound(sessionId: number, groupId: number): GroupLocalRound | null {
  const current = useGroupLocalRuns.getState().runs[sessionId]
  if (current?.controller != null) return null
  const controller = new AbortController()
  useGroupLocalRuns.setState(({ runs }) => ({
    runs: {
      ...runs,
      [sessionId]: { groupId, bubbles: current?.bubbles ?? NO_BUBBLES, controller, replying: false }
    }
  }))
  // 群已经删掉时，这一轮后面的写入全部作废。
  const patchOwn = (patch: (run: GroupLocalRun) => GroupLocalRun): void =>
    patchRun(sessionId, (run) => (run.controller === controller ? patch(run) : run))
  return {
    signal: controller.signal,
    update: (patch) => patchOwn((run) => ({ ...run, bubbles: patch(run.bubbles) })),
    startReplies: () => patchOwn((run) => ({ ...run, replying: true })),
    end: () => patchOwn((run) => ({ ...run, controller: null }))
  }
}

export function stopGroupRound(sessionId: number): void {
  useGroupLocalRuns.getState().runs[sessionId]?.controller?.abort()
}

export function dropGroupBubble(sessionId: number, key: string): void {
  patchRun(sessionId, (run) => ({ ...run, bubbles: run.bubbles.filter((b) => b.key !== key) }))
}

/** 群删掉之后：它和它的话题里还在跑的都停掉，气泡一起丢。 */
export function discardGroupRounds(groupId: number): void {
  const { runs } = useGroupLocalRuns.getState()
  const gone = Object.entries(runs).filter(([, run]) => run.groupId === groupId)
  if (gone.length === 0) return
  const ids = new Set(gone.map(([id]) => id))
  useGroupLocalRuns.setState({
    runs: Object.fromEntries(Object.entries(runs).filter(([id]) => !ids.has(id)))
  })
  for (const [, run] of gone) run.controller?.abort()
}

export function useGroupBubbles(sessionId: number): GroupLocalBubble[] {
  return useGroupLocalRuns((s) => s.runs[sessionId]?.bubbles ?? NO_BUBBLES)
}

export function useGroupSending(sessionId: number): boolean {
  return useGroupLocalRuns((s) => s.runs[sessionId]?.controller != null)
}

export function useGroupReplying(sessionId: number): boolean {
  return useGroupLocalRuns((s) => {
    const run = s.runs[sessionId]
    return run?.controller != null && run.replying
  })
}

/** 有一轮正在跑的群（话题算在父群头上），给群列表的「发言中」。 */
export function useSendingGroupIds(): number[] {
  return useGroupLocalRuns(
    useShallow((s) =>
      Object.values(s.runs)
        .filter((run) => run.controller != null)
        .map((run) => run.groupId)
    )
  )
}
