// 「存储与远程」的资料库页和实时更新页；远程访问页在 RemoteAccessTab。
//
// SSE 连接状态从 useEventsStatusStore (Sprint 16) 读, 主进程 events_bridge
// 持有 9200 SSE 长连接, 这里只展示 + 提供 reconnect CTA. Redis 事件源 + body
// 双写 + SSE server 开关都走 .env。

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { Loader2, RefreshCwIcon } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { StatusText, type StatusTextTone } from '@shared/components/ui/StatusText'
import { redactSecrets } from '@shared/lib/redactSecrets'
import { useEventsStatusStore } from '@shared/state/eventsStatus'
import { useMailApi } from '@shared/hooks/useMailApi'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess } from '@shared/state/toast'
import { SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'

import { AI_TAB_ANCHOR_SCROLL_MT } from '../aiTabAnchors'
import { LibrarySection } from '../LibrarySection'
import { Section } from '../parts/Section'
import { Row } from '../parts/Row'
import { EnvField } from '../parts/EnvField'
import { AdvancedDisclosure } from '../parts/AdvancedDisclosure'
import { DbLocationRow } from '../parts/DbLocationRow'

const SSE_STATUS: Record<
  ReturnType<typeof useEventsStatusStore.getState>['status']['state'],
  { tone: StatusTextTone; busy?: boolean; labelKey: string }
> = {
  connected: { tone: 'neutral', labelKey: 'settings.realtime.connected' },
  connecting: { tone: 'neutral', busy: true, labelKey: 'settings.realtime.connecting' },
  reconnecting: { tone: 'warn', labelKey: 'settings.realtime.reconnecting' },
  disconnected: { tone: 'fail', labelKey: 'settings.realtime.disconnected' },
  disabled: { tone: 'neutral', labelKey: 'settings.realtime.disabled' },
  idle: { tone: 'neutral', labelKey: 'settings.realtime.idle' }
}

export function RealtimeLibraryPage(): React.ReactElement {
  return <LibrarySection />
}

export function RealtimeLivePage(): React.ReactElement {
  const { t } = useTranslation()
  const status = useEventsStatusStore((s) => s.status)
  const api = useMailApi()
  const [reconnecting, setReconnecting] = React.useState(false)

  async function handleReconnect(): Promise<void> {
    setReconnecting(true)
    try {
      await api.events.reconnect()
      toastSuccess(t('settings.realtime.reconnectRequested'))
    } catch (err) {
      toastFailure({ title: t('settings.realtime.reconnectFailed'), error: err, t })
    } finally {
      // Small grace period so the spinner is visible even when the IPC is
      // near-instant — the renderer shouldn't blink the button state.
      setTimeout(() => setReconnecting(false), 600)
    }
  }

  const sse = SSE_STATUS[status.state]
  const showReconnect = status.state !== 'connected' && status.state !== 'disabled'

  return (
    <>
      <Section title={t('settings.realtime.sse.title')}>
        <Row label={t('settings.realtime.label')} helper={t('settings.realtime.hint')}>
          <div className="flex items-center gap-2 flex-wrap">
            <StatusText
              tone={sse.tone}
              icon={
                sse.busy ? (
                  <Loader2 className="animate-spin motion-reduce:animate-none" />
                ) : undefined
              }
            >
              {t(sse.labelKey)}
            </StatusText>
            {showReconnect && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void handleReconnect()}
                pending={reconnecting}
              >
                <RefreshCwIcon size={14} />
                {t('settings.realtime.reconnect')}
              </Button>
            )}
            {status.lastError ? (
              <CopyDetailsButton details={redactSecrets(status.lastError)} />
            ) : null}
          </div>
        </Row>
        <EnvField
          envKey="MAILAGENT_SSE_ENABLED"
          control="toggle"
          defaultOn
          label={t('settings.realtime.sse.enabled.label')}
          helper={t('settings.realtime.sse.enabled.helper')}
        />
      </Section>

      <Section
        title={t('settings.realtime.redis.title')}
        helper={t('settings.realtime.redis.helper')}
      >
        <EnvField
          envKey="REDIS_EVENTS_ENABLED"
          control="toggle"
          label={t('settings.realtime.redis.enabled.label')}
          helper={t('settings.realtime.redis.enabled.helper')}
        />
        <EnvField
          envKey="REDIS_URL"
          control="text"
          format="redisUrl"
          label={t('settings.realtime.redis.url.label')}
          helper={t('settings.realtime.redis.url.helper')}
          placeholder="redis://localhost:6379"
        />
      </Section>

      <Section
        title={t('settings.realtime.body.title')}
        helper={t('settings.realtime.body.helper')}
      >
        <EnvField
          envKey="BODY_DUAL_WRITE_ENABLED"
          control="toggle"
          defaultOn
          label={t('settings.realtime.body.dualWrite.label')}
          helper={t('settings.realtime.body.dualWrite.helper')}
        />
      </Section>

      <AdvancedSubsection />
    </>
  )
}

function AdvancedSubsection(): React.ReactElement {
  const { t } = useTranslation()

  return (
    <Section title={t('settings.advanced.title')}>
      <AdvancedDisclosure
        label={t('settings.advanced.toggle')}
        helper={t('settings.advanced.helper')}
      >
        <div id={SETTINGS_ANCHORS.logLevel} className={AI_TAB_ANCHOR_SCROLL_MT}>
          <EnvField
            envKey="LOG_LEVEL"
            control="select"
            label={t('settings.advanced.logLevel.label')}
            helper={t('settings.advanced.logLevel.helper')}
            options={[
              { value: 'DEBUG', label: 'DEBUG' },
              { value: 'INFO', label: 'INFO' },
              { value: 'WARNING', label: 'WARNING' },
              { value: 'ERROR', label: 'ERROR' }
            ]}
          />
        </div>
        <EnvField
          envKey="MAILAGENT_OUTBOX_POLL_INTERVAL_SEC"
          control="number"
          label={t('settings.advanced.outbox.poll.label')}
          helper={t('settings.advanced.outbox.poll.helper')}
          unit={t('settings.units.seconds')}
          placeholder="5"
          min={1}
          max={60}
        />
        <EnvField
          envKey="MAILAGENT_OUTBOX_MAX_ATTEMPTS"
          control="number"
          label={t('settings.advanced.outbox.attempts.label')}
          helper={t('settings.advanced.outbox.attempts.helper')}
          placeholder="5"
          min={1}
          max={20}
        />
        <EnvField
          envKey="MAILAGENT_OUTBOX_CONCURRENCY"
          control="number"
          label={t('settings.advanced.outbox.concurrency.label')}
          placeholder="3"
          min={1}
          max={10}
        />
        <div id={SETTINGS_ANCHORS.dataLocation} className={AI_TAB_ANCHOR_SCROLL_MT}>
          <DbLocationRow />
        </div>
      </AdvancedDisclosure>
    </Section>
  )
}
