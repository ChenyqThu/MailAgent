import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import {
  getTeamsApi,
  getTeamsPreloadApi,
  unwrapTeamsIpcAction
} from '@shared/api/teams'
import { authExpiryLabel, formatAuthTime } from '@shared/components/davmail/reauthUi'
import { ExternalLinkIcon } from '@shared/components/icons'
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
import { StatusText } from '@shared/components/ui/StatusText'
import { Surface } from '@shared/components/ui/Surface'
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
        <DialogTitle>{t('teams.reauth.dialogTitle')}</DialogTitle>
        <DialogDescription>{t('teams.reauth.dialogDesc')}</DialogDescription>
      </DialogHeader>

      <Surface className="space-y-2 text-aux">
        <div className="flex items-start justify-between gap-4">
          <span className="shrink-0 text-ink-fg-2">{t('teams.reauth.accountLabel')}</span>
          <span className="min-w-0 break-words text-right text-ink-fg">
            {account?.displayName
              ? `${account.displayName}${account.email ? ` (${account.email})` : ''}`
              : account?.email || t('teams.reauth.noAccount')}
          </span>
        </div>

        <div className="flex items-start justify-between gap-4">
          <span className="shrink-0 text-ink-fg-2">{t('teams.reauth.statusLabel')}</span>
          <span className="min-w-0 break-words text-right text-ink-fg">
            {authState === 'REAUTH_REQUIRED' || authState === 'AUTH_REQUIRED'
              ? t('teams.reauth.expiredNow')
              : authExpiryLabel(t, authDaysLeft)}
          </span>
        </div>

        {expiresText && (
          <div className="flex items-start justify-between gap-4">
            <span className="shrink-0 text-ink-fg-2">{t('teams.reauth.expiresAtLabel')}</span>
            <span className="tabular-nums text-ink-fg">{expiresText}</span>
          </div>
        )}

        {lastRefreshText && (
          <div className="flex items-start justify-between gap-4">
            <span className="shrink-0 text-ink-fg-2">{t('teams.reauth.lastRefreshLabel')}</span>
            <span className="tabular-nums text-ink-fg">{lastRefreshText}</span>
          </div>
        )}
      </Surface>

      {!preload && (
        <StatusText tone="warn">{t('settings.accounts.teams.desktopOnly')}</StatusText>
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
        >
          <ExternalLinkIcon />
          {t('teams.reauth.submitBtn')}
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}
