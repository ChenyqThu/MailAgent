// Notion 页的「写入与回写」：哪些邮件写进 Notion、隔多久把 Notion 里的改动写回来。
// 没连 Notion 时这几项都不起作用。

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { CollapsibleRegion } from '@shared/components/ui/collapsible'
import { useEnvStore } from '@shared/state/env'

import { EnvField } from './EnvField'
import { Section } from './Section'

export function NotionWriteSection(): React.ReactElement {
  const { t } = useTranslation()
  // 后端认的写法：忽略大小写和首尾空格，没设置时用「相对」。
  const fixed = useEnvStore(
    (s) =>
      s.state.status === 'ready' &&
      (s.state.snapshot.values['SYNC_DATE_MODE'] ?? '').trim().toLowerCase() === 'fixed'
  )

  return (
    <Section title={t('settings.sync.window.title')}>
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
            placeholder="14"
            min={1}
            max={365}
          />
        </CollapsibleRegion>
      </div>
      <EnvField
        envKey="REVERSE_SYNC_INTERVAL"
        control="number"
        label={t('settings.sync.reverseInterval.label')}
        helper={t('settings.sync.reverseInterval.helper')}
        unit={t('settings.units.seconds')}
        placeholder="30"
        min={5}
        max={300}
      />
    </Section>
  )
}
