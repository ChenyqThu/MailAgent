// MCP key reveal, one-click client installer, and rotate/revoke confirmation modals.

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import type {
  McpApiKey,
  McpClientMode,
  McpClientTarget,
  McpKeyWithPlaintext,
  McpWriteClientConfigResult
} from '@shared/api/types'
import { Check, Copy } from '@shared/components/icons'
import { SettingSelect } from '@shared/components/settings/parts/SettingSelect'
import { Button } from '@shared/components/ui/button'
import { ConfirmDialog } from '@shared/components/ui/ConfirmDialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'
import { Input } from '@shared/components/ui/input'
import { Surface } from '@shared/components/ui/Surface'
import { useClipboardCopy } from '@shared/hooks/useClipboardCopy'
import { useMailApi } from '@shared/hooks/useMailApi'
import { caps } from '@shared/lib/caps'
import { cn } from '@shared/lib/cn'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess } from '@shared/state/toast'

import {
  buildHttpClientConfigText,
  buildNotionConfigText,
  buildSseClientConfigText,
  type KeyAction
} from './mcpServiceUtils'

const CLIENT_TARGETS: readonly { value: McpClientTarget; label: string }[] = [
  { value: 'claude_desktop', label: 'Claude Desktop' },
  { value: 'claude_code', label: 'Claude Code' },
  { value: 'cursor', label: 'Cursor' },
  { value: 'antigravity', label: 'Antigravity' }
]

export function KeyRevealedDialog({
  revealed,
  localUrl,
  sseUrl,
  publicUrl,
  publicUrlUnverified,
  onNeedPublicUrl,
  onOpenClientInstaller,
  onClose
}: {
  revealed: McpKeyWithPlaintext | null
  localUrl: string
  sseUrl: string
  publicUrl: string
  /** 已填公网地址、但最近一次检测结果不是 reachable。 */
  publicUrlUnverified: boolean
  /** 没填公网地址时点「复制 Notion 配置」：展开页面上的公网地址引导。 */
  onNeedPublicUrl: () => void
  onOpenClientInstaller: (plaintext: string) => void
  onClose: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const { copied, failed, copy } = useClipboardCopy()
  const plaintextRef = React.useRef<HTMLDivElement>(null)
  const isWeb = !caps.envWrite
  // 记「哪一把明文」触发过提示，换一把（新建 / 轮换）自然复位，不需要 effect。
  const [needPublicFor, setNeedPublicFor] = React.useState<string | null>(null)

  const plaintext = revealed?.plaintext ?? ''
  // 已经复制过的那一把明文；没复制之前，误按 Esc、误点外面都不能关掉窗口。
  const [savedKey, setSavedKey] = React.useState<string | null>(null)
  const [remindFor, setRemindFor] = React.useState<string | null>(null)
  const copyKeyRef = React.useRef<HTMLButtonElement>(null)
  const copyWithKey = (value: string, which: string): void =>
    copy(value, which, {
      onCopied: () => setSavedKey(plaintext),
      // 选中明文，用户直接 ⌘C 就能拿走；这把密钥关掉之后再也看不到。
      onFailed: () => {
        const el = plaintextRef.current
        if (el) window.getSelection()?.selectAllChildren(el)
      }
    })

  function handleDismiss(): void {
    if (savedKey === plaintext) {
      onClose()
      return
    }
    setRemindFor(plaintext)
    copyKeyRef.current?.focus()
  }

  function handleCopyNotion(): void {
    // Notion 只能连公网 HTTPS：没有公网地址时不拿本机地址兜底（复制了也用不了）。
    if (!publicUrl) {
      setNeedPublicFor(plaintext)
      onNeedPublicUrl()
      return
    }
    copyWithKey(buildNotionConfigText(publicUrl, plaintext), 'notion')
  }

  return (
    <Dialog
      open={revealed != null}
      onOpenChange={(next) => {
        if (!next) handleDismiss()
      }}
    >
      <DialogContent
        dismiss={{ dirty: savedKey !== plaintext, onBlocked: handleDismiss }}
        className="max-w-lg"
      >
        <DialogHeader>
          <DialogTitle>{t('settings.mcp.revealed.title')}</DialogTitle>
          <DialogDescription>
            {t('settings.mcp.revealed.desc', { label: revealed?.key.label ?? '' })}
          </DialogDescription>
        </DialogHeader>

        {revealed ? (
          <div className="flex flex-col gap-3">
            <Surface
              ref={plaintextRef}
              className="select-all break-all px-3 py-2 font-mono text-aux text-ink-fg"
            >
              {plaintext}
            </Surface>
            <div className="text-aux text-warn">{t('settings.mcp.revealed.warning')}</div>
            {failed !== null ? (
              <div role="alert" className="text-aux text-fail">
                {t('settings.mcp.revealed.copyFailed')}
              </div>
            ) : null}
            {remindFor === plaintext && savedKey !== plaintext ? (
              <div role="alert" className="text-aux text-fail">
                {t('settings.mcp.revealed.copyFirst')}
              </div>
            ) : null}
            {!publicUrl && needPublicFor === plaintext ? (
              <div role="alert" className="text-aux text-fail">
                {t('settings.mcp.revealed.notionNeedsPublicUrl')}
              </div>
            ) : null}
            {publicUrl && publicUrlUnverified ? (
              <div className="text-aux text-warn">
                {t('settings.mcp.revealed.publicUrlUnverified')}
              </div>
            ) : null}
          </div>
        ) : null}

        <DialogFooter className="flex-wrap">
          <Button
            ref={copyKeyRef}
            variant="secondary"
            size="sm"
            onClick={() => copyWithKey(plaintext, 'key')}
          >
            {copied === 'key' ? <Check /> : <Copy />}
            {t('settings.mcp.revealed.copyKey')}
          </Button>
          <Button variant="secondary" size="sm" onClick={handleCopyNotion}>
            {copied === 'notion' ? <Check /> : <Copy />}
            {t('settings.mcp.revealed.copyNotion')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => copyWithKey(buildHttpClientConfigText(localUrl, plaintext), 'http')}
          >
            {copied === 'http' ? <Check /> : <Copy />}
            {t('settings.mcp.revealed.copyHttp')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => copyWithKey(buildSseClientConfigText(sseUrl, plaintext), 'sse')}
          >
            {copied === 'sse' ? <Check /> : <Copy />}
            {t('settings.mcp.revealed.copySse')}
          </Button>
          {!isWeb && api.mcpService.writeClientConfig != null ? (
            <Button variant="secondary" size="sm" onClick={() => onOpenClientInstaller(plaintext)}>
              {t('settings.mcp.clientConfig.openButton')}
            </Button>
          ) : null}
          <Button size="sm" onClick={onClose}>
            {t('settings.mcp.revealed.done')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function ClientConfigDialog({
  open,
  initialApiKey,
  onClose
}: {
  open: boolean
  initialApiKey?: string
  onClose: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const [target, setTarget] = React.useState<McpClientTarget>('claude_code')
  const [mode, setMode] = React.useState<McpClientMode>('streamable_http')
  const [apiKey, setApiKey] = React.useState(initialApiKey ?? '')
  const [preview, setPreview] = React.useState<McpWriteClientConfigResult | null>(null)
  const [busy, setBusy] = React.useState(false)

  const [prevModalSync, setPrevModalSync] = React.useState(() => ({ open, initialApiKey }))
  if (prevModalSync.open !== open || prevModalSync.initialApiKey !== initialApiKey) {
    setPrevModalSync({ open, initialApiKey })
    if (open) {
      setApiKey(initialApiKey ?? '')
      setPreview(null)
    }
  }

  async function runConfigAction(dryRun: boolean): Promise<void> {
    if (!api.mcpService.writeClientConfig) return
    setBusy(true)
    try {
      const res = await api.mcpService.writeClientConfig({
        target,
        mode,
        ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
        dry_run: dryRun
      })
      setPreview(res)
      if (!dryRun && res.wrote) {
        toastSuccess(t('settings.mcp.clientConfig.wroteSuccess', { path: res.path }))
      }
    } catch (err) {
      toastFailure({ title: t('settings.mcp.clientConfig.failed'), error: err, t })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent
        dismiss={{ dirty: busy || apiKey !== (initialApiKey ?? '') }}
        className="max-w-lg max-h-[85vh] overflow-y-auto scrollbar-thin"
      >
        <DialogHeader>
          <DialogTitle>{t('settings.mcp.clientConfig.dialogTitle')}</DialogTitle>
          <DialogDescription>{t('settings.mcp.clientConfig.dialogDesc')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div>
            <label htmlFor="mcp-client-target" className="mb-1 block text-aux text-ink-fg">
              {t('settings.mcp.clientConfig.targetLabel')}
            </label>
            <SettingSelect
              id="mcp-client-target"
              ariaLabel={t('settings.mcp.clientConfig.targetLabel')}
              value={target}
              options={CLIENT_TARGETS}
              onChange={(next) => {
                setTarget(next)
                setPreview(null)
              }}
              className="w-full max-w-none"
            />
          </div>

          <div>
            <div id="mcp-client-mode" className="mb-1 text-aux text-ink-fg">
              {t('settings.mcp.clientConfig.modeLabel')}
            </div>
            <div role="group" aria-labelledby="mcp-client-mode" className="seg w-fit">
              {(['streamable_http', 'sse', 'stdio'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={mode === m}
                  onClick={() => {
                    setMode(m)
                    setPreview(null)
                  }}
                  className={cn(
                    'h-7 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
                    mode === m && 'on'
                  )}
                >
                  {m === 'streamable_http'
                    ? t('settings.mcp.clientConfig.modeHttp')
                    : m === 'sse'
                      ? t('settings.mcp.clientConfig.modeSse')
                      : t('settings.mcp.clientConfig.modeStdio')}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label htmlFor="mcp-client-key" className="mb-1 block text-aux text-ink-fg">
              {t('settings.mcp.clientConfig.apiKeyLabel')}
            </label>
            <Input
              id="mcp-client-key"
              type="password"
              value={apiKey}
              onChange={(e) => {
                setApiKey(e.target.value)
                setPreview(null)
              }}
              placeholder="mak_..."
            />
            <p className="mt-1 text-aux text-ink-fg-2">
              {t('settings.mcp.clientConfig.apiKeyHint')}
            </p>
          </div>

          {preview ? (
            <Surface className="space-y-1.5">
              <div className="break-all font-mono text-aux text-ink-fg-2">{preview.path}</div>
              {preview.backup_path ? (
                <div className="text-aux text-ink-fg-2">
                  {t('settings.mcp.clientConfig.backupCreated', { path: preview.backup_path })}
                </div>
              ) : null}
              <pre className="max-h-44 overflow-auto rounded-[var(--r-ctl)] bg-ink-fg/[0.04] p-2 font-mono text-aux text-ink-fg">
                {preview.preview}
              </pre>
            </Surface>
          ) : null}
        </div>

        <DialogFooter className="flex-wrap">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>
            {t('settings.mcp.cancel')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={() => void runConfigAction(true)}
          >
            {t('settings.mcp.clientConfig.previewButton')}
          </Button>
          <Button size="sm" pending={busy} onClick={() => void runConfigAction(false)}>
            {t('settings.mcp.clientConfig.writeButton')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// 轮换和吊销都会让已配置的客户端立即失效，所以两者都先确认。
export function ConfirmKeyActionDialog({
  target,
  busy,
  onCancel,
  onConfirm
}: {
  target: { key: McpApiKey; action: KeyAction } | null
  busy: boolean
  onCancel: () => void
  onConfirm: (target: { key: McpApiKey; action: KeyAction }) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const action = target?.action ?? 'revoke'
  return (
    <ConfirmDialog
      open={target != null}
      onOpenChange={(next) => {
        if (!next) onCancel()
      }}
      title={t(`settings.mcp.${action}.title`, { label: target?.key.label ?? '' })}
      description={t(`settings.mcp.${action}.desc`)}
      confirmLabel={t(`settings.mcp.${action}.confirm`, { label: target?.key.label ?? '' })}
      destructive={action === 'revoke'}
      busy={busy}
      onConfirm={() => {
        if (target) onConfirm(target)
      }}
    />
  )
}
