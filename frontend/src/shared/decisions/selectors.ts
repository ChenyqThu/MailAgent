// 从牌堆状态和卡片取值的小函数，状态机和界面共用。
// 「某个选项或入口能不能用」按卡片、answerable 和提供了哪些出口算出来（契约 3.2、3.4）：
// 状态机用它拦住不该走的路，界面用它决定显示哪些按钮，两边一个口径。

import type {
  DecisionActions,
  DecisionCardModel,
  DecisionDraft,
  DecisionOptionModel,
  DeckEditMode,
  DeckEntry,
  DeckNotice,
  DeckPending,
  DeckState
} from './types'

/** 改过的草稿替换进卡里 */
export function draftsOf(state: DeckState, entry: DeckEntry): DecisionDraft[] {
  return (entry.card.drafts ?? []).map((d) => {
    const body = state.draftEdits[`${entry.key}/${d.id}`]
    return body === undefined ? d : { ...d, body }
  })
}

/** 审阅卡当前勾选了哪些（缺省全选） */
export function picksOf(state: DeckState, entry: DeckEntry): boolean[] {
  const n = entry.card.changes?.length ?? 0
  return state.picks[entry.key] ?? Array.from({ length: n }, () => true)
}

/**
 * 选项现在能不能用。answerable 不是 yes 时只剩 later、open、retry（S4）；
 * 对外动作、改草稿再发、逐封查看要有 confirmOutbound；重新判断要卡片过期且有 rejudge 出口。
 */
export function isOptionAvailable(
  card: DecisionCardModel,
  option: DecisionOptionModel,
  actions: DecisionActions
): boolean {
  const yes = card.answerable === 'yes'
  switch (option.role) {
    case 'commit':
    case 'select-items':
      return yes
    case 'outbound':
    case 'edit-send':
    case 'expand':
      return yes && actions.confirmOutbound !== undefined
    case 'rejudge':
      return yes && card.stale !== undefined && actions.rejudge !== undefined
    case 'later':
    case 'open':
    case 'retry':
      return true
  }
}

/** 按数字键顺序排好的可用选项：过期卡能重新判断时它排第一，其余照卡片的顺序 */
export function orderedOptions(
  card: DecisionCardModel,
  actions: DecisionActions
): DecisionOptionModel[] {
  const available = card.options.filter((o) => isOptionAvailable(card, o, actions))
  const rejudge = available.find((o) => o.role === 'rejudge')
  return rejudge ? [rejudge, ...available.filter((o) => o !== rejudge)] : available
}

/** Enter 选中的选项：能重新判断的过期卡是重新判断，否则是可用的推荐项；都没有时为 null */
export function primaryOption(
  card: DecisionCardModel,
  actions: DecisionActions
): DecisionOptionModel | null {
  const ordered = orderedOptions(card, actions)
  const rejudge = ordered.find((o) => o.role === 'rejudge')
  if (rejudge) return rejudge
  return ordered.find((o) => o.id === card.recommendedId) ?? null
}

/** 「改一下」进入哪种编辑：有草稿且能对外发时改草稿，否则能写自由输入时写自由输入，都不行为 null */
export function editModeOf(card: DecisionCardModel, actions: DecisionActions): DeckEditMode | null {
  if (card.answerable !== 'yes') return null
  if ((card.drafts?.length ?? 0) > 0 && actions.confirmOutbound !== undefined) return 'draft'
  return card.freeText ? 'note' : null
}

/** 三个通用出口能不能用（契约 3.2）：「先问个问题」「改一下」按能力，「放一边」总是可用 */
export function deckExits(
  card: DecisionCardModel,
  actions: DecisionActions
): { ask: boolean; edit: DeckEditMode | null; later: true } {
  return {
    ask: card.answerable === 'yes' && actions.ask !== undefined,
    edit: editModeOf(card, actions),
    later: true
  }
}

/** 撤销条只显示对外动作（普通作答的撤销窗口不进撤销条，契约 3.6） */
export function outboundPendings(state: DeckState): DeckPending[] {
  return state.pending.filter((p) => p.outbound)
}

/** 撤销条上的「停止其余」：逐封发送进行中且有 stopRest 出口 */
export function canStopRest(pending: DeckPending, actions: DecisionActions): boolean {
  return pending.outbound && pending.phase === 'sending' && actions.stopRest !== undefined
}

/**
 * 紧凑牌堆的撤销入口（紧凑密度不显示顶部通知）：最近一次普通作答或放一边的通知还在，
 * 而且 Z 还撤得回来时返回这条通知。撤得回来指本地放一边、作答还在撤销窗口里，或已交给出口但有 undo 出口；
 * 没有 undo 出口时，交给出口那一刻通知被清掉，入口随之消失。
 */
export function answerUndoNotice(state: DeckState, actions: DecisionActions): DeckNotice | null {
  const notice = state.notice
  if (notice?.code !== 'answered' && notice?.code !== 'set-aside') return null
  const last = state.history[state.history.length - 1]
  if (!last) return null
  if (last.pendingId === undefined) return notice
  const pending = state.pending.find((p) => p.id === last.pendingId)
  if (!pending || pending.outbound) return null
  return pending.phase === 'window' || actions.undo !== undefined ? notice : null
}
