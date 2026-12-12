// Sprint 18 §PR D — Sync tab. 增量同步窗口 + 节拍 (reverse sync)。
// 日历配置已迁至「账户」Tab 的日历同步 Section (按 backend 分流 AppleScript / CalDAV)。
// 全部走 .env, restart=yes (config.py 单例化, 不支持热 reload).

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { CollapsibleRegion } from '@shared/components/ui/collapsible'
import { useEnvStore } from '@shared/state/env'
import { SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'

import { PageHeader } from '../parts/PageHeader'
import { Section } from '../parts/Section'
import { EnvField } from '../parts/EnvField'
import { HistorySyncSection } from '../parts/HistorySyncSection'
import { AI_TAB_ANCHOR_SCROLL_MT } from '../aiTabAnchors'

export interface SyncTabProps {
  /** 当嵌入「账户与同步」整合页时，由宿主 Tabs 统一渲染 PageHeader，此处跳过重复页头。 */
  embedded?: boolean
}

export function SyncTab({ embedded = false }: SyncTabProps = {}): React.ReactElement {
  const { t } = useTranslation()
  // 后端认的写法：忽略大小写和首尾空格，没设置时用「相对」。
  const fixed = useEnvStore(
    (s) =>
      s.state.status === 'ready' &&
      (s.state.snapshot.values['SYNC_DATE_MODE'] ?? '').trim().toLowerCase() === 'fixed'
  )

  return (
    <>
      {!embedded ? (
        <PageHeader
          eyebrow={t('settings.sync.page.eyebrow')}
          title={t('settings.sync.page.title')}
          description={t('settings.sync.page.intro')}
        />
      ) : null}
      <Section title={t('settings.sync.window.title')} helper={t('settings.sync.window.helper')}>
        <EnvField
          envKey="SYNC_DATE_MODE"
          control="select"
          label={t('settings.sync.dateMode.label')}
          helper={t('settings.sync.dateMode.helper')}
          placeholderOnEmpty
          placeholder={t('settings.sync.dateMode.relative')}
          options={[
            { value: 'fixed', label: t('settings.sync.dateMode.fixed') },
            { value: 'relative', label: t('settings.sync.dateMode.relative') }
          ]}
        />
        <div>
          <CollapsibleRegion expanded={fixed}>
            <EnvField
              envKey="SYNC_START_DATE"
              control="date"
              label={t('settings.sync.startDate.label')}
              helper={t('settings.sync.startDate.helper')}
            />
          </CollapsibleRegion>
          <CollapsibleRegion expanded={!fixed}>
            <EnvField
              envKey="SYNC_LOOKBACK_DAYS"
              control="number"
              label={t('settings.sync.lookbackDays.label')}
              helper={t('settings.sync.lookbackDays.helper')}
              min={1}
              max={365}
            />
          </CollapsibleRegion>
        </div>
      </Section>

      <div id={SETTINGS_ANCHORS.historySync} className={AI_TAB_ANCHOR_SCROLL_MT}>
        <HistorySyncSection />
      </div>

      <Section title={t('settings.sync.cadence.title')}>
        <EnvField
          envKey="RADAR_POLL_INTERVAL"
          control="number"
          label={t('settings.sync.radarInterval.label')}
          helper={t('settings.sync.radarInterval.helper')}
          min={1}
          max={60}
        />
        <EnvField
          envKey="REVERSE_SYNC_INTERVAL"
          control="number"
          label={t('settings.sync.reverseInterval.label')}
          helper={t('settings.sync.reverseInterval.helper')}
          min={5}
          max={300}
        />
      </Section>
    </>
  )
}
