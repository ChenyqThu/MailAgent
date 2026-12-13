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
import { CheckCircle2, Copy, ExternalLink, Globe, Loader2, RefreshCw } from 'lucide-react'

import { useEnvStore } from '@shared/state/env'
import { ConfirmDialog } from '@shared/components/ui/ConfirmDialog'
import { caps } from '@shared/lib/caps'
import { resolveApiBaseUrl } from '@shared/lib/apiBaseUrl'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { useClipboardCopy } from '@shared/hooks/useClipboardCopy'
import { useMailApi } from '@shared/hooks/useMailApi'
import { toastFailure } from '@shared/lib/toastFailure'
import { restartBackendServices, useRestartStore } from '@shared/state/restart'
import { cn } from '@shared/lib/cn'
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

function StatusChip({ state }: { state: ProbeState }): React.ReactElement {
  const { t } = useTranslation()
  const map: Record<ProbeState, { chipClass: string; dotClass: string; labelKey: string }> = {
    idle: {
      chipClass: 'bg-ink-3 text-ink-fg-2',
      dotClass: 'bg-ink-fg-3',
      labelKey: 'settings.remote.status.idle'
    },
    loading: {
      chipClass: 'bg-coral/15 text-coral',
      dotClass: 'bg-coral/100 animate-pulse motion-reduce:animate-none',
      labelKey: 'settings.remote.status.loading'
    },
    online: {
      chipClass: 'bg-ok/15 text-ok',
      dotClass: 'bg-ok',
      labelKey: 'settings.remote.status.online'
    },
    stopped: {
      chipClass: 'bg-ink-3 text-ink-fg-2',
      dotClass: 'bg-ink-fg-3',
      labelKey: 'settings.remote.status.stopped'
    },
    errored: {
      chipClass: 'bg-fail/15 text-fail',
      dotClass: 'bg-fail',
      labelKey: 'settings.remote.status.errored'
    },
    unknown: {
      chipClass: 'bg-ink-3 text-ink-fg-2',
      dotClass: 'bg-ink-fg-3',
      labelKey: 'settings.remote.status.unknown'
    }
  }
  const entry = map[state]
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

export function RemoteAccessTab(): React.ReactElement {
  const { t } = useTranslation()
  const tagClass = useCjkMonoSwap('text-meta font-mono')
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
        <h2 className="text-subj font-semibold tracking-tight text-ink-fg">
          {t('settings.remote.page.title')}
        </h2>
        <p className="text-aux text-ink-fg-1 mt-1.5">{t('settings.remote.page.intro')}</p>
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
            <span className="text-meta text-ink-fg-2">{t('settings.remote.warnAudience.tag')}</span>
          </Row>
        ) : null}

        {/* 进程状态 + 重启 */}
        <Row label={t('settings.remote.status.label')} helper={t('settings.remote.status.hint')}>
          <div className="flex items-center gap-2 flex-wrap">
            {/* 关掉开关、还没重启时，服务仍在运行。 */}
            <StatusChip state={remoteEnabled || probe === 'online' ? probe : 'idle'} />
            <HoverTip asChild text={t('settings.remote.status.refresh')}>
              <button
                type="button"
                onClick={() => void refreshStatus()}
                disabled={probe === 'loading'}
                aria-label={t('settings.remote.status.refresh')}
                className={cn(
                  'inline-flex h-7 w-7 items-center justify-center rounded-md',
                  'text-ink-fg-2 hover:bg-ink-3 hover:text-ink-fg',
                  'transition-colors duration-fast ease-standard',
                  'disabled:opacity-40 disabled:pointer-events-none'
                )}
              >
                <RefreshCw className={cn('size-3.5', probe === 'loading' && 'animate-spin')} />
              </button>
            </HoverTip>
          </div>
        </Row>

        {/* 重启 serve-api */}
        <Row label={t('settings.remote.restart.label')} helper={t('settings.remote.restart.hint')}>
          <button
            type="button"
            onClick={() => void handleRestart()}
            disabled={restarting}
            className={cn(
              'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-aux',
              'text-coral border border-coral/30 bg-coral/10 hover:bg-coral/15',
              'transition-colors duration-fast',
              'disabled:opacity-60 disabled:cursor-not-allowed'
            )}
          >
            {restarting ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            {restarting ? t('settings.remote.restart.busy') : t('settings.remote.restart.cta')}
          </button>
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
          <span className="text-aux font-mono text-ink-fg-1 break-all">
            {effectiveEmail || <span className="text-ink-fg-3">—</span>}
            {!allowedEmail.trim() && userEmail.trim() ? (
              <span className="ml-1 text-meta text-ink-fg-3">
                {t('settings.remote.url.emailFallback')}
              </span>
            ) : null}
          </span>
        </Row>

        {/* public 隧道 + cloudflared 托管 runbook 提示 */}
        <Row
          label={
            <span className="inline-flex items-center gap-1.5">
              <Globe className="size-3.5 text-ink-fg-2" />
              {t('settings.remote.runbook.label')}
            </span>
          }
          helper={t('settings.remote.runbook.hint')}
        >
          <span className={cn(tagClass, 'text-ink-fg-3')}>{t('settings.remote.runbook.tag')}</span>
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

/** Small copy-to-clipboard + open-external URL pill reused for local / team
 *  URLs. Kept inline (single-file scope) rather than promoted to parts/. */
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
          className="text-aux font-mono text-coral hover:underline truncate"
        >
          {url.replace(/^https?:\/\//, '')}
        </a>
      </HoverTip>
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={t('settings.remote.url.open')}
        className={cn(
          'shrink-0 inline-flex h-6 w-6 items-center justify-center rounded-md',
          'text-ink-fg-2 hover:bg-ink-3 hover:text-ink-fg',
          'transition-colors duration-fast ease-standard'
        )}
      >
        <ExternalLink className="size-3.5" />
      </a>
      <button
        type="button"
        onClick={onCopy}
        aria-label={t('settings.remote.url.copy')}
        className={cn(
          'shrink-0 inline-flex h-6 w-6 items-center justify-center rounded-md',
          'text-ink-fg-2 hover:bg-ink-3 hover:text-ink-fg',
          'transition-colors duration-fast ease-standard'
        )}
      >
        <span className="icon-swap">
          <span className="icon-swap-item" data-active={copied ? 'true' : 'false'}>
            <CheckCircle2 className="size-3.5 text-ok" />
          </span>
          <span className="icon-swap-item" data-active={copied ? 'false' : 'true'}>
            <Copy className="size-3.5" />
          </span>
        </span>
      </button>
    </div>
  )
}
