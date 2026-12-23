// 一次工具调用的参数怎么给人看：字段列表，和收在「查看原始参数」里的原文。

import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import { Disclosure } from '@shared/components/ui/Disclosure'

import {
  approvalFieldLabel,
  approvalValueText,
  inheritsWhenEmpty,
  INTERNAL_FIELDS
} from '../approvalFields'
import { CardParams, CardText, type CardParam } from './_cardShell'
import { EmailActionTarget } from './generic/EmailActionTarget'

const EMAIL_ID_FIELDS = new Set(['internal_id', 'draft_internal_id'])

function paramRows(
  toolName: string,
  input: Record<string, unknown>,
  t: TFunction,
  locale: string
): CardParam[] {
  return Object.entries(input)
    .filter(([name, value]) => value !== undefined && !INTERNAL_FIELDS.has(name))
    .map(([name, value]) => ({
      id: name,
      label: approvalFieldLabel(name, t),
      value:
        EMAIL_ID_FIELDS.has(name) && typeof value === 'number' ? (
          <EmailActionTarget internalId={value} />
        ) : (
          <div className="scrollbar-thin max-h-40 overflow-auto whitespace-pre-wrap break-words">
            {inheritsWhenEmpty(toolName, name, value)
              ? t('chat.approvalField.inherited')
              : approvalValueText(name, value, t, locale)}
          </div>
        )
    }))
}

/** 不认识的参数也照样列出来：漏掉一项就等于让人盲批。 */
export function ApprovalInputFields({
  toolName,
  input
}: {
  toolName: string
  input: Record<string, unknown>
}): React.JSX.Element {
  const { t, i18n } = useTranslation()
  const rows = paramRows(toolName, input, t, i18n.language)
  return rows.length > 0 ? (
    <CardParams items={rows} />
  ) : (
    <div className="text-aux text-ink-fg-2">{t('agents.custom.runs.noParams')}</div>
  )
}

export function RawParams({
  toolName,
  input
}: {
  toolName: string
  input: unknown
}): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <Disclosure title={t('agents.custom.runs.rawParams')} className="mt-2">
      <CardText mono>
        {/* eslint-disable-next-line mailagent/no-raw-enum-on-screen -- 这里就是给人核对原文的 */}
        {toolName}
        {'\n'}
        {JSON.stringify(input, null, 2)}
      </CardText>
    </Disclosure>
  )
}
