// Sprint 18 §PR D — Realtime & Storage tab.
//
// SSE 连接状态从 useEventsStatusStore (Sprint 16) 读, 主进程 events_bridge
// 持有 9200 SSE 长连接, 这里只展示 + 提供 reconnect CTA. Redis 事件源 + body
// 双写 + SSE server 开关都走 .env. 此 Tab 不含 Tier 2 Advanced (LOG_LEVEL /
// Outbox 4 项 / SSE host/port / dbPath / attachmentDir 等); PR F 在本 Tab
// 底部追加 AdvancedDisclosure 折叠.

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, RefreshCw } from 'lucide-react'

import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { redactSecrets } from '@shared/lib/redactSecrets'
import { useEventsStatusStore } from '@shared/state/eventsStatus'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { useMailApi } from '@shared/hooks/useMailApi'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess } from '@shared/state/toast'
import { cn } from '@shared/lib/cn'
import { SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'
import { useEnvStore } from '@shared/state/env'
import type { PersistentSettings } from '@shared/api/types'

import { AI_TAB_ANCHOR_SCROLL_MT } from '../aiTabAnchors'
import { LibrarySection } from '../LibrarySection'
import { PageHeader } from '../parts/PageHeader'
import { Section } from '../parts/Section'
import { Row } from '../parts/Row'
import { EnvField } from '../parts/EnvField'
import { AdvancedDisclosure } from '../parts/AdvancedDisclosure'
import { PathPicker } from '../parts/PathPicker'
import { settingsTabLabelKey } from '../settingsTabMeta'

function StatusChip({
  status
}: {
  status: ReturnType<typeof useEventsStatusStore.getState>['status']
}): React.ReactElement {
  const { t } = useTranslation()
  const map: Record<
    typeof status.state,
    { chipClass: string; dotClass: string; labelKey: string }
  > = {
    connected: {
      chipClass: 'bg-ok/15 text-ok',
      dotClass: 'bg-ok',
      labelKey: 'settings.realtime.connected'
    },
    connecting: {
      chipClass: 'bg-coral/15 text-coral',
      dotClass: 'bg-coral/100 animate-pulse motion-reduce:animate-none',
      labelKey: 'settings.realtime.connecting'
    },
    reconnecting: {
      chipClass: 'bg-coral/15 text-coral',
      dotClass: 'bg-coral/100 animate-pulse motion-reduce:animate-none',
      labelKey: 'settings.realtime.reconnecting'
    },
    disconnected: {
      chipClass: 'bg-fail/15 text-fail',
      dotClass: 'bg-fail',
      labelKey: 'settings.realtime.disconnected'
    },
    disabled: {
      chipClass: 'bg-ink-3 text-ink-fg-2',
      dotClass: 'bg-ink-fg-3',
      labelKey: 'settings.realtime.disabled'
    },
    idle: {
      chipClass: 'bg-ink-3 text-ink-fg-2',
      dotClass: 'bg-ink-fg-3',
      labelKey: 'settings.realtime.idle'
    }
  }
  const entry = map[status.state]
  const sizeClass = useCjkMonoSwap('text-meta font-mono')
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full',
        sizeClass,
        entry.chipClass
      )}
    >
      <span className={cn('w-1.5 h-1.5 rounded-full', entry.dotClass)} />
      {t(entry.labelKey)}
    </span>
  )
}

export function RealtimeStorageTab(): React.ReactElement {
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

  const showReconnect = status.state !== 'connected' && status.state !== 'disabled'

  return (
    <>
      <PageHeader
        eyebrow={t('settings.realtime.page.eyebrow')}
        title={t(settingsTabLabelKey('realtime'))}
        description={t('settings.realtime.page.intro')}
      />
      <Section title={t('settings.realtime.sse.title')} helper={t('settings.realtime.sse.helper')}>
        <Row label={t('settings.realtime.label')} helper={t('settings.realtime.hint')}>
          <div className="flex items-center gap-2 flex-wrap">
            <StatusChip status={status} />
            {showReconnect && (
              <button
                type="button"
                onClick={() => void handleReconnect()}
                disabled={reconnecting}
                className={cn(
                  'inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-aux',
                  'text-coral border border-coral/30 bg-coral/10 hover:bg-coral/15',
                  'transition-colors duration-fast',
                  'disabled:opacity-60 disabled:cursor-not-allowed'
                )}
              >
                {reconnecting ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <RefreshCw className="size-3" />
                )}
                {t('settings.realtime.reconnect')}
              </button>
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

      <div id={SETTINGS_ANCHORS.keepAlive} className={AI_TAB_ANCHOR_SCROLL_MT}>
        <KeepAliveSection />
      </div>

      {/* 资料库（design §1.5 / §8.2 / §9.1）：库占用 · 重扫 · 挂载列表 · 语义检索。
       *  落在「存储与远程」而不是自己一个 tab —— `SETTINGS_TABS` 是导航侧的枚举单源，
       *  多一个 tab 要连带 `settings.tabs.library` 文案与导航面一起改，那是另一条 lane 的文件。 */}
      <LibrarySection />

      <AdvancedSubsection />
    </>
  )
}

/** 防休眠保活 (Lane 2 #5) — 「要不要让 Mac 不睡」。
 *  ⚠️ 只对 Mail.app (AppleScript) 邮件源有意义: davmail 模式下后端启动时自动禁用
 *  keep-alive (service.py:94-98, IMAP/SMTP 不需要前台会话) —— helper 必须说清,
 *  否则对 davmail 用户它就是一个「开了什么都不发生」的假开关 (SYNC_MODE 同型)。
 *  KEEP_ALIVE_ENABLED 默认 false; DIM 默认 true (defaultOn), 仅保活开着才可调。 */
function KeepAliveSection(): React.ReactElement {
  const { t } = useTranslation()
  // ENABLED 的 .env 意图值 (默认 false → 未设即关), DIM 行随之禁用。
  const keepAliveOn = useEnvStore((s) => {
    if (s.state.status !== 'ready') return false
    const raw = s.state.snapshot.values['KEEP_ALIVE_ENABLED'] ?? ''
    return raw === 'true' || raw === '1'
  })
  return (
    <Section title={t('settings.keepAlive.title')} helper={t('settings.keepAlive.helper')}>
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

function AdvancedSubsection(): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const [settings, setSettings] = React.useState<PersistentSettings | null>(null)

  React.useEffect(() => {
    let cancelled = false
    void api.settings
      .get()
      .then((s) => {
        if (!cancelled) setSettings(s)
      })
      .catch(() => {
        /* HttpApi V2 stub — ignore on web build */
      })
    return () => {
      cancelled = true
    }
  }, [api])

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
          min={1}
          max={60}
        />
        <EnvField
          envKey="MAILAGENT_OUTBOX_MAX_ATTEMPTS"
          control="number"
          label={t('settings.advanced.outbox.attempts.label')}
          helper={t('settings.advanced.outbox.attempts.helper')}
          min={1}
          max={20}
        />
        <EnvField
          envKey="MAILAGENT_OUTBOX_CONCURRENCY"
          control="number"
          label={t('settings.advanced.outbox.concurrency.label')}
          helper={t('settings.advanced.outbox.concurrency.helper')}
          min={1}
          max={10}
        />
        <EnvField
          envKey="STATS_REPORT_INTERVAL"
          control="number"
          label={t('settings.advanced.stats.interval.label')}
          helper={t('settings.advanced.stats.interval.helper')}
          min={10}
          max={3600}
        />
        <EnvField
          envKey="SSE_LOCAL_HOST"
          control="readonly"
          label={t('settings.advanced.sse.host.label')}
          helper={t('settings.advanced.sse.host.helper')}
        />
        <EnvField
          envKey="SSE_LOCAL_PORT"
          control="readonly"
          label={t('settings.advanced.sse.port.label')}
          helper={t('settings.advanced.sse.port.helper')}
        />
        <PathPicker
          settingsKey="dbPath"
          label={t('settings.advanced.dbPath.label')}
          helper={t('settings.advanced.dbPath.helper')}
          pickerTitle={t('settings.advanced.dbPath.pickerTitle')}
          currentPath={settings?.dbPath ?? null}
          onPersisted={(next) => setSettings((cur) => (cur ? { ...cur, dbPath: next } : cur))}
        />
        <PathPicker
          settingsKey="attachmentDir"
          label={t('settings.advanced.attachmentDir.label')}
          helper={t('settings.advanced.attachmentDir.helper')}
          pickerTitle={t('settings.advanced.attachmentDir.pickerTitle')}
          currentPath={settings?.attachmentDir ?? null}
          onPersisted={(next) =>
            setSettings((cur) => (cur ? { ...cur, attachmentDir: next } : cur))
          }
        />
      </AdvancedDisclosure>
    </Section>
  )
}
