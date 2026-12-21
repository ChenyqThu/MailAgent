// 规则文案用到的词表和标签函数。

import type { TFunction } from 'i18next'

import {
  STANDING_ACTION_CLASSES,
  STANDING_FLOOR_CODES,
  STANDING_RULE_LEVELS
} from '@shared/lib/standingRuleVocab'

/** 放行窗口的缺省秒数（契约 3.5）；设置还没读到时句子里先用它 */
export const DEFAULT_SEND_WINDOW_SECONDS = 60

/** 能带收件人清单的两类（契约 4.1） */
export const EMAIL_ACTION_CLASSES: readonly string[] = [
  'email.send.internal',
  'email.send.external'
]

const RELEASE_LEVELS: readonly string[] = ['allow', 'allow_if']
/** 放行档的硬性清单（契约 4.4 去掉「这一类不可放行」）；已建的规则没有预览，按这一份写 */
export const RELEASE_FLOORS: readonly string[] = STANDING_FLOOR_CODES.slice(1)
const KNOWN_FLOORS: readonly string[] = STANDING_FLOOR_CODES
const KNOWN_LEVELS: readonly string[] = STANDING_RULE_LEVELS
const KNOWN_ACTIONS: readonly string[] = STANDING_ACTION_CLASSES

export function isReleaseLevel(level: string): boolean {
  return RELEASE_LEVELS.includes(level)
}

export interface RuleFields {
  action_class: string
  level: string
  scope_kind: string
  scope_matter_id: number | null
  scope_matter_public_id: string | null
  scope_agent_id: string | null
  recipients: string[] | null
}

function known(t: TFunction, group: string, value: string, set: readonly string[]): string {
  return set.includes(value) ? t(`settings.standingRules.${group}.${value}`) : value
}

export const levelLabel = (t: TFunction, level: string): string =>
  known(t, 'level', level, KNOWN_LEVELS)
export const actionLabel = (t: TFunction, action: string): string =>
  known(t, 'action', action, KNOWN_ACTIONS)
export const floorLabel = (t: TFunction, code: string): string =>
  known(t, 'floor', code, KNOWN_FLOORS)

export function scopeLabel(
  t: TFunction,
  scope: Pick<
    RuleFields,
    'scope_kind' | 'scope_matter_id' | 'scope_matter_public_id' | 'scope_agent_id'
  >
): string {
  if (scope.scope_kind === 'matter')
    return t('settings.standingRules.scope.matter', {
      id: scope.scope_matter_public_id ?? String(scope.scope_matter_id ?? '')
    })
  if (scope.scope_kind === 'agent')
    return t('settings.standingRules.scope.agent', { id: scope.scope_agent_id ?? '' })
  return t('settings.standingRules.scope.global')
}
