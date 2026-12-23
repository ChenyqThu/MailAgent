// 「同步」页的前两节：隔多久检查新邮件、补回历史邮件。日历同步在 AccountsTab，按收信方式显示。

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'

import { Section } from '../parts/Section'
import { EnvField } from '../parts/EnvField'
import { HistorySyncSection } from '../parts/HistorySyncSection'
import { AI_TAB_ANCHOR_SCROLL_MT } from '../aiTabAnchors'

export function SyncTab(): React.ReactElement {
  const { t } = useTranslation()

  return (
    <>
      <Section>
        <EnvField
          envKey="RADAR_POLL_INTERVAL"
          control="number"
          label={t('settings.sync.radarInterval.label')}
          helper={t('settings.sync.radarInterval.helper')}
          unit={t('settings.units.seconds')}
          placeholder="5"
          min={1}
          max={60}
        />
      </Section>

      <div id={SETTINGS_ANCHORS.historySync} className={AI_TAB_ANCHOR_SCROLL_MT}>
        <HistorySyncSection />
      </div>
    </>
  )
}
