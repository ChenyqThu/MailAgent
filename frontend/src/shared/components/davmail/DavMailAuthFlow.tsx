// 可复用的 DavMail Microsoft 365 OAuth 授权流（设置弹窗重认证 + 引导首次授权 + 内置卡片内联授权共用）。
// 🔴 回调解析与 token 写入均由后端完成；code / token 绝不进日志或 toast。

import '@shared/i18n'

import * as React from 'react'
import { AlertTriangle, CheckCircle2, Copy, ExternalLink, Info, Loader2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import type { DavMailReauthResult, DavMailReauthStart } from '@shared/api/types'
import { openExternal } from '@shared/components/connectors/consoleShared'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { Button } from '@shared/components/ui/button'
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'
import { Kbd } from '@shared/components/ui/Kbd'
import { matchesKeymap, useKeymapPresence } from '@shared/hooks/useKeymapShortcut'
import { cn } from '@shared/lib/cn'
import { redactSecrets } from '@shared/lib/redactSecrets'

import {
  describeAuthError,
  formatRemaining,
  looksLikeCallback,
  type AuthFailure
} from './reauthUi'

/** 授权码过期 —— 换个码也得重新走一遍登录，等同于要重新获取链接。 */
const CODE_EXPIRED = 'AADSTS70008'

interface ReauthSession {
  id: string
  url: string
  expiresAtMs: number
}

export interface DavMailAuthFlowProps {
  startAuth: () => Promise<DavMailReauthStart>
  completeAuth: (sessionId: string, callback: string) => Promise<DavMailReauthResult>
  onSuccess?: (result: DavMailReauthResult) => void
  variant?: 'dialog' | 'inline'
  mode?: 'initial' | 'reauth'
  onClose?: () => void
  inputId?: string
}

export function DavMailAuthFlow({
  startAuth,
  completeAuth,
  onSuccess,
  variant = 'inline',
  mode = 'reauth',
  onClose,
  inputId = 'davmail-reauth-callback'
}: DavMailAuthFlowProps): React.ReactElement {
  const { t } = useTranslation()

  const [session, setSession] = React.useState<ReauthSession | null>(null)
  const [starting, setStarting] = React.useState(false)
  const [startError, setStartError] = React.useState<AuthFailure | null>(null)
  const [callback, setCallback] = React.useState('')
  const [submitting, setSubmitting] = React.useState(false)
  const [result, setResult] = React.useState<DavMailReauthResult | null>(null)
  const [requestError, setRequestError] = React.useState<AuthFailure | null>(null)
  const [copied, setCopied] = React.useState(false)
  const [now, setNow] = React.useState(0)

  const submitRef = React.useRef<HTMLButtonElement>(null)
  const pastedRef = React.useRef(false)

  const done = result?.ok === true
  useKeymapPresence(['fieldSubmit'], session !== null && !done)

  React.useEffect(() => {
    if (!session || done) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [session, done])

  const remainingMs = session ? session.expiresAtMs - now : 0
  const expired = session !== null && remainingMs <= 0
  const sessionGone = expired || result?.stage === 'session'
  const needsNewLink = sessionGone || result?.code === CODE_EXPIRED
  const canSubmit =
    session !== null && !sessionGone && !submitting && !done && looksLikeCallback(callback)
  const callbackInvalid = callback.trim() !== '' && !looksLikeCallback(callback)
  const invalidHintId = `${inputId}-hint`

  // 粘贴完就能提交时把焦点送到「完成认证」，再按一次回车就行。要等按钮解除禁用才聚焦得上。
  React.useEffect(() => {
    if (pastedRef.current && canSubmit) submitRef.current?.focus()
    pastedRef.current = false
  }, [callback, canSubmit])

  const start = async (): Promise<void> => {
    setStarting(true)
    setStartError(null)
    setResult(null)
    setRequestError(null)
    setCallback('')
    try {
      const s = await startAuth()
      setSession({ id: s.session_id, url: s.authorize_url, expiresAtMs: s.expires_at * 1000 })
      setNow(Date.now())
      openExternal(s.authorize_url)
    } catch (e) {
      setStartError(describeAuthError(e, t))
    } finally {
      setStarting(false)
    }
  }

  const submit = async (): Promise<void> => {
    if (!session) return
    setSubmitting(true)
    setRequestError(null)
    try {
      const r = await completeAuth(session.id, callback)
      setResult(r)
      if (r.ok) {
        onSuccess?.(r)
      }
    } catch (e) {
      setRequestError(describeAuthError(e, t))
    } finally {
      setSubmitting(false)
    }
  }

  const copyLink = (): void => {
    if (!session) return
    void navigator.clipboard.writeText(session.url).then(
      () => {
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      },
      () => {
        /* 剪贴板被拒 —— 不致命，用户还能点「再次打开登录页」 */
      }
    )
  }

  const title =
    mode === 'initial' ? t('davmailReauth.initial.title') : t('davmailReauth.dialog.title')
  const description =
    mode === 'initial'
      ? t('davmailReauth.initial.description')
      : t('davmailReauth.dialog.description')
  const successMessage =
    mode === 'initial' ? t('davmailReauth.initial.success') : t('davmailReauth.dialog.success')

  const bodyContent = done ? (
    <div
      role="status"
      className="flex items-start gap-2 rounded-[var(--r-card)] border border-ok/30 bg-ok/10 p-3 text-aux text-ok"
    >
      <CheckCircle2 size={14} strokeWidth={2} className="mt-0.5 shrink-0" />
      <span>{successMessage}</span>
    </div>
  ) : (
    <div className="space-y-3">
      {session === null ? (
        <Button type="button" size="sm" disabled={starting} onClick={() => void start()}>
          {starting ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <ExternalLink size={13} strokeWidth={2} />
          )}
          {t('davmailReauth.dialog.openLogin')}
        </Button>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => openExternal(session.url)}
          >
            <ExternalLink size={13} strokeWidth={2} />
            {t('davmailReauth.dialog.reopenLogin')}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={copyLink}>
            <Copy size={13} strokeWidth={2} />
            {copied ? t('davmailReauth.dialog.copied') : t('davmailReauth.dialog.copyLink')}
          </Button>
          <span
            className={cn(
              'ml-auto text-aux tabular-nums',
              expired ? 'text-warn' : 'text-ink-fg-3'
            )}
          >
            {expired
              ? t('davmailReauth.dialog.expired')
              : t('davmailReauth.dialog.remaining', { time: formatRemaining(remainingMs) })}
          </span>
        </div>
      )}

      {startError ? (
        <ErrorBanner
          text={t('davmailReauth.dialog.startFailed', { error: startError.text })}
          details={startError.details}
        />
      ) : null}

      <div className="rounded-[var(--r-card)] border border-ink-border-soft bg-ink-2 p-3">
        <div className="flex items-start gap-2 text-aux leading-relaxed text-ink-fg-2">
          <Info size={14} strokeWidth={2} className="mt-1 shrink-0" />
          <ul className="space-y-1">
            <li>{t('davmailReauth.dialog.hintBlank')}</li>
            <li>{t('davmailReauth.dialog.hintNoCode')}</li>
            <li>{t('davmailReauth.dialog.hintTimeout')}</li>
          </ul>
        </div>
      </div>

      <div>
        <label htmlFor={inputId} className="mb-1 block text-aux font-medium text-ink-fg-2">
          {t('davmailReauth.dialog.callbackLabel')}
        </label>
        <textarea
          id={inputId}
          value={callback}
          rows={3}
          spellCheck={false}
          aria-invalid={callbackInvalid || undefined}
          aria-describedby={callbackInvalid ? invalidHintId : undefined}
          onPaste={() => {
            pastedRef.current = true
          }}
          onChange={(e) => setCallback(e.target.value)}
          onKeyDown={(e) => {
            if (!matchesKeymap(e, 'fieldSubmit')) return
            e.preventDefault()
            if (canSubmit) void submit()
          }}
          placeholder={t('davmailReauth.dialog.callbackPlaceholder')}
          className="scrollbar-thin w-full resize-y break-all rounded-[var(--r-ctl)] border border-ink-border-soft bg-ink-2 px-2.5 py-2 font-mono text-meta leading-relaxed text-ink-fg outline-none placeholder:font-sans placeholder:text-ink-fg-3 focus:border-coral/50"
        />
        {callbackInvalid ? (
          <p id={invalidHintId} className="mt-1 text-aux text-warn">
            {t('davmailReauth.dialog.callbackInvalidHint')}
          </p>
        ) : null}
      </div>

      {result && !result.ok ? (
        <ErrorBanner
          text={result.message}
          details={result.detail && redactSecrets(`${result.code}\n${result.detail}`)}
        />
      ) : null}
      {requestError ? (
        <ErrorBanner
          text={t('davmailReauth.dialog.requestFailed', { error: requestError.text })}
          details={requestError.details}
        />
      ) : null}
    </div>
  )

  const actionButtons = done ? (
    variant === 'dialog' && onClose ? (
      <Button type="button" size="sm" onClick={onClose}>
        {t('davmailReauth.dialog.close')}
      </Button>
    ) : null
  ) : (
    <>
      {variant === 'dialog' && onClose ? (
        <Button type="button" variant="secondary" size="sm" onClick={onClose}>
          {t('davmailReauth.dialog.cancel')}
        </Button>
      ) : null}
      {session !== null ? (
        <Button
          type="button"
          variant={needsNewLink ? 'default' : 'ghost'}
          size="sm"
          disabled={starting}
          data-emphasis={needsNewLink ? 'primary' : undefined}
          onClick={() => void start()}
        >
          {starting ? <Loader2 className="size-3.5 animate-spin" /> : null}
          {t('davmailReauth.dialog.refreshLink')}
        </Button>
      ) : null}
      {session !== null ? <Kbd shortcut="fieldSubmit" className="text-meta" /> : null}
      <Button
        ref={submitRef}
        type="button"
        variant={needsNewLink ? 'secondary' : 'default'}
        size="sm"
        disabled={!canSubmit}
        onClick={() => void submit()}
      >
        {submitting ? <Loader2 className="size-3.5 animate-spin" /> : null}
        {t('davmailReauth.dialog.submit')}
      </Button>
    </>
  )

  if (variant === 'dialog') {
    return (
      <DialogContent
        // 授权进行到一半（已开登录页或贴了回调链接）时点外面不关，免得要从头再来。
        dismiss={{ dirty: !done && (starting || submitting || session !== null || callback !== '') }}
        className="max-w-xl"
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {bodyContent}
        <DialogFooter>{actionButtons}</DialogFooter>
      </DialogContent>
    )
  }

  return (
    <div className="rounded-[var(--r-card)] border border-ink-border-soft bg-ink-2/60 p-3.5 space-y-3">
      <div>
        <div className="text-aux font-medium text-ink-fg">{title}</div>
        <p className="text-aux text-ink-fg-2 mt-0.5 leading-relaxed">{description}</p>
      </div>
      {bodyContent}
      {actionButtons ? (
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">{actionButtons}</div>
      ) : null}
    </div>
  )
}

function ErrorBanner({ text, details }: { text: string; details?: string }): React.ReactElement {
  return (
    <div
      role="alert"
      className="flex items-start gap-1.5 rounded-[var(--r-card)] border border-fail/30 bg-fail/10 p-3 text-aux text-fail"
    >
      <AlertTriangle size={14} strokeWidth={2} className="mt-0.5 shrink-0" />
      <span className="min-w-0 flex-1 break-words">{text}</span>
      {details ? <CopyDetailsButton details={details} /> : null}
    </div>
  )
}
