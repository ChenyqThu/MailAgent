// Onboarding step 3: Account detection, validation, and commitConfig.

import { useCallback, useEffect, useRef, useState } from 'react'

import type { NotionOauthDoneInfo } from '@shared/hooks/useNotionOauthFlow'
import { Button } from '@shared/components/ui/button'
import { Input } from '@shared/components/ui/input'
import { cn } from '@shared/lib/cn'
import { errorMessage } from '@shared/lib/ipcErrors'
import { calendarUiEnabled, detectUiPlatform } from '@shared/lib/mailBackend'

import { Banner, ChipSelect, Field, Icon, WizFooter } from '../components'
import * as ipc from '../ipc'
import type { BackendKind, DetectDavmailResult } from '../ipc'
import { DavmailFields, NotionAuthBlock, type DavmailManagedUiState } from './StepConfigParts'
import {
  buildCompleteConfig,
  DAVMAIL_DEFAULT_CALDAV_PORT,
  DAVMAIL_DEFAULT_HOST,
  DAVMAIL_DEFAULT_IMAP_PORT,
  DAVMAIL_DEFAULT_SMTP_PORT,
  type ConfigForm,
  type SubmitError
} from './types'

/* ─── Step 3 · Mail sync config (real account detect + client validation) ──── */
const HEX32 = /^[0-9a-f]{32}$/i
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
/** 主按钮旁边说明还差哪几项时用的短名。 */
const MISSING_LABEL: Record<string, string> = {
  USER_EMAIL: '用户邮箱',
  MAIL_ACCOUNT_NAME: 'Mail.app 账户名',
  DAVMAIL_MANAGED_DEPLOY: '部署并启动内置 DavMail',
  DAVMAIL_MANAGED_AUTH: '登录 Microsoft 365',
  DAVMAIL_POC_CIPHER_KEY: '加密密钥'
}
const DEFAULT_MAILBOXES = ['收件箱', '发件箱', '已发送', '归档', '重要']

export interface StepConfigProps {
  form: ConfigForm
  setForm: React.Dispatch<React.SetStateAction<ConfigForm>>
  /** backend selection — needed to build the cfg commitConfig writes here. */
  backend: BackendKind
  /** Notion 授权结果，放在向导根上：离开这一步再回来不用重新授权。 */
  notionOauth: NotionOauthDoneInfo | null
  setNotionOauth: (info: NotionOauthDoneInfo) => void
  /** advance to StepSync after a successful commitConfig (backend now started).
   *  notionConnected 以写完后的配置为准，手填、授权和原来就有的都算。 */
  onNext: (notionConnected: boolean) => void
  onBack: () => void
  submitError: SubmitError | null
  /** lifted so OnboardingRoot/StepSync知道后端已起 (commitConfig 成功)。 */
  setCommitError: (e: SubmitError | null) => void
  /** 配置提交的开始和结束，提交期间步骤条不能点。 */
  onBusyChange: (busy: boolean) => void
  eyebrow: string
}

export function StepConfig({
  form,
  setForm,
  backend,
  notionOauth,
  setNotionOauth,
  onNext,
  onBack,
  submitError,
  setCommitError,
  onBusyChange,
  eyebrow
}: StepConfigProps): React.JSX.Element {
  const isDavmail = backend === 'davmail'
  const isOutlookCom = backend === 'outlook_com'
  // 日历 Notion 库字段: win 恒隐藏 (日历整体出范围, owner 2026-08-13 拍板)。
  const calendarFieldVisible = calendarUiEnabled(detectUiPlatform())
  const [accounts, setAccounts] = useState<string[] | null>(null) // null = loading
  const [mailboxes, setMailboxes] = useState<string[]>(DEFAULT_MAILBOXES)
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  useEffect(() => onBusyChange(busy), [busy, onBusyChange])
  // task 08-20 Notion OAuth: 授权成功后 main 已把 token / 两库 ID 写进 .env,
  // notionOauth 只是展示信息 (token 不过 renderer)。非 null → 收起手填三件套;
  // 这里是已授权后仍想手填 (改指其它库) 的逃生口。
  const [notionManualOpen, setNotionManualOpen] = useState(false)
  // davmail 桥探测状态: null = 检测中 (含 hang 兜底降级), 否则结果对象。
  const [davDetect, setDavDetect] = useState<DetectDavmailResult | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [davManagedState, setDavManagedState] = useState<DavmailManagedUiState>({
    known: false,
    installed: false,
    running: false,
    configMatches: false,
    authReady: false
  })
  const handleDavManagedStateChange = useCallback((next: DavmailManagedUiState) => {
    setDavManagedState((prev) =>
      prev.known === next.known &&
      prev.installed === next.installed &&
      prev.running === next.running &&
      prev.configMatches === next.configMatches &&
      prev.authReady === next.authReady
        ? prev
        : next
    )
  }, [])
  // commitConfig 提交超时逃生 (BLOCKER 2 模式): arm 在调用前 + attemptId 标记本次
  // 提交, 迟到结果按 attemptId 丢弃, 超时 setBusy(false) + 错误提示恢复按钮可点。
  const [slow, setSlow] = useState(false)
  const attemptId = useRef(0)
  const submitTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const alive = useRef(true)
  const detectTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // davmail 分支只在进入时预填一次 (detect 结果回填 host/port/pocMode/userEmail);
  // 用户随后手改不被覆盖。
  const davPrefilled = useRef(false)

  useEffect(() => {
    alive.current = true
    // davmail / outlook_com 后端不枚举 Mail.app 账户 (debug mail-structure 是
    // AppleScript-only; davmail/COM 无账户枚举, USER_EMAIL 即登录名)。不调
    // listMailAccounts —— 账户 UI (accounts 消费方) 只在 applescript 分支渲染。
    if (isDavmail || isOutlookCom) {
      return () => {
        alive.current = false
      }
    }
    // ~8s hang bound (twin of StepFDA's scanTimer): listMailAccounts() walks
    // AppleScript to enumerate accounts and can HANG (no resolve AND no reject)
    // on a stuck main-process handler. The .catch below only covers reject —
    // without this timeout, accounts stays null forever → '检测中…' spinner with
    // no input → MAIL_ACCOUNT_NAME never fillable → valid never true → 主按钮
    // 永久 disabled. On timeout we degrade to empty accounts (free-text input
    // branch) so the user can type the account name and proceed.
    if (detectTimer.current) clearTimeout(detectTimer.current)
    detectTimer.current = setTimeout(() => {
      if (!alive.current) return
      setAccounts((prev) => (prev === null ? [] : prev))
    }, 8000)
    const clearDetectTimer = (): void => {
      if (detectTimer.current) {
        clearTimeout(detectTimer.current)
        detectTimer.current = null
      }
    }
    void ipc
      .listMailAccounts()
      .then((r) => {
        if (!alive.current) return
        // empty (or error-with-empty) accounts → free-text input via accountsEmpty.
        setAccounts(Array.isArray(r?.accounts) && r.accounts.length > 0 ? r.accounts : [])
        if (Array.isArray(r?.mailboxes) && r.mailboxes.length > 0) setMailboxes(r.mailboxes)
      })
      .catch(() => {
        if (!alive.current) return
        // NEVER block on listMailAccounts error — degrade to empty accounts +
        // default '收件箱' mailbox; the user free-texts the account name.
        setAccounts([])
      })
      .finally(clearDetectTimer)
    return () => {
      alive.current = false
      clearDetectTimer()
    }
  }, [isDavmail, isOutlookCom])

  // davmail 桥探测 (davmail 分支专属)。~6s hang 兜底: detect 永不返回时降级为
  // bridgeUp=false 的占位结果, 让 banner 显示"未检测到桥"而不是永久转圈。
  const davTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (!isDavmail) return
    alive.current = true
    const applyDavPrefill = (r: DetectDavmailResult): void => {
      if (davPrefilled.current) return
      davPrefilled.current = true
      const d = r.detected ?? {}
      setForm((f) => {
        const next = { ...f }
        if (next.DAVMAIL_MANAGED == null) next.DAVMAIL_MANAGED = !r.bridgeUp
        if (next.DAVMAIL_HOST == null) next.DAVMAIL_HOST = d.host ?? DAVMAIL_DEFAULT_HOST
        if (next.DAVMAIL_IMAP_PORT == null)
          next.DAVMAIL_IMAP_PORT =
            d.imapPort != null ? String(d.imapPort) : DAVMAIL_DEFAULT_IMAP_PORT
        if (next.DAVMAIL_SMTP_PORT == null)
          next.DAVMAIL_SMTP_PORT =
            d.smtpPort != null ? String(d.smtpPort) : DAVMAIL_DEFAULT_SMTP_PORT
        if (next.DAVMAIL_CALDAV_PORT == null) {
          if (next.DAVMAIL_MANAGED) {
            next.DAVMAIL_CALDAV_PORT = DAVMAIL_DEFAULT_CALDAV_PORT
          } else if (d.caldavPort != null) {
            next.DAVMAIL_CALDAV_PORT = String(d.caldavPort)
          }
        }
        if (next.DAVMAIL_POC_MODE == null) next.DAVMAIL_POC_MODE = d.pocMode ?? true
        if ((next.USER_EMAIL ?? '') === '' && d.userEmail) next.USER_EMAIL = d.userEmail
        return next
      })
    }
    const fallbackDetect = (): DetectDavmailResult => ({
      bridgeUp: false,
      imapReachable: false,
      smtpReachable: false,
      host: DAVMAIL_DEFAULT_HOST,
      imapPort: Number(DAVMAIL_DEFAULT_IMAP_PORT),
      smtpPort: Number(DAVMAIL_DEFAULT_SMTP_PORT),
      detected: {}
    })
    if (davTimer.current) clearTimeout(davTimer.current)
    davTimer.current = setTimeout(() => {
      if (!alive.current) return
      const fb = fallbackDetect()
      setDavDetect((prev) => (prev === null ? fb : prev))
      applyDavPrefill(fb)
    }, 6000)
    const clearDavTimer = (): void => {
      if (davTimer.current) {
        clearTimeout(davTimer.current)
        davTimer.current = null
      }
    }
    void ipc
      .detectDavmail()
      .then((r) => {
        if (!alive.current || !r) return
        setDavDetect(r)
        applyDavPrefill(r)
      })
      .catch(() => {
        if (!alive.current) return
        // 探测失败不阻断: 给 bridgeUp=false 占位 + 默认值, 默认选中内置一键部署。
        const fb = fallbackDetect()
        setDavDetect((prev) => prev ?? fb)
        applyDavPrefill(fb)
      })
      .finally(clearDavTimer)
    return () => {
      clearDavTimer()
    }
  }, [isDavmail, setForm])

  // Clear submit-timeout on unmount (detectTimer 已在上面 effect 的 cleanup 清)。
  useEffect(() => {
    return () => {
      if (submitTimer.current) clearTimeout(submitTimer.current)
    }
  }, [])

  const set = useCallback(
    <K extends keyof ConfigForm>(k: K, v: ConfigForm[K]): void =>
      setForm((f) => (Object.is(f[k], v) ? f : { ...f, [k]: v })),
    [setForm]
  )
  const blur = (k: string): void => setTouched((t) => ({ ...t, [k]: true }))

  // 提交核心配置 + 起后端 (commitConfig), 成功后 onNext() 进 StepSync 轮询真实进度。
  // BLOCKER 2 模式: submit-timeout arm 在 ipc 调用前; attemptId 标记本次提交,
  // settle 时 attemptId 不匹配 (超时已 fire / 组件重提) 则忽略迟到结果。
  const commit = (): void => {
    const id = ++attemptId.current
    setCommitError(null)
    setSlow(false)
    setBusy(true)
    if (submitTimer.current) clearTimeout(submitTimer.current)
    submitTimer.current = setTimeout(() => {
      if (!alive.current || id !== attemptId.current) return
      submitTimer.current = null
      // invalidate 本次提交 (codex #2): 迟到的 commitConfig resolve 会因 id !==
      // attemptId.current 而被丢弃, 不再用旧表单 onNext() 把用户拽进 StepSync。
      attemptId.current++
      setSlow(true)
      setBusy(false)
    }, 10000)
    const cfg = buildCompleteConfig(form, backend, {})
    void ipc
      .commitConfig(cfg)
      .then((res) => {
        if (!alive.current || id !== attemptId.current) return
        if (submitTimer.current) {
          clearTimeout(submitTimer.current)
          submitTimer.current = null
        }
        if (!res?.ok) {
          setCommitError({
            title: '启动失败',
            message: res?.error?.message ?? '没能保存设置或启动后台服务，请重试。'
          })
          setBusy(false)
          return
        }
        // 后端已起 (ready 可能 false = 大库慢启动, StepSync 会继续轮询)。进 Sync。
        setBusy(false)
        onNext(res.notionEnabled === true)
      })
      .catch((err: unknown) => {
        if (!alive.current || id !== attemptId.current) return
        if (submitTimer.current) {
          clearTimeout(submitTimer.current)
          submitTimer.current = null
        }
        setCommitError({
          title: '没能开始同步',
          message: errorMessage(err)
        })
        setBusy(false)
      })
  }

  // davmail PoC 模式默认开 (form 字段 undefined 视为 true)。
  const pocMode = form.DAVMAIL_POC_MODE !== false
  const errs: Record<string, string> = {}
  if (!form.USER_EMAIL) errs.USER_EMAIL = '请填写用户邮箱'
  else if (!EMAIL_RE.test(form.USER_EMAIL)) errs.USER_EMAIL = '邮箱格式不正确'
  // 07-12 P3b: NOTION_TOKEN / EMAIL_DATABASE_ID 改可选 —— 空 = 仅本地模式
  // (Notion 镜像/周报/日历同步停用), 不再阻断「开始同步」。commitConfig 的
  // missing 闸 (ONBOARDING_REQUIRED_KEYS) 已同批放开, 前后两道门保持一致。
  if (isDavmail) {
    if (form.DAVMAIL_MANAGED === true) {
      if (!davManagedState.running || !davManagedState.configMatches) {
        errs.DAVMAIL_MANAGED_DEPLOY = !davManagedState.known
          ? '还不知道 DavMail 的状态。请等检测结束；检测失败时点上方「重新检测」。'
          : !davManagedState.installed
            ? '还差一步：点上方「一键部署并启动 DavMail」，启动后再按提示登录 Microsoft 365。'
            : davManagedState.configMatches
              ? '还差一步：点上方「启动内置 DavMail」。'
              : '还差一步：接入设置有改动，点上方「重新配置并重启」后才会生效。'
      }
      if (!davManagedState.authReady) {
        errs.DAVMAIL_MANAGED_AUTH =
          '还差一步：在上方打开登录页，登录 Microsoft 365，再把回调地址贴回来。'
      }
    } else if (!pocMode && !(form.DAVMAIL_POC_CIPHER_KEY ?? '').trim()) {
      // 外部 davmail：PoC 默认密钥 或 非空 cipher。
      errs.DAVMAIL_POC_CIPHER_KEY = '请填写加密密钥，或打开「使用内置共享密钥」'
    }
  } else if (isOutlookCom) {
    // outlook_com 只要 USER_EMAIL —— 账户/认证都在本机 Outlook 里, 无账户名/密钥概念。
  } else if (!form.MAIL_ACCOUNT_NAME) {
    errs.MAIL_ACCOUNT_NAME = '请选择账户'
  }

  const warns: Record<string, string> = {}
  if (form.NOTION_TOKEN && !/^(secret_|ntn_)/.test(form.NOTION_TOKEN))
    warns.NOTION_TOKEN = 'Notion 密钥通常以 secret_ 或 ntn_ 开头，请确认'
  if (form.EMAIL_DATABASE_ID && !HEX32.test(form.EMAIL_DATABASE_ID.replace(/-/g, '')))
    warns.EMAIL_DATABASE_ID = '数据库 ID 通常是 32 位字母和数字'
  if (form.CALENDAR_DATABASE_ID && !HEX32.test(form.CALENDAR_DATABASE_ID.replace(/-/g, '')))
    warns.CALENDAR_DATABASE_ID = '日历数据库 ID 通常是 32 位字母和数字'
  // Notion 两键成对才生效 (后端 notion_enabled = 双非空); 只填一个 → 非阻断提醒。
  if (form.NOTION_TOKEN && !form.EMAIL_DATABASE_ID && !warns.EMAIL_DATABASE_ID)
    warns.EMAIL_DATABASE_ID = '填了密钥，还没填数据库 ID。两项都填才会写入 Notion'
  if (!form.NOTION_TOKEN && form.EMAIL_DATABASE_ID && !warns.NOTION_TOKEN)
    warns.NOTION_TOKEN = '填了数据库 ID，还没填密钥。两项都填才会写入 Notion'

  const valid = Object.keys(errs).length === 0
  const showErr = (k: string): string | undefined => (touched[k] ? errs[k] : undefined)
  const missing = Object.keys(errs).map((k) => MISSING_LABEL[k])
  const blockedReason = valid ? undefined : `还差 ${missing.length} 项：${missing.join('、')}`
  /** 焦点移到最靠上的那个还没完成的地方。 */
  const focusFirstMissing = (): void => {
    const control = 'button:not(:disabled), input, select, textarea'
    for (const el of bodyRef.current?.querySelectorAll<HTMLElement>('[data-field]') ?? []) {
      if (!errs[el.dataset.field ?? '']) continue
      const target = el.matches(control) ? el : el.querySelector<HTMLElement>(control)
      if (target) return target.focus()
    }
  }
  const accountsEmpty = accounts !== null && accounts.length === 0

  return (
    <>
      <div ref={bodyRef} className="wiz-body scrollbar-thin step-enter">
        <div className="eyebrow">{eyebrow}</div>
        <h1 className="wiz-h1">连接 Notion 与邮箱</h1>
        <p className="wiz-lede">
          这些设置只保存在这台电脑上。Notion 可以不填：不填时邮件只保存在本机，邮件和会议不会写入
          Notion，也没有项目周报，之后可以在「设置 → 账户与同步」里补上。
        </p>

        {submitError && (
          <div className="mt-4">
            <Banner kind="fail">
              <div className="font-semibold text-aux mb-0.5">{submitError.title}</div>
              <div className="text-aux text-ink-fg-1">{submitError.message}</div>
            </Banner>
          </div>
        )}
        {slow && !submitError && (
          <div className="mt-4">
            <Banner kind="warn" icon="clock">
              <div className="font-semibold text-aux mb-0.5">启动较慢</div>
              <div className="text-aux text-ink-fg-1">
                设置可能已经保存，后台服务还在启动，邮件多时会更久。可以等一会儿再点「重试」。
              </div>
            </Banner>
          </div>
        )}

        <div className="flex flex-col gap-4 mt-5">
          {isDavmail ? (
            <DavmailFields
              form={form}
              set={set}
              blur={blur}
              showErr={showErr}
              pocMode={pocMode}
              davDetect={davDetect}
              onManagedStateChange={handleDavManagedStateChange}
            />
          ) : isOutlookCom ? (
            /* outlook_com: 账户在本机 Outlook 里, 只收 USER_EMAIL。 */
            <Field
              label="用户邮箱"
              icon="mail"
              required
              error={showErr('USER_EMAIL')}
              hint="本机 Outlook 中已登录的邮箱地址"
            >
              <Input
                data-field="USER_EMAIL"
                className={showErr('USER_EMAIL') ? 'border-fail/70' : undefined}
                placeholder="you@company.com"
                value={form.USER_EMAIL ?? ''}
                onChange={(e) => set('USER_EMAIL', e.target.value)}
                onBlur={() => blur('USER_EMAIL')}
              />
            </Field>
          ) : (
            <>
              <Field
                label="Mail.app 账户名"
                icon="mail"
                required
                error={showErr('MAIL_ACCOUNT_NAME')}
                hint={
                  accounts === null
                    ? '正在检测 Mail.app 账户…'
                    : accountsEmpty
                      ? '未检测到账户，请手动填写 Mail.app 里的账户名'
                      : '从 Mail.app 里读到的账户'
                }
              >
                {accounts === null ? (
                  <div className="flex h-8 items-center gap-2 text-aux text-ink-fg-2">
                    <Icon name="loader" size={14} /> 检测中…
                  </div>
                ) : accountsEmpty ? (
                  <Input
                    data-field="MAIL_ACCOUNT_NAME"
                    className={showErr('MAIL_ACCOUNT_NAME') ? 'border-fail/70' : undefined}
                    placeholder="例如 Exchange / iCloud"
                    value={form.MAIL_ACCOUNT_NAME ?? ''}
                    onChange={(e) => set('MAIL_ACCOUNT_NAME', e.target.value)}
                    onBlur={() => blur('MAIL_ACCOUNT_NAME')}
                  />
                ) : (
                  <div className="selwrap">
                    <select
                      aria-label="Mail.app 账户名"
                      data-field="MAIL_ACCOUNT_NAME"
                      className={cn('fld input-surface', showErr('MAIL_ACCOUNT_NAME') && 'err')}
                      value={form.MAIL_ACCOUNT_NAME ?? ''}
                      onChange={(e) => {
                        set('MAIL_ACCOUNT_NAME', e.target.value)
                        blur('MAIL_ACCOUNT_NAME')
                      }}
                      onBlur={() => blur('MAIL_ACCOUNT_NAME')}
                    >
                      <option value="" disabled>
                        请选择要同步的账户
                      </option>
                      {accounts.map((a) => (
                        <option key={a} value={a}>
                          {a}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </Field>

              <Field label="用户邮箱" icon="mail" required error={showErr('USER_EMAIL')}>
                <Input
                  data-field="USER_EMAIL"
                  className={showErr('USER_EMAIL') ? 'border-fail/70' : undefined}
                  placeholder="you@company.com"
                  value={form.USER_EMAIL ?? ''}
                  onChange={(e) => set('USER_EMAIL', e.target.value)}
                  onBlur={() => blur('USER_EMAIL')}
                />
              </Field>
            </>
          )}

          <Field label="同步邮箱" icon="archive" hint="默认收件箱，可多选">
            <ChipSelect
              options={mailboxes}
              value={form.SYNC_MAILBOXES ?? ['收件箱']}
              onChange={(v) => set('SYNC_MAILBOXES', v.length ? v : ['收件箱'])}
            />
          </Field>

          <NotionAuthBlock
            calendarVisible={calendarFieldVisible}
            connected={notionOauth}
            onConnected={(info) => {
              setNotionOauth(info)
              setNotionManualOpen(false)
            }}
          />

          {notionOauth && !notionManualOpen ? (
            <Button
              type="button"
              variant="link"
              className="h-auto self-start p-0"
              onClick={() => setNotionManualOpen(true)}
            >
              改为手动填写密钥与数据库 ID
            </Button>
          ) : (
            <>
              <Field
                label="Notion 密钥"
                icon="key"
                error={showErr('NOTION_TOKEN')}
                warn={warns.NOTION_TOKEN}
                hint={
                  <span>
                    选填。不填时邮件只保存在本机。在 Notion 的「Settings → Connections」里创建一个
                    Integration，把它的密钥粘贴到这里。
                    <a
                      className="help-link"
                      href="https://www.notion.so/my-integrations"
                      target="_blank"
                      rel="noreferrer"
                    >
                      打开 Notion 集成页面
                    </a>
                  </span>
                }
              >
                <Input
                  className={cn('font-mono', showErr('NOTION_TOKEN') && 'border-fail/70')}
                  placeholder="secret_xxxxxxxx…"
                  value={form.NOTION_TOKEN ?? ''}
                  onChange={(e) => set('NOTION_TOKEN', e.target.value)}
                  onBlur={() => blur('NOTION_TOKEN')}
                  type="text"
                  autoComplete="off"
                />
              </Field>

              <Field
                label="邮件数据库 ID"
                icon="database"
                error={showErr('EMAIL_DATABASE_ID')}
                warn={warns.EMAIL_DATABASE_ID}
                hint="选填。打开你的邮件数据库，复制网址里的 32 位 ID"
              >
                <Input
                  className={cn('font-mono', showErr('EMAIL_DATABASE_ID') && 'border-fail/70')}
                  placeholder="a1b2c3d4e5f6…（32 位）"
                  value={form.EMAIL_DATABASE_ID ?? ''}
                  onChange={(e) => set('EMAIL_DATABASE_ID', e.target.value)}
                  onBlur={() => blur('EMAIL_DATABASE_ID')}
                />
              </Field>

              {calendarFieldVisible && (
                <Field
                  label="日历数据库 ID"
                  icon="calendar"
                  warn={warns.CALENDAR_DATABASE_ID}
                  hint="选填。要把会议写入 Notion 时再填，之后也能在设置里补上"
                >
                  <Input
                    className="font-mono"
                    placeholder="选填"
                    value={form.CALENDAR_DATABASE_ID ?? ''}
                    onChange={(e) => set('CALENDAR_DATABASE_ID', e.target.value)}
                  />
                </Field>
              )}
            </>
          )}
        </div>
      </div>
      <WizFooter
        onBack={busy ? null : onBack}
        onNext={() => {
          setTouched({
            USER_EMAIL: true,
            // 账户名只有 applescript 要求; 外部 davmail 要求 cipher (非 PoC 模式时);
            // 内置托管 davmail 要求先部署启动并完成 OAuth; outlook_com 两者都不要。
            MAIL_ACCOUNT_NAME: backend === 'applescript',
            DAVMAIL_POC_CIPHER_KEY: isDavmail && form.DAVMAIL_MANAGED !== true,
            DAVMAIL_MANAGED_DEPLOY: isDavmail && form.DAVMAIL_MANAGED === true,
            DAVMAIL_MANAGED_AUTH: isDavmail && form.DAVMAIL_MANAGED === true
          })
          // "开始同步" 现在提交核心配置 + 起后端 (commitConfig), 成功才进 StepSync。
          // 这样 StepSync 才能轮询到真实后端进度 (旧实现把提交放最后 StepDone,
          // Sync 时后端没起 → 进度永远 exists=false → 首次同步永不完成)。
          if (busy) return
          if (valid) commit()
          else focusFirstMissing()
        }}
        blockedReason={busy ? undefined : blockedReason}
        nextLabel={busy ? '正在启动…' : slow || submitError ? '重试' : '开始同步'}
        nextIcon="arrowRight"
        busy={busy}
      />
    </>
  )
}
