// 远程访问：本机 API 服务（serve-api）的开关、Cloudflare Access 设置和状态。
//
// serve-api 由打包 App 的 BackendLifecycleManager 托管，本页只经 <EnvField> 写 .env、展示状态、
// 提供单独重启。除端口外都走顶部的重启横幅：
//   - MAILAGENT_REMOTE_ACCESS_ENABLED：键名沿用旧叫法，实际是整个 serve-api 的开关。AI 对话、
//     草稿写入、通知中心都靠它，所以关之前要确认。
//   - CF_AUDIENCE / CF_TEAM_DOMAIN / MAILAGENT_API_ALLOWED_EMAIL：只影响经 Cloudflare 隧道进来的
//     外网请求。Audience 留空时外网请求被拒绝，本机不受影响。
//   - MAILAGENT_API_PORT：窗口打开时就定了连哪个端口，这次启动内重启服务也仍用旧端口，要重新打开
//     App 才换，所以不进重启横幅，改成在行内提示。
//
// cloudflared 隧道由用户自己托管，不在 App 生命周期内。

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useEnvStore } from '@shared/state/env'
import { Check, Copy, ExternalLink, Loader2, RefreshCwIcon } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { StatusText, type StatusTextTone } from '@shared/components/ui/StatusText'
import { ConfirmDialog } from '@shared/components/ui/ConfirmDialog'
import { caps } from '@shared/lib/caps'
import { resolveApiBaseUrl } from '@shared/lib/apiBaseUrl'
import { useClipboardCopy } from '@shared/hooks/useClipboardCopy'
import { useMailApi } from '@shared/hooks/useMailApi'
import { toastFailure } from '@shared/lib/toastFailure'
import { restartBackendServices, useRestartStore } from '@shared/state/restart'
import { HoverTip } from '@shared/components/ui/HoverTip'

import { Section } from '../parts/Section'
import { Row } from '../parts/Row'
import { EnvField } from '../parts/EnvField'
import { DEFAULT_API_PORT } from '@shared/lib/ports'

// 占位符 / 空值回落的端口单源自 `@shared/lib/ports`（issue #68 —— 此前这里手抄
// 字符串 '8200'，后端默认端口一变，这个输入框就会教用户填错端口）。
const DEFAULT_API_PORT_TEXT = String(DEFAULT_API_PORT)

/** Read a single managed-env value out of the store without subscribing the
 *  whole component to every key — mirrors how EnvField pulls `s.state`. */
function useEnvValue(key: string): string {
  return useEnvStore((s) =>
    s.state.status === 'ready' ? (s.state.snapshot.values[key] ?? '') : ''
  )
}

function isToggleOn(value: string): boolean {
  // serveApiEnabled() 语义: !=='false' 即开 (默认开)。这里同步: 空 / 'true' / '1'
  // 都算开, 仅显式 'false' / '0' 关。
  const v = value.trim().toLowerCase()
  return v !== 'false' && v !== '0'
}

type ProbeState = 'idle' | 'loading' | 'online' | 'stopped' | 'errored' | 'unknown'

const PROBE_TIMEOUT_MS = 3_000
const PROBE_RETRY_MS = 1_500
const RESTART_GRACE_MS = 20_000

/** 直接问本机 API 服务自己；services.status() 只报告邮件同步服务。 */
async function probeLocalApi(): Promise<ProbeState> {
  try {
    const res = await fetch(`${resolveApiBaseUrl()}/health`, {
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS)
    })
    return res.ok ? 'online' : 'errored'
  } catch (err) {
    return err instanceof DOMException && err.name === 'TimeoutError' ? 'unknown' : 'stopped'
  }
}

const PROBE_STATUS: Record<ProbeState, { tone: StatusTextTone; labelKey: string }> = {
  idle: { tone: 'neutral', labelKey: 'settings.remote.status.idle' },
  loading: { tone: 'neutral', labelKey: 'settings.remote.status.loading' },
  online: { tone: 'neutral', labelKey: 'settings.remote.status.online' },
  stopped: { tone: 'neutral', labelKey: 'settings.remote.status.stopped' },
  errored: { tone: 'fail', labelKey: 'settings.remote.status.errored' },
  unknown: { tone: 'neutral', labelKey: 'settings.remote.status.unknown' }
}

function ProbeStatus({ state }: { state: ProbeState }): React.ReactElement {
  const { t } = useTranslation()
  const { tone, labelKey } = PROBE_STATUS[state]
  return (
    <StatusText
      tone={tone}
      icon={
        state === 'loading' ? (
          <Loader2 className="animate-spin motion-reduce:animate-none" />
        ) : undefined
      }
    >
      {t(labelKey)}
    </StatusText>
  )
}

export function RemoteAccessTab(): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()

  const enabledRaw = useEnvValue('MAILAGENT_REMOTE_ACCESS_ENABLED')
  const cfTeamDomain = useEnvValue('CF_TEAM_DOMAIN')
  const cfAudience = useEnvValue('CF_AUDIENCE')
  const apiPort = useEnvValue('MAILAGENT_API_PORT')
  const allowedEmail = useEnvValue('MAILAGENT_API_ALLOWED_EMAIL')
  const userEmail = useEnvValue('USER_EMAIL')

  const remoteEnabled = isToggleOn(enabledRaw)
  // CF/port/email 仅在远程访问开启时可编辑。
  const subFieldsDisabled = !remoteEnabled

  const restarting = useRestartStore((s) => s.restarting)
  const lastRestartAt = useRestartStore((s) => s.lastRestartAt)
  const [confirmOff, setConfirmOff] = React.useState<(() => void) | null>(null)

  // 结果记着它是哪次重启之后测的；又重启过，旧结果就不算数。
  const [probed, setProbed] = React.useState<{
    state: ProbeState
    restartedAt: number | null
  } | null>(null)
  const probe: ProbeState =
    restarting || probed === null || probed.restartedAt !== lastRestartAt ? 'loading' : probed.state

  async function refreshStatus(): Promise<void> {
    setProbed(null)
    setProbed({ state: await probeLocalApi(), restartedAt: lastRestartAt })
  }

  React.useEffect(() => {
    if (restarting) return
    let cancelled = false
    let timer: number | undefined
    // 重启命令返回后，服务还要几秒才开始应答。
    const retryUntil = (lastRestartAt ?? 0) + RESTART_GRACE_MS
    const run = async (): Promise<void> => {
      const state = await probeLocalApi()
      if (cancelled) return
      if (state !== 'online' && Date.now() < retryUntil) {
        timer = window.setTimeout(() => void run(), PROBE_RETRY_MS)
        return
      }
      setProbed({ state, restartedAt: lastRestartAt })
    }
    void run()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [restarting, lastRestartAt])

  async function handleRestart(): Promise<void> {
    await restartBackendServices(api, t, ['serve-api'])
  }

  // 访问 URL 展示: public 隧道 hostname 是用户自管的 cloudflared tunnel, 非 app
  // 持有的 env, 无法硬拼出去。能从已知 env 给出的是 Cloudflare Zero Trust 团队
  // 域名 (dashboard) + 本地 loopback 地址。public app URL 走 runbook 文案提示
  // (用户在 cloudflared 配置里把 tunnel hostname 指向 127.0.0.1:<port>/app)。
  const port = (apiPort.trim() || DEFAULT_API_PORT_TEXT).trim()
  const localUrl = `http://127.0.0.1:${port}/app`
  const teamDomainUrl = cfTeamDomain.trim()
    ? `https://${cfTeamDomain.trim().replace(/^https?:\/\//, '')}`
    : ''
  // 这个窗口连着的端口。跟设置里的不一样，说明改动还没生效。
  const envReady = useEnvStore((s) => s.state.status === 'ready')
  const portPending = envReady && caps.envWrite && new URL(resolveApiBaseUrl()).port !== port
  const effectiveEmail = allowedEmail.trim() || userEmail.trim()

  const { copied, copy: writeClipboard } = useClipboardCopy()
  const copy = (value: string, which: string): void =>
    writeClipboard(value, which, {
      onFailed: (error) => toastFailure({ title: t('settings.remote.url.copyFailed'), error, t })
    })

  return (
    <>
      {/* 接在「存储与远程」页下面，那一页已经有 h1。 */}
      <header className="mb-[var(--settings-block-gap,1.75rem)]">
        <h2 className="text-lead font-semibold text-ink-fg">{t('settings.remote.page.title')}</h2>
        <p className="mt-1 text-aux text-ink-fg-2">{t('settings.remote.page.intro')}</p>
      </header>

      <Section title={t('settings.remote.gate.title')} helper={t('settings.remote.gate.helper')}>
        <EnvField
          envKey="MAILAGENT_REMOTE_ACCESS_ENABLED"
          control="toggle"
          defaultOn
          label={t('settings.remote.enabled.label')}
          helper={t('settings.remote.enabled.helper')}
          onBeforeToggle={(checked, proceed) => {
            if (checked) proceed()
            else setConfirmOff(() => proceed)
          }}
        />
      </Section>

      <Section title={t('settings.remote.cf.title')} helper={t('settings.remote.cf.helper')}>
        <EnvField
          envKey="CF_AUDIENCE"
          control="text"
          disabled={subFieldsDisabled}
          label={t('settings.remote.audience.label')}
          helper={t('settings.remote.audience.helper')}
          placeholder={t('settings.remote.audience.placeholder')}
        />
        <EnvField
          envKey="CF_TEAM_DOMAIN"
          control="text"
          disabled={subFieldsDisabled}
          label={t('settings.remote.teamDomain.label')}
          helper={t('settings.remote.teamDomain.helper')}
          placeholder="your-team.cloudflareaccess.com"
        />
      </Section>

      <Section title={t('settings.remote.api.title')} helper={t('settings.remote.api.helper')}>
        <EnvField
          envKey="MAILAGENT_API_PORT"
          control="number"
          disabled={subFieldsDisabled}
          format="port"
          hotReload
          label={t('settings.remote.port.label')}
          helper={
            <>
              {t('settings.remote.port.helper')}
              {portPending ? (
                <span className="block text-warn">{t('settings.remote.port.pending')}</span>
              ) : null}
            </>
          }
          placeholder={DEFAULT_API_PORT_TEXT}
        />
        <EnvField
          envKey="MAILAGENT_API_ALLOWED_EMAIL"
          control="text"
          disabled={subFieldsDisabled}
          label={t('settings.remote.allowedEmail.label')}
          helper={t('settings.remote.allowedEmail.helper')}
          placeholder={userEmail.trim() || 'you@example.com'}
        />
      </Section>

      <Section
        title={t('settings.remote.statusSection.title')}
        helper={t('settings.remote.statusSection.helper')}
      >
        {remoteEnabled && !cfAudience.trim() ? (
          <Row
            label={t('settings.remote.warnAudience.label')}
            helper={t('settings.remote.warnAudience.hint')}
          >
            <span className="text-aux text-ink-fg-2">{t('settings.remote.warnAudience.tag')}</span>
          </Row>
        ) : null}

        {/* 进程状态 + 重启 */}
        <Row label={t('settings.remote.status.label')} helper={t('settings.remote.status.hint')}>
          <div className="flex items-center gap-2 flex-wrap">
            {/* 关掉开关、还没重启时，服务仍在运行。 */}
            <ProbeStatus state={remoteEnabled || probe === 'online' ? probe : 'idle'} />
            <HoverTip asChild text={t('settings.remote.status.refresh')}>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void refreshStatus()}
                pending={probe === 'loading'}
                aria-label={t('settings.remote.status.refresh')}
                className="size-7 px-0 text-ink-fg-2"
              >
                <RefreshCwIcon size={14} />
              </Button>
            </HoverTip>
          </div>
        </Row>

        {/* 重启 serve-api */}
        <Row label={t('settings.remote.restart.label')} helper={t('settings.remote.restart.hint')}>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void handleRestart()}
            pending={restarting}
            pendingLabel={t('settings.remote.restart.busy')}
          >
            <RefreshCwIcon size={14} />
            {t('settings.remote.restart.cta')}
          </Button>
        </Row>

        {/* 本地访问地址 */}
        <Row
          label={t('settings.remote.url.localLabel')}
          helper={t('settings.remote.url.localHint')}
        >
          <UrlPill
            url={localUrl}
            copied={copied === 'local'}
            onCopy={() => copy(localUrl, 'local')}
            t={t}
          />
        </Row>

        {/* Cloudflare 团队域名 dashboard */}
        {teamDomainUrl ? (
          <Row
            label={t('settings.remote.url.teamLabel')}
            helper={t('settings.remote.url.teamHint')}
          >
            <UrlPill
              url={teamDomainUrl}
              copied={copied === 'team'}
              onCopy={() => copy(teamDomainUrl, 'team')}
              t={t}
            />
          </Row>
        ) : null}

        {/* 放行邮箱回显 */}
        <Row
          label={t('settings.remote.url.emailLabel')}
          helper={t('settings.remote.url.emailHint')}
        >
          <span className="break-all text-aux text-ink-fg-1">
            {effectiveEmail || <span className="text-ink-fg-3">—</span>}
            {!allowedEmail.trim() && userEmail.trim() ? (
              <span className="ml-1 text-ink-fg-2">{t('settings.remote.url.emailFallback')}</span>
            ) : null}
          </span>
        </Row>

        {/* public 隧道 + cloudflared 托管 runbook 提示 */}
        <Row label={t('settings.remote.runbook.label')} helper={t('settings.remote.runbook.hint')}>
          <span className="text-aux text-ink-fg-2">{t('settings.remote.runbook.tag')}</span>
        </Row>
      </Section>
      <ConfirmDialog
        open={confirmOff !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmOff(null)
        }}
        title={t('settings.remote.disable.title')}
        description={t('settings.remote.disable.body')}
        confirmLabel={t('settings.remote.disable.confirm')}
        onConfirm={() => {
          confirmOff?.()
          setConfirmOff(null)
        }}
      />
    </>
  )
}

/** 地址，后面跟打开和复制。 */
function UrlPill({
  url,
  copied,
  onCopy,
  t
}: {
  url: string
  copied: boolean
  onCopy: () => void
  t: (key: string, opts?: Record<string, unknown>) => string
}): React.ReactElement {
  return (
    <div className="inline-flex items-center gap-1.5 max-w-[300px]">
      <HoverTip asChild text={url}>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="truncate font-mono text-aux text-ink-fg-1 hover:text-ink-fg hover:underline"
        >
          {url.replace(/^https?:\/\//, '')}
        </a>
      </HoverTip>
      <HoverTip asChild text={t('settings.remote.url.open')}>
        <Button asChild variant="ghost" size="sm" className="size-7 px-0 text-ink-fg-2">
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t('settings.remote.url.open')}
          >
            <ExternalLink className="size-3.5" />
          </a>
        </Button>
      </HoverTip>
      <HoverTip asChild text={t('settings.remote.url.copy')}>
        <Button
          variant="ghost"
          size="sm"
          onClick={onCopy}
          aria-label={t('settings.remote.url.copy')}
          className="size-7 px-0 text-ink-fg-2 [&_svg]:size-3.5"
        >
          <span className="icon-swap">
            <span className="icon-swap-item" data-active={copied ? 'true' : 'false'}>
              <Check />
            </span>
            <span className="icon-swap-item" data-active={copied ? 'false' : 'true'}>
              <Copy />
            </span>
          </span>
        </Button>
      </HoverTip>
    </div>
  )
}
