// 原型卡片转成共享层的视图模型（契约 3.1、3.2）。选项的作用按原型原来按 id 推断的规则给出；
// 原型独有的模拟数据（重新判断的结果、提问的回答）不进视图模型，记下原卡，模拟出口（sim.ts）按卡片来查。

import type {
  DecisionCardModel,
  DecisionLinkModel,
  DecisionOptionModel,
  DecisionOptionRole
} from '@shared/decisions/types'

import { type DecisionOption, type SourceLink, STALE_PRIMARY } from '../../fixtures'
import type { DeckCard } from './model'

const OUTBOUND_OPTION_IDS = new Set(['send', 'send-all'])

function roleOf(card: DeckCard, option: DecisionOption): DecisionOptionRole {
  if (option.id === STALE_PRIMARY.id) return 'rejudge'
  // 卡片自带的「稍后」（开始建议卡）和通用出口「放一边」是同一个意思：向左，进入稍后
  if (option.id === 'later') return 'later'
  if (card.outbound && OUTBOUND_OPTION_IDS.has(option.id)) return 'outbound'
  if (option.id === 'edit-send') return 'edit-send'
  if (option.id === 'one-by-one') return 'expand'
  if (card.kind === 'review' && option.id === 'pick') return 'select-items'
  return 'commit'
}

function toOption(card: DeckCard, option: DecisionOption): DecisionOptionModel {
  const out: DecisionOptionModel = {
    id: option.id,
    label: option.label,
    tone: option.tone ?? 'default',
    role: roleOf(card, option)
  }
  if (option.hint !== undefined) out.hint = option.hint
  return out
}

const LINK_SOURCE: Record<SourceLink['tool'], NonNullable<DecisionLinkModel['source']>> = {
  邮件: 'mail',
  Teams: 'teams',
  Notion: 'notion',
  KOS: 'kos',
  Library: 'library',
  'Browser Use': 'browser',
  'Computer Use': 'computer',
  日历: 'calendar'
}

// 转换过的原卡。同一个 id 可能先后转过不同的原卡（过期前后、同一张新卡来了两次），先按视图模型对象找；
// 状态机重新判断后合成的新对象找不到，再按 id 找最近一次转换的那张
const byModel = new WeakMap<DecisionCardModel, DeckCard>()
const byId = new Map<string, DeckCard>()

/** 这张卡的原型原卡（带重新判断的结果、提问的回答） */
export function sourceOf(card: DecisionCardModel): DeckCard | undefined {
  return byModel.get(card) ?? byId.get(card.id)
}

export function toDecisionModel(card: DeckCard): DecisionCardModel {
  // 过期卡的数字键顺序和原型一致：1 是「让助手重新判断」，推荐项不出现，其后是其余选项
  const options = card.stale
    ? [STALE_PRIMARY, ...card.options]
    : [card.recommended, ...card.options]
  const model: DecisionCardModel = {
    id: card.id,
    kind: card.kind,
    bucket: 'waiting',
    urgency: 'info',
    answerable: 'yes',
    answerableReason: null,
    source: {
      matterTitle: card.source.matter,
      via: card.source.via,
      sinceMs: Date.now() - card.source.minutesAgo * 60_000
    },
    matterId: card.matterId,
    title: card.question,
    context: card.context,
    links: card.links.map((l) => ({ label: l.label, href: l.href, source: LINK_SOURCE[l.tool] })),
    recommendedId: card.recommended.id,
    options: options.map((o) => toOption(card, o)),
    freeText: true
  }
  if (card.drafts) {
    model.drafts = card.drafts.map((d) => ({
      ...d,
      channel: d.channel === 'Teams' ? 'teams' : 'email'
    }))
  }
  if (card.changes) model.changes = card.changes
  if (card.stale) model.stale = card.stale
  if (card.outputs) model.outputs = card.outputs
  if (card.why !== undefined) model.why = card.why
  if (card.ruleScope !== undefined) model.ruleScope = card.ruleScope
  byModel.set(model, card)
  byId.set(card.id, card)
  return model
}
