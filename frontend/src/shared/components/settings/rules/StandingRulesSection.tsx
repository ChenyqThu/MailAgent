// 设置 → AI →「对外动作的规则」（阶段 4 契约 12.5）：规则、规则命中记录、本任务内授权、发出前等待四块。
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
import { TaskGrantsBlock } from './TaskGrantsBlock'
import { taskGrantsKey } from './taskGrantsKey'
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
          void client.invalidateQueries({ queryKey: taskGrantsKey })
          return
        case 'email.send.cancelled':
          void client.invalidateQueries({ queryKey: qk.standingRules.hits() })
          void client.invalidateQueries({ queryKey: taskGrantsKey })
          return
      }
    })
  }, [api, client])

  return (
    <Section title={t('settings.standingRules.title')} helper={t('settings.standingRules.helper')}>
      <RulesBlock windowSeconds={windowSeconds} />
      <HitsBlock />
      <TaskGrantsBlock />
      <SendWindowBlock />
    </Section>
  )
}
