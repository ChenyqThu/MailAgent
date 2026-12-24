// 添加手机：扫码、核对数字、起名字，在一个弹窗里换内容。
//
// 走到哪一步由后端的 invite.state 决定（页面每秒读一次），这里只管画出来。

import * as React from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import {
  answerInvite,
  createInvite,
  type PhoneInviteDto,
  type PhonesData
} from '@shared/api/phones'
import { Check, Copy, Loader2 } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'
import { Input } from '@shared/components/ui/input'
import { useClipboardCopy } from '@shared/hooks/useClipboardCopy'
import { cn } from '@shared/lib/cn'
import { describeError } from '@shared/lib/describeError'
import { asWriteError } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastInfo } from '@shared/state/toast'

import { InstallLink } from './InstallLink'
import { PHONE_NAME_MAX } from './phoneName'

type Step = 'making' | 'failed' | 'scan' | 'ask' | 'expired' | 'cancelled' | 'done'

const STEP_OF: Record<PhoneInviteDto['state'], Step> = {
  waiting: 'scan',
  asking: 'ask',
  allowed: 'done',
  cancelled: 'cancelled',
  denied: 'expired',
  expired: 'expired'
}

const TITLE_KEY: Record<Step, string> = {
  making: 'settings.phone.add.title',
  failed: 'settings.phone.add.title',
  scan: 'settings.phone.add.title',
  expired: 'settings.phone.add.title',
  cancelled: 'settings.phone.add.title',
  ask: 'settings.phone.ask.title',
  done: 'settings.phone.done.title'
}

/** 二维码四周的留白，按格子数。少于 4 格有的相机认不出。 */
const QUIET = 4

export function AddPhoneDialog({
  open,
  data,
  onClose,
  onClosed,
  onRename
}: {
  open: boolean
  data: PhonesData
  onClose: () => void
  /** 弹窗收完了。原来的「添加手机」按钮可能已经换成了另一个，焦点由页面放回去。 */
  onClosed: () => void
  onRename: (id: string, name: string) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const client = useQueryClient()
  const { copied, copy } = useClipboardCopy()
  const [endsAt, setEndsAt] = React.useState(0)
  const focusRef = React.useRef<HTMLButtonElement & HTMLInputElement>(null)

  const make = useMutation({
    mutationFn: createInvite,
    // 失败画在弹窗里。
    meta: { skipErrorFallback: true },
    onSuccess: async ({ expires_in }) => {
      // 正在路上的那次读取带的是旧状态，不能让它盖掉新二维码。
      await client.cancelQueries({ queryKey: qk.phones() })
      client.setQueryData<PhonesData>(
        qk.phones(),
        (cur) =>
          cur && {
            ...cur,
            invite: { state: 'waiting', expires_in, name: '', model: '', digits: '' }
          }
      )
      setEndsAt(Date.now() + expires_in * 1000)
    }
  })
  const answer = useMutation({
    mutationFn: ({ allow, digits }: { allow: boolean; digits: string }) =>
      answerInvite(allow, digits),
    meta: { skipErrorFallback: true },
    onSuccess: async (next, { allow }) => {
      if (!allow) {
        onClose()
        toastInfo(t('settings.phone.ask.refused'))
        return
      }
      await client.cancelQueries({ queryKey: qk.phones() })
      client.setQueryData(qk.phones(), next)
    },
    onError: (error) => {
      // 手机刚好取消或二维码刚好到期：重新读一次，弹窗会换成对应的说明。
      if (asWriteError(error).code !== 'E_INVALID_STATE')
        toastFailure({ title: t('settings.phone.ask.failed'), error, t })
      void client.invalidateQueries({ queryKey: qk.phones() })
    }
  })

  const { mutate: makeInvite } = make
  React.useEffect(() => {
    if (open) makeInvite()
  }, [open, makeInvite])

  const { invite } = data
  const live: Step = make.isSuccess
    ? invite
      ? STEP_OF[invite.state]
      : 'expired'
    : make.isError
      ? 'failed'
      : 'making'
  // 关闭后后端会清掉这次邀请，弹窗淡出时还画关闭前的那一步。
  const [shown, setShown] = React.useState<{ step: Step; invite: PhoneInviteDto | null }>({
    step: live,
    invite: null
  })
  if (open && (shown.step !== live || shown.invite !== (invite ?? null)))
    setShown({ step: live, invite: invite ?? null })
  const { step } = shown
  const paired = data.phones.find((p) => p.id === shown.invite?.phone_id)

  // 换步后按钮都换了，焦点跟到新内容上，不然会掉到弹窗外面。
  React.useEffect(() => {
    focusRef.current?.focus()
    if (step === 'done') focusRef.current?.select()
  }, [step])

  function finish(): void {
    const name = focusRef.current?.value.trim() ?? ''
    if (paired && name !== '' && name !== paired.name) onRename(paired.id, name)
    onClose()
  }

  const again = (label: string): React.ReactElement => (
    <Button ref={focusRef} pending={make.isPending} onClick={() => make.mutate()}>
      {label}
    </Button>
  )

  return (
    <Dialog
      open={open}
      onOpenChange={() => {
        if (step === 'done') finish()
        else onClose()
      }}
    >
      {/* 几步一样高，换步时弹窗不跳。 */}
      <DialogContent
        className="min-h-[360px] max-w-[560px] grid-rows-[auto_1fr]"
        dismiss={step === 'ask' ? { dirty: true } : 'free'}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          onClosed()
        }}
      >
        <DialogHeader>
          <DialogTitle>{t(TITLE_KEY[step])}</DialogTitle>
          {step === 'ask' ? (
            <DialogDescription>
              {t('settings.phone.ask.lead', { name: shown.invite?.name ?? '' })}
            </DialogDescription>
          ) : null}
          {step === 'done' ? (
            <DialogDescription>{t('settings.phone.done.lead')}</DialogDescription>
          ) : null}
        </DialogHeader>

        <div
          className={cn(
            'grid',
            step === 'ask' || step === 'done' ? 'content-center' : 'content-start'
          )}
        >
          {step === 'ask' ? (
            <div className="space-y-4">
              <Digits digits={shown.invite?.digits ?? ''} />
              <p className="text-aux text-ink-fg-1">{t('settings.phone.ask.warning')}</p>
            </div>
          ) : step === 'done' ? (
            <div className="space-y-1.5">
              <label htmlFor="phone-new-name" className="text-aux text-ink-fg-1">
                {t('settings.phone.done.nameLabel')}
              </label>
              <Input
                id="phone-new-name"
                ref={focusRef}
                defaultValue={paired?.name}
                maxLength={PHONE_NAME_MAX}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return
                  if (event.key === 'Enter') finish()
                }}
              />
            </div>
          ) : (
            <div className="grid grid-cols-[216px_1fr] items-center gap-7">
              <QrCode
                code={make.data?.qr}
                usable={step === 'scan'}
                label={t('settings.phone.add.qrLabel')}
              >
                {step === 'making' ? (
                  <Loader2 className="size-5 animate-spin text-black/50 motion-reduce:animate-none" />
                ) : step === 'failed' ? (
                  again(t('common.retry'))
                ) : step === 'scan' ? null : (
                  again(t('settings.phone.add.renew'))
                )}
              </QrCode>
              {step === 'making' || step === 'scan' ? (
                <div>
                  <ol className="list-decimal space-y-2.5 pl-5 text-body text-ink-fg marker:text-ink-fg-3">
                    <li>
                      {t('settings.phone.add.step1')}
                      <div className="text-aux">
                        <InstallLink />
                      </div>
                    </li>
                    <li>{t('settings.phone.add.step2')}</li>
                    <li>{t('settings.phone.add.step3')}</li>
                  </ol>
                  <p className="mt-4 text-aux tabular-nums text-ink-fg-2">
                    {step === 'scan' ? (
                      <TimeLeft endsAt={endsAt} />
                    ) : (
                      t('settings.phone.add.making')
                    )}
                  </p>
                </div>
              ) : (
                <div role="alert">
                  <p className="text-body font-medium text-ink-fg">
                    {t(`settings.phone.add.${step}.title`)}
                  </p>
                  <p className="mt-1 text-aux text-ink-fg-1">
                    {step === 'failed'
                      ? describeError(make.error, t, {
                          codeText: {
                            E_RELAY_UNREACHABLE: t('settings.phone.add.failed.relay'),
                            E_PHONE_IDENTITY: t('settings.phone.add.failed.identity')
                          }
                        }).message
                      : t(`settings.phone.add.${step}.hint`)}
                  </p>
                </div>
              )}
            </div>
          )}
        </div>

        {step === 'making' || step === 'scan' ? (
          <DialogFooter className="items-center">
            <span className="flex-1 text-aux text-ink-fg-2">{t('settings.phone.add.noScan')}</span>
            <Button
              ref={focusRef}
              variant="secondary"
              pending={step === 'making'}
              onClick={() =>
                copy(make.data?.url ?? '', 'link', {
                  onFailed: (error) =>
                    toastFailure({ title: t('settings.phone.add.copyFailed'), error, t })
                })
              }
            >
              {copied ? <Check /> : <Copy />}
              {t('settings.phone.add.copy')}
            </Button>
          </DialogFooter>
        ) : step === 'ask' ? (
          <DialogFooter>
            <Button
              ref={focusRef}
              variant="secondary"
              pending={answer.isPending && !answer.variables.allow}
              disabled={answer.isPending && answer.variables.allow}
              onClick={() => answer.mutate({ allow: false, digits: shown.invite?.digits ?? '' })}
            >
              {t('settings.phone.ask.refuse')}
            </Button>
            <Button
              pending={answer.isPending && answer.variables.allow}
              disabled={answer.isPending && !answer.variables.allow}
              onClick={() => answer.mutate({ allow: true, digits: shown.invite?.digits ?? '' })}
            >
              {t('settings.phone.ask.allow')}
            </Button>
          </DialogFooter>
        ) : step === 'done' ? (
          <DialogFooter>
            <Button onClick={finish}>{t('settings.phone.done.finish')}</Button>
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

/** 二维码固定白底黑格，深色主题下相机才认得出。不能用时变淡，上面放换新的按钮。 */
function QrCode({
  code,
  usable,
  label,
  children
}: {
  code: { size: number; path: string } | undefined
  usable: boolean
  label: string
  children: React.ReactNode
}): React.ReactElement {
  const side = (code?.size ?? 0) + QUIET * 2
  return (
    <div className="relative grid aspect-square place-items-center overflow-hidden rounded-[var(--r-pop)] border border-ink-border-soft bg-white">
      {code ? (
        <svg
          viewBox={`${-QUIET} ${-QUIET} ${side} ${side}`}
          shapeRendering="crispEdges"
          role="img"
          aria-label={label}
          aria-hidden={!usable}
          className={cn('size-full fill-black', !usable && 'opacity-10')}
        >
          <path d={code.path} />
        </svg>
      ) : null}
      <div className="absolute">{children}</div>
    </div>
  )
}

/** 六位数字两个一组，和手机上的写法一样。 */
function Digits({ digits }: { digits: string }): React.ReactElement {
  return (
    <p className="font-mono text-[44px] font-semibold leading-tight text-ink-fg">
      <span aria-hidden>{digits.match(/../g)?.join(' ')}</span>
      <span className="sr-only">{[...digits].join(' ')}</span>
    </p>
  )
}

function TimeLeft({ endsAt }: { endsAt: number }): React.ReactElement {
  const { t } = useTranslation()
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const left = Math.max(Math.ceil((endsAt - now) / 1000), 0)
  const time = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
  return <>{t('settings.phone.add.left', { time })}</>
}
