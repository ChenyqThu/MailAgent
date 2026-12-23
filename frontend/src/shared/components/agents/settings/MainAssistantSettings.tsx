// P4a agent-config lane — 主 Agent 配置页。
//
// 🔴 主 Agent 不是 report_agent 的一行：身份走 chat.setAssistantIdentity（agent_config.db
// profile），身份文档走 StandingDocsSection（同一份数据、单一可写面）。**绝不**把它塞进
// PUT /api/report-agents 的 patch 通道（r8 §B.1 的唯一例外）。
//
// 保存语义：名字回显当前生效名但未编辑不落库（没改过 → 仍写 identity.name，
// 可能是 null = 跟随默认名，不把默认字面量写死进库）。
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { AssistantIdentity } from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import { primeAssistantIdentity, useAssistantIdentity } from '@shared/assistant/assistantIdentity'
import { describeError } from '@shared/lib/describeError'
import { StandingDocsSection } from '@shared/components/settings/custom-ai/StandingDocsSection'
import type { StatefulButtonState } from '@shared/components/ui/stateful-button'

import { AgentIdentityHeader } from '../AgentAvatar'
import { OFFICIAL_ASSISTANT_AVATAR } from '../agentAvatarIdentity'
import { MAIN_ASSISTANT_SEED } from '../shared'
import { Field } from '../drawers/Field'
import { ReadonlyCard, SettingsScaffold } from './sections'
import { MAIN_DRAFT_KEY, useSettingsForm } from './settingsDraft'

/** 名字上限（后端同款截断，PUT 前本地先切）。 */
const NAME_MAX = 40

export function MainAssistantSettings(): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const identity = useAssistantIdentity()

  const effectiveName = identity.name ?? t('chat.title')

  const form = useSettingsForm(MAIN_DRAFT_KEY, { name: effectiveName, avatar: identity.avatar })
  const { values, dirty } = form
  const [saveState, setSaveState] = useState<StatefulButtonState>('idle')
  const [error, setError] = useState<string | null>(null)

  const onSave = (): void => {
    const trimmed = values.name.trim()
    const next: AssistantIdentity = {
      name: dirty.name ? (trimmed ? trimmed.slice(0, NAME_MAX) : null) : identity.name,
      avatar: values.avatar
    }
    setSaveState('loading')
    setError(null)
    api.chat
      .setAssistantIdentity(next)
      .then((canonical) => {
        primeAssistantIdentity(canonical)
        form.markSaved(values)
        setSaveState('success')
        window.setTimeout(() => setSaveState('idle'), 1600)
      })
      .catch((err: unknown) => {
        console.error('[main-assistant] save identity failed', err)
        setSaveState('error')
        setError(t('agentSettings.main.saveFailed', { reason: describeError(err, t).message }))
      })
  }

  return (
    <SettingsScaffold
      title={effectiveName}
      subtitle={t('agentSettings.main.role')}
      error={error}
      save={{ state: saveState, onSave }}
      draft={{
        ...form,
        discard: () => {
          form.discard()
          setSaveState('idle')
          setError(null)
        }
      }}
      sections={{
        identity: (
          <Field label={t('agents.avatar.identityLabel')} hint={t('agents.mainAgent.identityHint')}>
            <AgentIdentityHeader
              agentId={MAIN_ASSISTANT_SEED}
              // 恒非 null：喂官方形象让预览与 chat 实际渲染一致；draft null = 回落官方形象。
              value={values.avatar ?? OFFICIAL_ASSISTANT_AVATAR}
              onChange={(avatar) => form.set({ avatar })}
              name={values.name}
              onNameChange={(name) => form.set({ name })}
              namePlaceholder={t('agents.mainAgent.namePlaceholder')}
            />
          </Field>
        ),
        instructions: (
          <>
            {/* r7 §二：与 设置 → AI → 身份文档 是同一份，改哪边都一样 —— 这条要写在面上。 */}
            <ReadonlyCard title={t('agentSettings.docs.injected')}>
              {t('agentSettings.docs.sameSource')}
            </ReadonlyCard>
            {/* 单一可写面纪律：内联的就是 设置 → AI 里那个同一个组件（同 react-query key）。 */}
            <div className="contents" data-own-save>
              <StandingDocsSection />
            </div>
          </>
        )
      }}
    />
  )
}
