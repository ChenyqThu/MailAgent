// 「以后这类……」面板里那句话。只由固定文案和结构化字段（类别、档位、收件人个数、等待秒数）拼出，
// 没有任何模型写的文字；收件人地址不进句子，由面板按文本节点逐条列出。

import type { TFunction } from 'i18next'

import {
  STANDING_FLOOR_CODES,
  type StandingActionClass,
  type StandingRuleLevel
} from '@shared/lib/standingRuleVocab'

export type RecipientMode = 'all' | 'list'

export interface RuleSentenceInput {
  actionClass: StandingActionClass
  level: StandingRuleLevel
  recipientMode: RecipientMode
  recipientCount: number
  /** 放行窗口秒数；读不到时用不带数字的说法 */
  waitSeconds: number | null
}

export function isMailClass(actionClass: StandingActionClass): boolean {
  return actionClass.startsWith('email.')
}

/** 放行档（不问直接做、通常不问）；其余是收紧档。两类的收件人含义相反：放行档要全部收件人
 *  都在清单里，收紧档只要任一收件人在清单里。 */
export function isReleaseLevel(level: StandingRuleLevel): boolean {
  return level === 'allow' || level === 'allow_if'
}

export function actionLabel(t: TFunction, actionClass: StandingActionClass): string {
  return t(`chat.standingRules.action.${actionClass}`)
}

/** 预览回答里的硬性清单代码，按词表顺序转成固定说法；不认识的代码不显示。 */
export function floorLabels(t: TFunction, floors: readonly string[]): string[] {
  return STANDING_FLOOR_CODES.filter((code) => floors.includes(code)).map((code) =>
    t(`chat.standingRules.floor.${code}`)
  )
}

type SentenceShape = 'plain' | 'mailAll' | 'list'

/** 每个档位有哪些句式。放行档只有邮件，「通常不问」必须带清单。 */
const SHAPES: Record<StandingRuleLevel, readonly SentenceShape[]> = {
  deny: ['plain', 'mailAll', 'list'],
  ask: ['plain', 'mailAll', 'list'],
  allow: ['mailAll', 'list'],
  allow_if: ['list']
}

/** 这个组合没有对应句式时返回空串（例如「通常不问」不限收件人，表单本来就不放行这种组合）。 */
export function ruleSentence(t: TFunction, input: RuleSentenceInput): string {
  const { actionClass, level, recipientMode, recipientCount, waitSeconds } = input
  const shape: SentenceShape =
    recipientMode === 'list' ? 'list' : isMailClass(actionClass) ? 'mailAll' : 'plain'
  if (!SHAPES[level].includes(shape)) return ''
  const key = `chat.standingRules.sentence.${level}.${shape}`
  const wait =
    waitSeconds === null
      ? t('chat.standingRules.waitUnknown')
      : t('chat.standingRules.wait', { seconds: waitSeconds })
  return t(key, {
    action: actionLabel(t, actionClass),
    count: recipientCount,
    wait
  })
}
