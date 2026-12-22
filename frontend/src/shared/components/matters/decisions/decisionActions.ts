// 决策牌堆的产品出口（阶段 1B 契约第 2 节）。按卡片的 answer_via.route 调用读模型指向的
// 现有事项接口；不新建接口。建议卡（matter_suggestion）
// 调 /api/assistant 的建议出口（阶段 2 契约 10.2）；确认关闭卡（matter_item_closure）调
// item-closures 接口（阶段 6 契约 3.5）；回信卡（matter_item_draft）是唯一的对外动作，走
// confirmOutbound 和 undoOutbound，只在用户按下「确认发送」时发请求。
//
// 安全线：批准类卡片（approval_session）在这里没有任何请求路径，批准只能在会话页的现有审批卡上
// 完成（S2）。失败只报给牌堆，不自动重试、不替用户再答一次。

import type { QueryClient } from '@tanstack/react-query'

import {
  answerItemClosures,
  declineSuggestion,
  dropItemDraft,
  laterSuggestion,
  organizeSuggestion,
  sendItemDraft,
  settleItemDraft,
  startSuggestion,
  undoItemDraftSend,
  type SuggestionMutationData
} from '@shared/api/assistant'
import type { MattersApi } from '@shared/api/types/matter'
import type {
  DecisionActions,
  DecisionCardModel,
  DecisionChoice,
  DecisionListData,
  DecisionResult,
  OutboundProgress
} from '@shared/decisions/types'
import i18n from '@shared/i18n'
import { describeError } from '@shared/lib/describeError'
import { asWriteError } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'

import { globalAttentionKey, matterAttentionKey } from '../hooks'
import { refreshMatter } from '../matterMutation'
import { matterWriteErrorText } from '../matterWriteErrorText'

/** 回答派发的长度上限，同后端 MATTER_ITEM_DISPATCH_ANSWER_MAX_CHARS（按字符数，不按 UTF-16 码元） */
const ANSWER_MAX_CHARS = 4000

/** 回信正文的长度上限，同后端 MATTER_ITEM_DRAFT_BODY_MAX_CHARS（按字符数） */
const DRAFT_BODY_MAX_CHARS = 8000

/** 撤销窗口过后多久第一次问回信发出去没有；邮件还在排队时隔一会儿再问，越问越慢 */
const SETTLE_FIRST_MS = 1500
const SETTLE_MAX_GAP_MS = 15_000

/**
 * 「已在别处处理、来源已没了」：撤下这张卡（契约 2.4）。
 * 版本冲突 E_VERSION_CONFLICT 不在这里：重新取一次就能再答，按 failed 处理（Q5）。
 */
const CONFLICT_CODES: ReadonlySet<string> = new Set([
  'E_UPDATE_STALE',
  'E_UPDATE_ALREADY_REVIEWED',
  'E_INVALID_STATE',
  'E_MATTER_NOT_FOUND',
  'E_CHILD_NOT_FOUND',
  'E_NOT_FOUND'
])

/**
 * 已交给出口、读模型还没刷新的卡片 id，值是交出它的那组出口。牌堆实例之间共用：从「今天」页
 * 切到事项页时，刚交出的卡不能在新牌堆里再出现一次（契约 2.7）。
 *
 * 交出它的那副牌自己不过滤：它的状态机已经记着这张卡抛出了。要是也过滤，读模型刷新前的
 * 一次对齐会让它以为卡片从来源里消失过，刷新后读模型仍列着这张卡（后端还没变、刷新失败）时
 * 就会当成新卡再出现一次（共享层契约 3.5）。换了一副牌时仍有这个边角：已交出的标记在刷新
 * 结束时放行，刷新失败、读模型仍列着这张卡，新牌堆会再显示它，再答一次得到「已在别处处理」。
 */
const handedOver = new Map<string, DecisionActions>()

/** 去掉别的牌堆已交出、还没刷新的卡，再交给牌堆的 sync。不给 owner 时一律去掉 */
export function withoutHandedOver(
  cards: readonly DecisionCardModel[],
  owner?: DecisionActions
): DecisionCardModel[] {
  return cards.filter((card) => {
    const by = handedOver.get(card.id)
    return by === undefined || by === owner
  })
}

/** 请求失败归类：撤下（conflict）还是回到牌堆（failed） */
export function classifyAnswerError(
  error: unknown,
  text?: string
): Exclude<DecisionResult, { status: 'ok' }> {
  const { code } = asWriteError(error)
  const message = text ?? matterWriteErrorText(error, i18n.t)
  return code !== undefined && CONFLICT_CODES.has(code)
    ? { status: 'conflict', message }
    : { status: 'failed', message }
}

/**
 * 作答那一刻的事项版本：取 qk.decisions 缓存里这张卡最新的一条；找不到再用卡片自带的。
 * 牌堆对齐新查询结果时只比牌面、不比 dto，卡片里的版本号可能是旧的（契约 2.3）。
 */
function latestExpectedVersion(client: QueryClient, card: DecisionCardModel): number | null {
  let latest: { at: number; version: number | null } | undefined
  for (const query of client.getQueryCache().findAll({ queryKey: qk.decisions.all() })) {
    const data = query.state.data as DecisionListData | undefined
    const item = data?.items.find((i) => i.id === card.id)
    if (item && (latest === undefined || query.state.dataUpdatedAt > latest.at)) {
      latest = { at: query.state.dataUpdatedAt, version: item.answer_via.expected_version }
    }
  }
  return latest !== undefined ? latest.version : (card.dto?.answer_via.expected_version ?? null)
}

/** 回信发不出去时说清是哪种情况；认不出的交给通用说法 */
function draftErrorText(error: unknown): string | undefined {
  const { code } = asWriteError(error)
  if (code === 'E_DISABLED') return i18n.t('decisions.send.teamsOff')
  if (code !== 'E_INVALID_STATE') return undefined
  const reason = (error as { data?: { reason?: string } }).data?.reason
  return reason && i18n.exists(`decisions.send.refused.${reason}`)
    ? i18n.t(`decisions.send.refused.${reason}`)
    : undefined
}

interface Request {
  send: () => Promise<unknown>
  /** 成功或冲突后要刷新的面，含 qk.decisions（refreshMatter 的清单里已有它） */
  refresh: () => Promise<unknown>
  /** 这类请求特有的失败原因；不给或返回 undefined 时用通用说法 */
  errorText?: (error: unknown) => string | undefined
}

const FAILED: DecisionResult = { status: 'failed' }

export interface DecisionActionsDeps {
  client: QueryClient
  api: MattersApi
  /** 牌堆已经释放：这之后返回的失败用全局提示报出来 */
  isDisposed: () => boolean
}

export function createDecisionActions({
  client,
  api,
  isDisposed
}: DecisionActionsDeps): DecisionActions {
  const release = (id: string): void => {
    if (handedOver.get(id) === actions) handedOver.delete(id)
  }
  const invalidateDecisions = (): Promise<void> =>
    client.invalidateQueries({ queryKey: qk.decisions.all() })

  const refreshAttention = (pid: string): Promise<unknown> =>
    Promise.all([
      invalidateDecisions(),
      client.invalidateQueries({ queryKey: globalAttentionKey() }),
      client.invalidateQueries({ queryKey: matterAttentionKey(pid) })
    ])

  const refreshSuggestions = (): Promise<unknown> =>
    Promise.all([
      invalidateDecisions(),
      client.invalidateQueries({ queryKey: qk.assistant.status() })
    ])

  /** 建议卡的「开始」「归成一个事项」「不需要」（阶段 2 契约 10.2） */
  const suggestionRequest = (
    suggestionId: number,
    pid: string | null,
    choice: DecisionChoice
  ): Request | DecisionResult => {
    if (choice.verb === 'decline') {
      return { send: () => declineSuggestion(suggestionId), refresh: refreshSuggestions }
    }
    let start: () => Promise<SuggestionMutationData>
    if (choice.verb === 'accept' && choice.optionId === 'organize') {
      start = () => organizeSuggestion(suggestionId)
    } else if (choice.verb !== 'start') return FAILED
    else if (choice.optionId === 'start-agent') start = () => startSuggestion(suggestionId, 'agent')
    else if (choice.optionId === 'start-me') start = () => startSuggestion(suggestionId, 'me')
    else return FAILED
    // 新事项的编号要等「开始」返回才知道；冲突时没有返回，只刷新所属事项（有的话）
    let target = pid
    return {
      send: async () => {
        const result = await start()
        target = result.suggestion.started_matter_public_id ?? target
      },
      refresh: () =>
        // 整理收集箱时任务从 pid（收集箱）移到新事项，两边都要刷新
        Promise.all([
          refreshSuggestions(),
          ...[...new Set([pid, target])].map((id) => (id ? refreshMatter(client, id) : undefined))
        ])
    }
  }

  const run = async (card: DecisionCardModel, request: Request): Promise<DecisionResult> => {
    handedOver.set(card.id, actions)
    try {
      await request.send()
    } catch (error) {
      const result = classifyAnswerError(error, request.errorText?.(error))
      if (result.status === 'conflict') {
        // 来源已在别处变了，和成功一样刷新来源：没有 SSE 时，页面上的旧状态（如「等你回答」）
        // 要等轮询才会更新
        void request.refresh().then(() => release(card.id))
        if (isDisposed()) {
          // 牌堆里这条通知和 failed 同为 warn 级；全局提示没有 warn，和 failed 一样用 toastFailure。
          // 原因已写在标题里
          toastFailure({
            title: i18n.t('decisions.deck.notice.conflictMessage', {
              title: card.title,
              message: result.message
            }),
            error,
            t: i18n.t,
            detail: null
          })
        }
        return result
      }
      void invalidateDecisions()
      // 失败的卡回到牌堆，不能等刷新后才放行，否则下一次对齐会把它当成已消失撤下
      release(card.id)
      if (isDisposed()) {
        // 牌堆已不在屏幕上，失败改用全局提示；原因已写在标题里
        toastFailure({
          title: i18n.t('decisions.deck.notice.failedMessage', {
            title: card.title,
            message: result.message
          }),
          error,
          t: i18n.t,
          detail: null
        })
      }
      return result
    }
    void request.refresh().then(() => release(card.id))
    return { status: 'ok' }
  }

  /** 这次作答要发的请求；不发请求就直接给出结果 */
  const requestFor = (
    card: DecisionCardModel,
    choice: DecisionChoice
  ): Request | DecisionResult => {
    const via = card.dto?.answer_via
    if (via?.route === 'matter_suggestion') {
      // kind='matter' 的建议没有所属事项，所以在事项编号的检查之前分出去
      return via.suggestion_id === null
        ? FAILED
        : suggestionRequest(via.suggestion_id, via.matter_public_id, choice)
    }
    const pid = via?.matter_public_id
    if (!via || !pid) return FAILED
    switch (via.route) {
      case 'matter_update_review': {
        const updateId = via.update_id
        if (updateId === null) return FAILED
        const expectedVersion = latestExpectedVersion(client, card)
        const refresh = (): Promise<void> => refreshMatter(client, pid)
        if (choice.verb === 'accept') {
          return {
            // 不带 selected_change_ids：后端缺省为全部接受（src/matters/service_updates.py）
            send: () => api.acceptUpdate(pid, updateId, {}, { expectedVersion }),
            refresh
          }
        }
        if (choice.verb === 'reject') {
          return { send: () => api.rejectUpdate(pid, updateId, '', { expectedVersion }), refresh }
        }
        return FAILED
      }
      case 'matter_attention_triage': {
        const signalId = via.signal_id
        if (signalId === null) return FAILED
        const refresh = (): Promise<unknown> => refreshAttention(pid)
        if (choice.verb === 'resolve') {
          return { send: () => api.resolveAttention(pid, signalId), refresh }
        }
        if (choice.verb === 'dismiss') {
          return { send: () => api.dismissAttention(pid, signalId), refresh }
        }
        return FAILED
      }
      case 'matter_dispatch_answer': {
        const dispatchId = via.dispatch_id
        if (dispatchId === null) return FAILED
        const text =
          choice.note ??
          (choice.pickIndex !== undefined ? card.dto?.answer?.options[choice.pickIndex] : undefined)
        if (!text) return FAILED
        if (Array.from(text).length > ANSWER_MAX_CHARS) {
          return { status: 'failed', message: i18n.t('decisions.answer.tooLong') }
        }
        return {
          // 不传 expected_version：派发的状态 CAS 才是真正的保护（契约 2.2）
          send: () => api.answerItemDispatch(pid, dispatchId, text),
          refresh: () => refreshMatter(client, pid)
        }
      }
      case 'approval_session':
        return FAILED
      case 'matter_item_draft': {
        // 发送是对外动作，只走 confirmOutbound；作答里只有「不用这份」
        const draftId = via.draft_id
        if (draftId === null || choice.verb !== 'decline') return FAILED
        return {
          send: () => dropItemDraft(draftId),
          refresh: () => refreshMatter(client, pid),
          errorText: draftErrorText
        }
      }
      case 'matter_item_closure': {
        // 发的是牌面上列出的那几条；服务端逐条重新核对，不符合的进 skipped，部分被跳过仍算成功，
        // 一条都没处理成时返回 E_INVALID_STATE（归为「已在别处处理」）
        const items = card.dto?.close?.items
        if (!items?.length) return FAILED
        const decision =
          choice.verb === 'accept' ? 'close' : choice.verb === 'decline' ? 'decline' : null
        if (decision === null) return FAILED
        return {
          send: () => answerItemClosures(pid, decision, items),
          refresh: () => refreshMatter(client, pid)
        }
      }
    }
  }

  /** 正在等结果的回信，值是下一次询问的定时器 */
  const watching = new Map<number, ReturnType<typeof setTimeout>>()

  const stopWatching = (draftId: number): void => {
    clearTimeout(watching.get(draftId))
    watching.delete(draftId)
  }

  /** 牌堆还在就由它提示；已经释放时失败用全局提示报出来 */
  const reportUnsent = (
    card: DecisionCardModel,
    progress: { type: 'failed' | 'conflict'; message: string },
    error: unknown,
    report: (progress: OutboundProgress) => void
  ): void => {
    report(progress)
    if (!isDisposed()) return
    toastFailure({
      title: i18n.t('decisions.deck.notice.failedMessage', {
        title: card.title,
        message: progress.message
      }),
      error,
      t: i18n.t,
      detail: null
    })
  }

  /**
   * 等撤销窗口过去，问服务端发出去没有，直到有结果。离开页面后也接着问：发不出去要让用户知道。
   * 问的请求失败（后端重启等）不算发送失败，下次再问
   */
  const watchSend = (
    card: DecisionCardModel,
    draftId: number,
    pid: string,
    waitMs: number,
    report: (progress: OutboundProgress) => void
  ): void => {
    let gap = SETTLE_FIRST_MS
    const ask = async (timer: ReturnType<typeof setTimeout>): Promise<void> => {
      const draft = await settleItemDraft(draftId).catch(() => null)
      if (watching.get(draftId) !== timer) return
      if (draft === null || draft.state === 'sending') {
        gap = Math.min(gap * 2, SETTLE_MAX_GAP_MS)
        schedule(gap)
        return
      }
      stopWatching(draftId)
      if (draft.state === 'sent') report({ type: 'sent' })
      else if (draft.state === 'ready') {
        const error = { code: draft.error_code, message: draft.error_message }
        const { message } = describeError(error, i18n.t)
        reportUnsent(card, { type: 'failed', message }, error, report)
      } else {
        const message = i18n.t('decisions.send.resultUnknown')
        reportUnsent(card, { type: 'conflict', message }, new Error(message), report)
      }
      void refreshMatter(client, pid)
    }
    const schedule = (ms: number): void => {
      const timer = setTimeout(() => void ask(timer), ms)
      watching.set(draftId, timer)
    }
    schedule(waitMs + gap)
  }

  /** 回信卡的编号；不是回信卡时为 null */
  const draftOf = (card: DecisionCardModel): { draftId: number; pid: string } | null => {
    const via = card.dto?.answer_via
    return via?.route === 'matter_item_draft' && via.draft_id !== null && via.matter_public_id
      ? { draftId: via.draft_id, pid: via.matter_public_id }
      : null
  }

  /** 撤回没成功时接着等结果 */
  const resumeWatch = new Map<number, () => void>()

  const actions: DecisionActions = {
    async answer(card, choice) {
      const request = requestFor(card, choice)
      return 'send' in request ? run(card, request) : request
    },

    async confirmOutbound(card, choice, report) {
      const target = draftOf(card)
      if (!target) return FAILED
      const { draftId, pid } = target
      const body = choice.draftBodies?.[String(draftId)]
      if (body !== undefined) {
        const length = Array.from(body.trim()).length
        if (length === 0 || length > DRAFT_BODY_MAX_CHARS) {
          return { status: 'failed', message: i18n.t('decisions.send.badBody') }
        }
      }
      let undoMs = 0
      const result = await run(card, {
        send: async () => {
          const draft = await sendItemDraft(draftId, body)
          undoMs = draft.undo_ms ?? 0
        },
        refresh: () => refreshMatter(client, pid),
        errorText: draftErrorText
      })
      if (result.status !== 'ok') return result
      const watch = (waitMs: number): void => watchSend(card, draftId, pid, waitMs, report)
      resumeWatch.set(draftId, () => watch(0))
      watch(undoMs)
      return { status: 'ok', undoMs }
    },

    async undoOutbound(card) {
      const target = draftOf(card)
      if (!target) return FAILED
      const { draftId, pid } = target
      // 先停下询问：撤回成功和询问结果同时回来时，不能把「已撤回」报成发送失败
      stopWatching(draftId)
      try {
        await undoItemDraftSend(draftId)
      } catch (error) {
        resumeWatch.get(draftId)?.()
        return classifyAnswerError(error, draftErrorText(error))
      }
      void refreshMatter(client, pid)
      return { status: 'ok' }
    },

    async setAside(card) {
      // 提醒改期、建议推到下一个简报时刻；其余几类（含确认关闭卡）的「放一边」不发请求
      // （共享层契约 Q6 的默认值，阶段 2 契约 4.4，阶段 6 契约 3.4）
      const via = card.dto?.answer_via
      if (via?.route === 'matter_suggestion' && via.suggestion_id !== null) {
        const suggestionId = via.suggestion_id
        return run(card, { send: () => laterSuggestion(suggestionId), refresh: refreshSuggestions })
      }
      const pid = via?.matter_public_id
      if (via?.route !== 'matter_attention_triage' || !pid || via.signal_id === null) {
        return { status: 'ok' }
      }
      const signalId = via.signal_id
      return run(card, {
        send: () => api.snoozeAttention(pid, signalId, { preset: '3d' }),
        refresh: () => refreshAttention(pid)
      })
    }
  }
  return actions
}
