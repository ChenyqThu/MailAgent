// 设置 → AI →「规则与放行」（阶段 4 契约 12.5）：规则、放行记录、放行窗口三块。
// 规则的那句话完全由固定文案和结构化字段拼出，没有模型写的文字；这一节不放动画。

import * as React from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { useMailApi } from '@shared/hooks/useMailApi'
import { qk } from '@shared/lib/queryKeys'

import { Section } from '../parts/Section'
import { HitsBlock } from './HitsBlock'
import { RulesBlock } from './RulesBlock'
import { SendWindowBlock } from './SendWindowBlock'
import { useSendWindowSeconds } from './useSendWindowSeconds'

export function StandingRulesSection(): React.ReactElement {
  const { t } = useTranslation()
  const client = useQueryClient()
  const api = useMailApi()
  const windowSeconds = useSendWindowSeconds()

  React.useEffect(() => {
    return api.events.onEvent((ev) => {
      switch (ev.event_type) {
        case 'standing_rule.changed':
        case 'standing_rule.hit':
          void client.invalidateQueries({ queryKey: qk.standingRules.list() })
          void client.invalidateQueries({ queryKey: qk.standingRules.hits() })
          return
        case 'email.send.cancelled':
          void client.invalidateQueries({ queryKey: qk.standingRules.hits() })
          return
      }
    })
  }, [api, client])

  return (
    <Section title={t('settings.standingRules.title')} helper={t('settings.standingRules.helper')}>
      <RulesBlock windowSeconds={windowSeconds} />
      <HitsBlock />
      <SendWindowBlock />
    </Section>
  )
}
