// 设置 →「手机」：连着哪些 iPhone，添加、改名、断开，以及不休眠和中继两项设置。

import * as React from 'react'
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult
} from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import {
  closeInvite,
  disconnectPhone,
  getPhones,
  renamePhone,
  updatePhoneSettings,
  type PhoneDto,
  type PhonesData
} from '@shared/api/phones'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { QueryBoundary } from '@shared/components/feedback/QueryBoundary'
import { SmartphoneIcon } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { ConfirmDialog } from '@shared/components/ui/ConfirmDialog'
import { Input } from '@shared/components/ui/input'
import { StatusText } from '@shared/components/ui/StatusText'
import { Switch } from '@shared/components/ui/switch'
import { formatListTime } from '@shared/format'
import { useQueryView } from '@shared/hooks/useQueryView'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { openSettingsPage } from '@shared/navigation/registry'
import { toastSuccess } from '@shared/state/toast'

import { AdvancedDisclosure } from '../parts/AdvancedDisclosure'
import { Row } from '../parts/Row'
import { SavedIndicator } from '../parts/SavedIndicator'
import { useSaveStatus } from '../parts/saveStatus'
import { Section } from '../parts/Section'
import { AddPhoneDialog } from './AddPhoneDialog'
import { InstallLink } from './InstallLink'
import { PHONE_NAME_MAX } from './phoneName'
import { RelaySettings } from './RelaySettings'

/** 正在添加手机，或者中继断开着。 */
const BUSY_POLL_MS = 1_000
const POLL_MS = 10_000
/** 刚启动或刚换中继时要等一两秒才连上，过了这段时间还没连上才提醒。 */
const RELAY_GRACE_MS = 3_000

export function PhonePage(): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [adding, setAdding] = React.useState(false)
  // 每次打开都是新的弹窗，不带上一次的二维码和步骤。
  const [round, setRound] = React.useState(0)
  const addRef = React.useRef<HTMLButtonElement>(null)
  const query = useQuery({
    queryKey: qk.phones(),
    queryFn: getPhones,
    staleTime: 0,
    refetchInterval: (q) =>
      adding || q.state.data?.relay_connected === false ? BUSY_POLL_MS : POLL_MS,
    // 扫码时人看着手机，这个窗口可能被别的窗口挡住。
    refetchIntervalInBackground: adding,
    refetchOnWindowFocus: true
  })
  const rename = useRenamePhone()

  // 二维码离开屏幕就作废，包括没关弹窗就离开这一页。
  React.useEffect(() => {
    if (!adding) return undefined
    return () => void closeInvite().catch(() => undefined)
  }, [adding])

  // 断开后那一行没了，焦点交给「添加手机」。
  const count = query.data?.phones.length ?? 0
  const lastCount = React.useRef(count)
  React.useEffect(() => {
    if (count < lastCount.current) addRef.current?.focus()
    lastCount.current = count
  }, [count])

  function add(): void {
    setRound((n) => n + 1)
    setAdding(true)
  }

  return (
    <QueryBoundary
      view={useQueryView(query)}
      errorTitle={t('settings.phone.loadFailed')}
      empty={null}
      pending={<PhoneRowSkeleton />}
    >
      {(data) =>
        data.supported ? (
          <>
            {data.phones.length === 0 ? (
              <EmptyState
                icon={<SmartphoneIcon size={28} />}
                title={t('settings.phone.empty.title')}
                hint={t('settings.phone.empty.hint')}
                action={
                  <div className="flex items-center gap-4">
                    <Button ref={addRef} onClick={add}>
                      {t('settings.phone.add.title')}
                    </Button>
                    <InstallLink />
                  </div>
                }
              />
            ) : (
              <>
                <LinkProblem
                  data={data}
                  retrying={query.isFetching}
                  onRetry={() => void query.refetch()}
                />
                <PhoneList
                  phones={data.phones}
                  addRef={addRef}
                  onAdd={add}
                  onRename={(id, name) => rename.mutate({ id, name })}
                />
                {data.settings.keep_awake == null ? null : (
                  <KeepAwake on={data.settings.keep_awake} />
                )}
              </>
            )}
            <AdvancedDisclosure label={t('settings.phone.advanced')}>
              <RelaySettings relay={data.settings.relay} />
            </AdvancedDisclosure>
            <AddPhoneDialog
              key={round}
              open={adding}
              data={data}
              onClose={() => setAdding(false)}
              onClosed={() => addRef.current?.focus()}
              onRename={(id, name) => rename.mutate({ id, name })}
            />
          </>
        ) : (
          <EmptyState
            icon={<SmartphoneIcon size={28} />}
            title={t('settings.phone.unsupported.title')}
            hint={t('settings.phone.unsupported.hint')}
            action={
              <Button
                variant="secondary"
                onClick={() => openSettingsPage(navigate, 'realtime/remote')}
              >
                {t('settings.phone.unsupported.action')}
              </Button>
            }
          />
        )
      }
    </QueryBoundary>
  )
}

function useRenamePhone(): UseMutationResult<PhonesData, Error, { id: string; name: string }> {
  const { t } = useTranslation()
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, name }) => renamePhone(id, name),
    onMutate: async ({ id, name }) => {
      await client.cancelQueries({ queryKey: qk.phones() })
      client.setQueryData<PhonesData>(
        qk.phones(),
        (cur) =>
          cur && { ...cur, phones: cur.phones.map((p) => (p.id === id ? { ...p, name } : p)) }
      )
    },
    onError: (error) => toastFailure({ title: t('settings.phone.renameFailed'), error, t }),
    onSettled: () => client.invalidateQueries({ queryKey: qk.phones() })
  })
}

function PhoneRowSkeleton(): React.ReactElement {
  return (
    <div
      aria-busy="true"
      className="flex animate-pulse items-center gap-3 py-3 motion-reduce:animate-none"
    >
      <div className="h-7 w-5 rounded-[var(--r-small)] bg-ink-3" />
      <div className="space-y-2">
        <div className="h-3 w-32 rounded-[var(--r-small)] bg-ink-3" />
        <div className="h-3 w-52 rounded-[var(--r-small)] bg-ink-3" />
      </div>
    </div>
  )
}

/** 有手机、但手机可能连不上这台电脑时的说明。 */
function LinkProblem({
  data,
  retrying,
  onRetry
}: {
  data: PhonesData
  retrying: boolean
  onRetry: () => void
}): React.ReactElement | null {
  const { t } = useTranslation()
  const relayDown = useLasting(data.relay_connected === false, RELAY_GRACE_MS)
  const key =
    data.error_code === 'E_PHONE_IDENTITY'
      ? 'identity'
      : data.error_code
        ? 'notStarted'
        : relayDown
          ? 'relay'
          : null
  if (key === null) return null
  return (
    <Section>
      <div role="status">
        <Row
          label={
            <StatusText tone="warn" className="text-body">
              {t(`settings.phone.problem.${key}.title`)}
            </StatusText>
          }
          helper={t(`settings.phone.problem.${key}.hint`)}
        >
          {key === 'relay' ? (
            <Button size="sm" variant="secondary" pending={retrying} onClick={onRetry}>
              {t('common.reload')}
            </Button>
          ) : null}
        </Row>
      </div>
    </Section>
  )
}

/** `active` 连续为真超过 `ms` 之后才为真。 */
function useLasting(active: boolean, ms: number): boolean {
  const [lasted, setLasted] = React.useState(false)
  React.useEffect(() => {
    if (!active) return undefined
    const timer = setTimeout(() => setLasted(true), ms)
    return () => {
      clearTimeout(timer)
      setLasted(false)
    }
  }, [active, ms])
  return lasted
}

function PhoneList({
  phones,
  addRef,
  onAdd,
  onRename
}: {
  phones: readonly PhoneDto[]
  addRef: React.Ref<HTMLButtonElement>
  onAdd: () => void
  onRename: (id: string, name: string) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const client = useQueryClient()
  // 关闭时留着手机，弹窗淡出的过程中标题里的名字才不会消失。
  const [leaving, setLeaving] = React.useState<{ phone: PhoneDto; open: boolean } | null>(null)
  const close = (): void => setLeaving((cur) => cur && { ...cur, open: false })
  const disconnect = useMutation({
    mutationFn: (phone: PhoneDto) => disconnectPhone(phone.id),
    onSuccess: async (data, phone) => {
      await client.cancelQueries({ queryKey: qk.phones() })
      client.setQueryData(qk.phones(), data)
      close()
      toastSuccess(t('settings.phone.disconnect.done', { name: phone.name }))
    },
    onError: (error) => toastFailure({ title: t('settings.phone.disconnect.failed'), error, t })
  })

  return (
    <Section
      title={t('settings.phone.list')}
      meta={
        <Button ref={addRef} size="sm" variant="secondary" onClick={onAdd}>
          {t('settings.phone.add.title')}
        </Button>
      }
    >
      {phones.map((phone) => (
        <PhoneRow
          key={phone.id}
          phone={phone}
          onRename={(name) => onRename(phone.id, name)}
          onDisconnect={() => setLeaving({ phone, open: true })}
        />
      ))}
      {leaving ? (
        <ConfirmDialog
          open={leaving.open}
          onOpenChange={close}
          title={t('settings.phone.disconnect.title', { name: leaving.phone.name })}
          description={t('settings.phone.disconnect.body')}
          confirmLabel={t('settings.phone.disconnect.confirm')}
          busy={disconnect.isPending}
          onConfirm={() => disconnect.mutate(leaving.phone)}
        />
      ) : null}
    </Section>
  )
}

function PhoneRow({
  phone,
  onRename,
  onDisconnect
}: {
  phone: PhoneDto
  onRename: (name: string) => void
  onDisconnect: () => void
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const [editing, setEditing] = React.useState(false)
  const inputRef = React.useRef<HTMLInputElement>(null)
  const renameRef = React.useRef<HTMLButtonElement>(null)

  React.useEffect(() => {
    if (!editing) return
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [editing])

  function save(name: string): void {
    setEditing(false)
    if (name !== '' && name !== phone.name) onRename(name)
  }

  const status = phone.connection
    ? t(`settings.phone.status.${phone.connection}`)
    : phone.last_seen_at == null
      ? t('settings.phone.status.never')
      : t('settings.phone.status.lastSeen', {
          time: formatListTime(new Date(phone.last_seen_at * 1000).toISOString(), i18n.language)
        })

  return (
    <div className="flex items-center gap-3">
      <span className="shrink-0 text-ink-fg-2">
        <SmartphoneIcon size={20} />
      </span>
      <Row
        className="min-w-0 flex-1"
        label={
          editing ? (
            <Input
              ref={inputRef}
              defaultValue={phone.name}
              maxLength={PHONE_NAME_MAX}
              aria-label={t('settings.phone.nameLabel')}
              onBlur={(event) => save(event.target.value.trim())}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return
                if (event.key !== 'Enter' && event.key !== 'Escape') return
                // 不拦住的话，焦点一到「改名」上，这次回车又会按下它。
                event.preventDefault()
                if (event.key === 'Escape') event.currentTarget.value = phone.name
                renameRef.current?.focus()
              }}
              className="-my-1 h-7 max-w-72"
            />
          ) : (
            <span className="break-words">{phone.name}</span>
          )
        }
        helper={
          <span className="tabular-nums">
            {phone.model ? `${phone.model} · ` : null}
            {phone.connection ? (
              <span
                aria-hidden
                className="ml-0.5 mr-1.5 inline-block size-1.5 rounded-full bg-ok align-middle"
              />
            ) : null}
            {status}
          </span>
        }
      >
        <div className="flex items-center gap-1.5">
          <Button
            ref={renameRef}
            size="sm"
            variant="ghost"
            aria-label={t('settings.phone.renameNamed', { name: phone.name })}
            onClick={() => setEditing(true)}
          >
            {t('settings.phone.rename')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="text-fail hover:text-fail"
            aria-label={t('settings.phone.disconnect.named', { name: phone.name })}
            onClick={onDisconnect}
          >
            {t('settings.phone.disconnect.action')}
          </Button>
        </div>
      </Row>
    </div>
  )
}

function KeepAwake({ on }: { on: boolean }): React.ReactElement {
  const { t } = useTranslation()
  const client = useQueryClient()
  const [status, setStatus] = useSaveStatus()
  const save = useMutation({
    mutationFn: (next: boolean) => updatePhoneSettings({ keep_awake: next }),
    onMutate: () => setStatus('saving'),
    onSuccess: async (data) => {
      await client.cancelQueries({ queryKey: qk.phones() })
      client.setQueryData(qk.phones(), data)
      setStatus('saved')
    },
    onError: (error) => {
      setStatus('failed')
      toastFailure({ title: t('settings.phone.saveFailed'), error, t })
    }
  })
  return (
    <Section>
      <Row
        label={t('settings.phone.keepAwake.label')}
        helper={t('settings.phone.keepAwake.helper')}
        htmlFor="phone-keep-awake"
        status={<SavedIndicator status={status} />}
      >
        <Switch
          id="phone-keep-awake"
          checked={save.isPending ? save.variables : on}
          onCheckedChange={(next) => save.mutate(next)}
        />
      </Row>
    </Section>
  )
}
