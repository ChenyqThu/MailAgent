// 规则的那句话：只由固定文案和结构化字段拼出，没有模型写的文字。
// 收件人、助手编号、事项编号一律作为文本节点放进去，不当成链接或格式。

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import {
  actionLabel,
  DEFAULT_SEND_WINDOW_SECONDS,
  floorLabel,
  isReleaseLevel,
  levelLabel,
  RELEASE_FLOORS,
  scopeLabel,
  type RuleFields
} from './ruleText'

export function RuleSentence({
  rule,
  windowSeconds,
  floors
}: {
  rule: RuleFields
  /** 放行窗口秒数 */
  windowSeconds?: number
  /** 预览回答里会挡住放行的情形；没有预览时按契约 4.4 的整张清单 */
  floors?: readonly string[]
}): React.ReactElement {
  const { t } = useTranslation()
  const recipients = rule.recipients !== null && rule.recipients.length > 0 ? rule.recipients : null
  const releasing = isReleaseLevel(rule.level)
  const key = releasing
    ? recipients
      ? 'releaseList'
      : 'releaseAny'
    : recipients
      ? 'tightenRecipients'
      : 'tighten'
  const sentence = t(`settings.standingRules.sentence.${key}`, {
    scope: scopeLabel(t, rule),
    action: actionLabel(t, rule.action_class),
    level: levelLabel(t, rule.level),
    count: recipients?.length ?? 0,
    seconds: windowSeconds ?? DEFAULT_SEND_WINDOW_SECONDS
  })
  const shownFloors = floors ?? RELEASE_FLOORS
  return (
    <div className="min-w-0 space-y-1.5" data-testid="standing-rule-sentence">
      <p className="text-aux text-ink-fg">{sentence}</p>
      {recipients !== null && (
        <ul
          aria-label={t('settings.standingRules.sentence.recipientsLabel')}
          className="flex flex-wrap gap-1.5"
        >
          {recipients.map((address, index) => (
            <li
              key={`${index}:${address}`}
              className="max-w-full whitespace-pre-wrap break-all rounded bg-ink-3 px-1.5 py-0.5 font-mono text-micro text-ink-fg-1"
            >
              {address}
            </li>
          ))}
        </ul>
      )}
      {releasing && shownFloors.length > 0 && (
        <div>
          <p className="text-aux text-ink-fg-2">
            {t('settings.standingRules.sentence.floorsIntro')}
          </p>
          <ul className="list-disc space-y-0.5 pl-4 text-aux text-ink-fg-2">
            {shownFloors.map((code) => (
              <li key={code}>{floorLabel(t, code)}</li>
            ))}
          </ul>
        </div>
      )}
      {rule.level === 'ask' && (
        <p className="text-aux text-ink-fg-2">{t('settings.standingRules.sentence.askNote')}</p>
      )}
    </div>
  )
}
