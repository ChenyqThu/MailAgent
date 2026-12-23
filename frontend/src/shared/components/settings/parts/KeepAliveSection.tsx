// 防休眠：只在用 Mail.app 收信时有意义，DavMail 收信时后端启动就会把它关掉。
// KEEP_ALIVE_ENABLED 默认关；KEEP_ALIVE_DIM 默认开，防休眠打开后才可调。

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'
import { useEnvStore } from '@shared/state/env'

import { AI_TAB_ANCHOR_SCROLL_MT } from '../aiTabAnchors'
import { EnvField } from './EnvField'
import { Section } from './Section'

export function KeepAliveSection(): React.ReactElement {
  const { t } = useTranslation()
  const keepAliveOn = useEnvStore((s) => {
    if (s.state.status !== 'ready') return false
    const raw = s.state.snapshot.values['KEEP_ALIVE_ENABLED'] ?? ''
    return raw === 'true' || raw === '1'
  })
  return (
    <Section
      id={SETTINGS_ANCHORS.keepAlive}
      className={AI_TAB_ANCHOR_SCROLL_MT}
      title={t('settings.keepAlive.title')}
      helper={t('settings.keepAlive.helper')}
    >
      <EnvField
        envKey="KEEP_ALIVE_ENABLED"
        control="toggle"
        label={t('settings.keepAlive.enabled.label')}
        helper={t('settings.keepAlive.enabled.helper')}
      />
      <EnvField
        envKey="KEEP_ALIVE_DIM"
        control="toggle"
        defaultOn
        disabled={!keepAliveOn}
        label={t('settings.keepAlive.dim.label')}
        helper={t('settings.keepAlive.dim.helper')}
      />
    </Section>
  )
}
