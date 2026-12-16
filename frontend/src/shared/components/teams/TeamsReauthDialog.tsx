import { useMutation, useQueryClient } from '@tanstack/react-query'
import { KeyRound, LogIn } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import {
  getTeamsApi,
  getTeamsPreloadApi,
  unwrapTeamsIpcAction
} from '@shared/api/teams'
import { authExpiryLabel, formatAuthTime } from '@shared/components/davmail/reauthUi'
import { useTeamsIpcStatus, useTeamsStatus } from '@shared/components/teams/hooks'
import { Button } from '@shared/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { useTeamsReauthStore } from '@shared/state/teams-reauth'
import { toastSuccess } from '@shared/state/toast'

export function TeamsReauthDialog(): React.ReactElement {
  const open = useTeamsReauthStore((s) => s.open)
  const openSeq = useTeamsReauthStore((s) => s.openSeq)
  const closeDialog = useTeamsReauthStore((s) => s.closeDialog)

  return (
    <Dialog open={open} onOpenChange={(next) => !next && closeDialog()}>
      {open ? <TeamsReauthBody key={openSeq} onClose={closeDialog} /> : null}
    </Dialog>
  )
}

function TeamsReauthBody({ onClose }: { onClose: () => void }): React.ReactElement {
  const { t, i18n } = useTranslation()
  const qc = useQueryClient()
  const preload = getTeamsPreloadApi()
  const api = getTeamsApi()

  const ipcQ = useTeamsIpcStatus()
  const statusQ = useTeamsStatus({ enabled: true })

  const ipc = ipcQ.data
  const status = statusQ.data
  const account = ipc?.account ?? status?.account ?? null
  const authState = ipc?.authState ?? status?.authState ?? 'AUTH_REQUIRED'
  const authDaysLeft = ipc?.authDaysLeft ?? status?.authDaysLeft ?? null
  const authExpiresAtMs = ipc?.authExpiresAtMs ?? status?.authExpiresAtMs ?? null
  const lastRefreshAtMs = ipc?.lastRefreshAtMs ?? status?.account?.lastRefreshAtMs ?? null

  const reauthM = useMutation({
    mutationFn: async () => {
      if (!preload) throw new Error(t('settings.accounts.teams.desktopOnly'))
      const res = unwrapTeamsIpcAction(await preload.login())
      await api.syncNow().catch(() => undefined)
      return res
    },
    onSuccess: () => {
      toastSuccess(t('teams.reauth.successToast'))
      void qc.invalidateQueries({ queryKey: qk.teams.all() })
      onClose()
    },
    onError: (error) => {
      toastFailure({ title: t('teams.reauth.failedTitle'), error, t })
    }
  })

  const expiresText =
    authExpiresAtMs !== null
      ? formatAuthTime(new Date(authExpiresAtMs).toISOString(), i18n.language)
      : null
  const lastRefreshText =
    lastRefreshAtMs !== null
      ? formatAuthTime(new Date(lastRefreshAtMs).toISOString(), i18n.language)
      : null

  return (
    <DialogContent dismiss="free" data-testid="teams-reauth-dialog">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <KeyRound size={17} className="text-coral" />
          {t('teams.reauth.dialogTitle')}
        </DialogTitle>
        <DialogDescription>{t('teams.reauth.dialogDesc')}</DialogDescription>
      </DialogHeader>

      <div className="space-y-2 rounded-md border border-ink-border-soft bg-ink-2/60 p-3 text-aux">
        <div className="flex items-center justify-between gap-2">
          <span className="text-ink-fg-2">{t('teams.reauth.accountLabel')}</span>
          <span className="font-medium text-ink-fg">
            {account?.displayName
              ? `${account.displayName}${account.email ? ` (${account.email})` : ''}`
              : account?.email || t('teams.reauth.noAccount')}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-ink-fg-2">{t('teams.reauth.statusLabel')}</span>
          <span className="font-medium text-ink-fg">
            {authState === 'REAUTH_REQUIRED' || authState === 'AUTH_REQUIRED'
              ? t('teams.reauth.expiredNow')
              : authExpiryLabel(t, authDaysLeft)}
          </span>
        </div>

        {expiresText && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-ink-fg-2">{t('teams.reauth.expiresAtLabel')}</span>
            <span className="font-mono text-ink-fg-1">{expiresText}</span>
          </div>
        )}

        {lastRefreshText && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-ink-fg-2">{t('teams.reauth.lastRefreshLabel')}</span>
            <span className="font-mono text-ink-fg-1">{lastRefreshText}</span>
          </div>
        )}
      </div>

      {!preload && (
        <p className="text-aux text-warn">{t('settings.accounts.teams.desktopOnly')}</p>
      )}

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose} disabled={reauthM.isPending}>
          {t('common.cancel', { defaultValue: 'Cancel' })}
        </Button>
        <Button
          type="button"
          variant="default"
          data-testid="teams-reauth-submit-btn"
          disabled={!preload}
          pending={reauthM.isPending}
          onClick={() => reauthM.mutate()}
          className="gap-1.5"
        >
          <LogIn size={14} />
          <span>{t('teams.reauth.submitBtn')}</span>
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}
