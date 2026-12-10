// Sprint 18 §PR D — Accounts tab. Notion + 邮件源 (applescript / davmail) + 签名.
//
// 邮件源 Section (重做): 顶部 SegmentedControl 切 MAILAGENT_BACKEND
// (applescript | davmail), 下方按选中源条件渲染对应字段面板。源切换 + 任何源字段
// 改动都需重启后端 (config.py 单例化, 不支持热 reload) → markRestartRequired。
// SYNC_MAILBOXES 两源共享 (从 SyncTab 移来); davmail 面板还吸纳了原 SyncTab 的
// 「自定义文件夹同步」整段 (FolderPicker 自带 davmail 门控)。
//
// web build (VITE_BUILD_TARGET==='web') 下 env.set 是 notImplemented → 源切换
// SegmentedControl disabled (同 EnvField 的 isWeb 只读处理); 字段面板里的 EnvField
// 自身也已各自 disabled, 这里只额外锁住切换控件本身。
//
// USER_EMAIL 显示出来供 user 确认 — `loadUserEmailFromEnv` (Sprint 11) 仍是
// 唯一信号源, 此处通过 env:get 读. 修改后 Sidebar 的账户头像走 settings:get
// 二次读取 (持久 settings.userEmail 字段) 自动同步.
//
// 签名 (Signature) Section — PersistentSettings.signature, compose 工具栏「签名」
// 按钮在光标处插入。读写走 settings:get/set, 非 .env。

import * as React from 'react'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Info } from 'lucide-react'

import { useMailApi } from '@shared/hooks/useMailApi'
import { cn } from '@shared/lib/cn'
import { SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'
import { authExpiryLevel } from '@shared/lib/davmailThresholds'
import { authExpiryLabel } from '@shared/components/davmail/reauthUi'
import { Button } from '@shared/components/ui/button'
import { DavMailManagedCard } from '@shared/components/davmail/DavMailManagedCard'
import { useDavMailReauthStore } from '@shared/state/davmail-reauth'
import { SegmentedControl } from '@shared/components/ui/segmented'
import { applyEnvPatch, useEnvStore } from '@shared/state/env'
import { isWebBuild } from '@shared/components/connectors/consoleShared'
import { offerUndo } from '@shared/lib/deferredCommit'
import { formatShortcut } from '@shared/lib/formatShortcut'
import {
  availableBackendsForPlatform,
  calendarUiEnabled,
  coerceMailBackendForPlatform,
  detectUiPlatform,
  type MailBackendKind
} from '@shared/lib/mailBackend'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { useToastStore } from '@shared/state/toast'

import { notionOauthAvailable } from '@shared/lib/notionOauthIpc'

import { fetchNotionOauthEnabled } from '../custom-ai/shared'
import { AI_TAB_ANCHOR_SCROLL_MT } from '../aiTabAnchors'
import { PageHeader } from '../parts/PageHeader'
import { Section } from '../parts/Section'
import { EnvField } from '../parts/EnvField'
import { AdvancedDisclosure } from '../parts/AdvancedDisclosure'
import { FolderPicker } from '../parts/FolderPicker'
import { Row } from '../parts/Row'
import { NotionConnection } from '../parts/NotionConnection'
import { envErrorDetail, settleEnvWrite } from '../parts/envWrite'
import { SavedIndicator } from '../parts/SavedIndicator'
import { useSaveStatus } from '../parts/saveStatus'

/** backend 值域/平台过滤单源 = @shared/lib/mailBackend (禁止此处再写字面量表)。 */
type MailBackend = MailBackendKind

/** 读单个 managed-env 值, 不订阅整个 store (仿 FolderPicker/RemoteAccessTab)。 */
function useEnvValue(key: string): string {
  return useEnvStore((s) =>
    s.state.status === 'ready' ? (s.state.snapshot.values[key] ?? '') : ''
  )
}

/** Notion 未配置提示 (07-12 P3b 方案 C 状态显式化)。token 或邮件库 ID 空 → Notion
 *  镜像/项目周报/日历同步停用, 显式告知避免被误判成同步故障。仅 env store ready 后
 *  判定 (防加载态误闪)。NOTION_TOKEN 是 secret key: env:get 已设时回 '***'、未设回
 *  ''—— 空值判定不受脱敏影响。判据与后端 config.notion_enabled() 同口径 (双非空)。 */
function NotionDisabledNotice(): React.ReactElement | null {
  const { t } = useTranslation()
  const ready = useEnvStore((s) => s.state.status === 'ready')
  const token = useEnvValue('NOTION_TOKEN')
  const dbId = useEnvValue('EMAIL_DATABASE_ID')
  if (!ready || (token.trim() !== '' && dbId.trim() !== '')) return null
  return (
    <div
      role="status"
      className="flex items-start gap-2.5 rounded-lg border border-warn/30 bg-warn/10 px-3 py-2.5"
    >
      <AlertTriangle size={14} className="shrink-0 mt-0.5 text-warn" aria-hidden="true" />
      <p className="text-aux text-ink-fg-1 leading-relaxed">
        {t('settings.accounts.notion.disabledNotice', {
          defaultValue:
            'Notion 未配置：镜像同步 / 项目周报 / 日历同步已停用，邮件仅在本地同步（列表、搜索、AI 分类等本地功能不受影响）。填齐 Token 与邮件数据库 ID 并重启后启用。'
        })}
      </p>
    </div>
  )
}

/** davmail.folderSizeLimit 落地状态 — 这个设置**是否真的生效**的唯一诚实信号。
 *
 *  链路: .env DAVMAIL_FOLDER_SIZE_LIMIT → mail-sync 启动时写进
 *  `<DAVMAIL_ROOT>/config/davmail.properties` → **重启 DavMail 桥后**才被读取。
 *  DAVMAIL_ROOT 没配 (打包 .app 的默认解析会落进 site-packages) 时文件根本不存在,
 *  这个输入框就是不生效 —— 必须显式说出来, 不能让它看起来像保存成功了。
 *
 *  状态源 = sync_state davmail.folder_size_limit.*, 经 admin.davmailHealth 读
 *  (与 DavMailHealthCard 同 queryKey, 同页不重复请求)。后端没跑过同步 (老版本 /
 *  非 davmail 模式) → 字段为空 → 不渲染。 */
function FolderSizeLimitStatus({ managed = false }: { managed?: boolean }): React.ReactElement | null {
  const { t } = useTranslation()
  const api = useMailApi()
  const { data } = useQuery({
    queryKey: qk.admin.davmailHealth(),
    queryFn: () => api.admin.davmailHealth(),
    staleTime: 30_000,
    retry: false
  })

  const status = data?.folder_size_limit_status
  if (!status) return null

  const path = data?.folder_size_limit_path ?? ''
  const desired = data?.folder_size_limit_desired ?? 0
  const fileValue = data?.folder_size_limit_file_value

  const problem = status === 'file_missing' || status === 'error'
  let text: string
  if (status === 'file_missing') {
    text = t('settings.accounts.davmail.folderSizeLimit.status.fileMissing', {
      path,
      desired,
      defaultValue:
        '未找到 DavMail 配置文件，此设置当前不生效：{path}。请在 .env 配 DAVMAIL_ROOT 指向 DavMail 部署目录，或手动在 davmail.properties 里加一行 davmail.folderSizeLimit={desired}。'
    })
  } else if (status === 'error') {
    text = t('settings.accounts.davmail.folderSizeLimit.status.error', {
      path,
      defaultValue:
        '写入 DavMail 配置文件失败，此设置当前可能不生效：{path}（失败原因见后端日志）。'
    })
  } else if (status === 'updated') {
    text = managed
      ? t('settings.accounts.davmail.folderSizeLimit.status.updatedManaged', {
          path,
          desired,
          defaultValue:
            '已写入内置 DavMail 配置文件（{path} → davmail.folderSizeLimit={desired}）。重启上方「内置 DavMail」后生效。'
        })
      : t('settings.accounts.davmail.folderSizeLimit.status.updated', {
          path,
          desired,
          defaultValue:
            '已写入 DavMail 配置文件（{path} → davmail.folderSizeLimit={desired}）。DavMail 只在启动时读配置，重启 DavMail 桥（pm2 restart davmail-poc）后才生效。'
        })
  } else if (status === 'disabled') {
    text =
      fileValue === null || fileValue === undefined
        ? t('settings.accounts.davmail.folderSizeLimit.status.disabledUnset', {
            defaultValue:
              '已设为 0：MailAgent 不管理这一项，DavMail 配置文件里也没有设置它（大邮箱有停摆风险）。'
          })
        : t('settings.accounts.davmail.folderSizeLimit.status.disabled', {
            value: fileValue,
            defaultValue:
              '已设为 0：MailAgent 不管理这一项，DavMail 用配置文件里自己的值（当前 {value}）。'
          })
  } else {
    text = t('settings.accounts.davmail.folderSizeLimit.status.unchanged', {
      path,
      value: fileValue ?? desired,
      defaultValue: 'DavMail 配置文件里已是 {value} 封（{path}），无需改动。'
    })
  }

  return (
    <div className="px-[var(--settings-tile-px,1rem)] pb-[var(--settings-tile-py,0.875rem)] -mt-1">
      <div
        role="status"
        className={cn(
          'flex items-start gap-2 rounded-lg border px-2.5 py-2',
          problem ? 'border-warn/30 bg-warn/10' : 'border-ink-border bg-ink-2/50'
        )}
      >
        {problem ? (
          <AlertTriangle size={13} className="shrink-0 mt-0.5 text-warn" aria-hidden="true" />
        ) : (
          <Info size={13} className="shrink-0 mt-0.5 text-ink-fg-2" aria-hidden="true" />
        )}
        <p className={cn('text-aux leading-relaxed', problem ? 'text-ink-fg-1' : 'text-ink-fg-2')}>
          {text}
        </p>
      </div>
    </div>
  )
}

/** DavMail 登录状态 + 重新认证入口（task 10-28-davmail-self-reauth 主入口）。登录有效期
 *  由租户策略决定（默认 30 天），快到期时也可以在这里提前续。数据与 FolderSizeLimitStatus
 *  同一条 davmailHealth 查询。 */
function DavMailAuthRow(): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const openReauth = useDavMailReauthStore((s) => s.openDialog)
  const { data } = useQuery({
    queryKey: qk.admin.davmailHealth(),
    queryFn: () => api.admin.davmailHealth(),
    staleTime: 30_000,
    retry: false
  })
  const daysLeft = data?.auth_days_left ?? null
  const level = authExpiryLevel(daysLeft)

  return (
    <Row
      label={t('davmailReauth.entry.accountsLabel')}
      helper={
        // 数据没到之前不出到期行：先闪一句「未记录」再变成天数会让人误以为没记录。
        data ? (
          <span
            className={cn(
              level === 'critical' ? 'text-fail' : level === 'warning' ? 'text-warn' : undefined
            )}
            title={data.auth_expires_at ?? undefined}
          >
            {authExpiryLabel(t, daysLeft)}
          </span>
        ) : undefined
      }
    >
      <Button variant={level !== null ? 'default' : 'secondary'} size="sm" onClick={openReauth}>
        {t('davmailReauth.entry.button')}
      </Button>
    </Row>
  )
}

/** 邮件源 Section — SegmentedControl 切后端 + 条件渲染源字段面板。 */
function MailSourceSection(): React.ReactElement {
  const { t } = useTranslation()

  // Remote web (HttpApi) is read-only: env.set is notImplemented, so the source
  // toggle renders disabled. Mirror EnvField.tsx's VITE_BUILD_TARGET probe.
  const isWeb =
    (import.meta as unknown as { env?: { VITE_BUILD_TARGET?: string } }).env?.VITE_BUILD_TARGET ===
    'web'

  // 空值/平台不可用值 → 平台首选项 (mac=applescript 同 config.py 默认; win=outlook_com)。
  // 平台过滤单源 @shared/lib/mailBackend —— 防「win 上 .env 残留 applescript →
  // SegmentedControl 选中一个不存在的段」。useMemo 固定 platform (app 生命周期内
  // 不变的 window 全局读) —— 裸调会让 React Compiler 视 backend 为非纯派生, 拒绝
  // 保留下方 onSourceChange 的手写 memoization (react-hooks/preserve-manual-memoization)。
  const platform = React.useMemo(() => detectUiPlatform(), [])
  const rawBackend = useEnvValue('MAILAGENT_BACKEND')
  const backend: MailBackend = coerceMailBackendForPlatform(rawBackend, platform)

  // PoC 默认密钥开关: DAVMAIL_POC_MODE。后端 config.py 默认 False (未设 → 需真
  // cipher, 否则 BadPaddingException); 同面板的 DAVMAIL_POC_MODE toggle 用
  // EnvField isOn=storeValue==='true'||'1' (未设显 OFF)。三处必须一致: 未设 →
  // pocMode=false → cipher 字段显示。故只认显式 'true'/'1' 为开。
  const pocRaw = useEnvValue('DAVMAIL_POC_MODE')
  const pocMode = pocRaw === 'true' || pocRaw === '1'
  const userEmailVal = useEnvValue('USER_EMAIL')
  const davmailManagedRaw = useEnvValue('DAVMAIL_MANAGED')
  const davmailManaged = davmailManagedRaw === 'true' || davmailManagedRaw === '1'
  const [switchingExternal, setSwitchingExternal] = useState(false)
  const [sourceStatus, setSourceStatus] = useSaveStatus()

  const handleSwitchToExternalDavmail = useCallback(async (): Promise<void> => {
    setSwitchingExternal(true)
    try {
      settleEnvWrite(await applyEnvPatch({ DAVMAIL_MANAGED: 'false' }))
      offerUndo({
        title: t('settings.accounts.davmail.managed.switchToExternalOk'),
        undo: async () => settleEnvWrite(await applyEnvPatch({ DAVMAIL_MANAGED: 'true' }))
      })
    } catch (error) {
      toastFailure({
        title: t('settings.accounts.davmail.managed.switchToExternalFail'),
        error,
        t,
        detail: envErrorDetail(error, t)
      })
    } finally {
      setSwitchingExternal(false)
    }
  }, [t])

  const davmailLegacyCredFields = (
    <>
      <EnvField
        envKey="DAVMAIL_POC_MODE"
        control="toggle"
        label={t('settings.accounts.davmail.pocMode.label', {
          defaultValue: '使用 PoC 默认密钥'
        })}
        helper={t('settings.accounts.davmail.pocMode.helper', {
          defaultValue: '开启则用内置共享密钥（DAVMAIL_POC_MODE=true）；关闭需手填 cipher key。'
        })}
      />
      {!pocMode && (
        <EnvField
          envKey="DAVMAIL_POC_CIPHER_KEY"
          control="password"
          label={t('settings.accounts.davmail.cipherKey.label', {
            defaultValue: 'Cipher Key'
          })}
          helper={t('settings.accounts.davmail.cipherKey.helper', {
            defaultValue: 'DavMail OAuth cipher 密钥，写入 .env（不进系统钥匙串）。'
          })}
        />
      )}
    </>
  )

  const onSourceChange = useCallback(
    async (next: MailBackend): Promise<void> => {
      if (next === backend) return
      setSourceStatus('saving')
      try {
        settleEnvWrite(await applyEnvPatch({ MAILAGENT_BACKEND: next }))
        setSourceStatus('saved')
      } catch (error) {
        setSourceStatus('failed')
        toastFailure({
          title: t('settings.accounts.source.saveFail', { defaultValue: '切换邮件源失败' }),
          error,
          t,
          detail: envErrorDetail(error, t)
        })
      }
    },
    [backend, setSourceStatus, t]
  )

  return (
    <Section
      title={t('settings.accounts.source.title', { defaultValue: '邮件账户与连接' })}
      helper={t('settings.accounts.source.helper', {
        defaultValue:
          '选择 MailAgent 如何读写你的邮件。切换源或连接方式需重启后端生效。'
      })}
    >
      <div className="px-[var(--settings-tile-px,1rem)] py-[var(--settings-tile-py,0.875rem)]">
        <div className="flex items-center gap-3">
          <span className="text-aux font-medium text-ink-fg shrink-0">
            {t('settings.accounts.source.pickLabel', { defaultValue: '邮件源选择:' })}
          </span>
          <SegmentedControl<MailBackend>
            value={backend}
            onChange={(v) => void onSourceChange(v)}
            fluid
            tone="accent"
            ariaLabel={t('settings.accounts.source.ariaLabel', { defaultValue: '邮件源' })}
            options={availableBackendsForPlatform(platform).map((v) => ({
              value: v,
              label:
                v === 'applescript'
                  ? t('settings.accounts.source.applescript', { defaultValue: 'Mail.app' })
                  : v === 'davmail'
                    ? t('settings.accounts.source.davmail', { defaultValue: 'DavMail' })
                    : t('settings.accounts.source.outlookCom', {
                        defaultValue: 'Outlook（本机）'
                      })
            }))}
            className={isWeb ? 'pointer-events-none opacity-60' : undefined}
          />
          <SavedIndicator status={sourceStatus} />
        </div>
      </div>

      {backend === 'applescript' ? (
        <>
          <EnvField
            envKey="USER_EMAIL"
            control="text"
            label={t('settings.accounts.mail.userEmail.label')}
            helper={t('settings.accounts.mail.userEmail.helper')}
          />
          <EnvField
            envKey="MAIL_ACCOUNT_NAME"
            control="text"
            label={t('settings.accounts.mail.accountName.label')}
            helper={t('settings.accounts.mail.accountName.helper')}
          />
          <EnvField
            envKey="MAIL_INBOX_NAME"
            control="text"
            label={t('settings.accounts.mail.inboxName.label')}
            helper={t('settings.accounts.mail.inboxName.helper')}
          />
          <EnvField
            envKey="MAIL_SENT_NAME"
            control="text"
            label={t('settings.accounts.mail.sentName.label')}
            helper={t('settings.accounts.mail.sentName.helper')}
          />
        </>
      ) : backend === 'outlook_com' ? (
        <>
          {/* outlook_com（Windows 本机 Outlook COM）—— 近空面板：零连接配置，
              真正的 COM 探测在 Python backend probe_readiness，这里只留说明文案。 */}
          <EnvField
            envKey="USER_EMAIL"
            control="text"
            label={t('settings.accounts.outlookCom.userEmail.label', {
              defaultValue: '邮箱地址'
            })}
            helper={t('settings.accounts.outlookCom.userEmail.helper', {
              defaultValue: '你在本机 Outlook 中登录的邮箱账户（= USER_EMAIL）。'
            })}
          />
          <div className="px-[var(--settings-tile-px,1rem)] py-[var(--settings-tile-py,0.875rem)]">
            <p className="text-aux text-ink-fg-1 leading-relaxed">
              {t('settings.accounts.outlookCom.notice', {
                defaultValue:
                  '直接读写本机经典版 Outlook（classic Outlook），无需额外配置连接。前提：已安装并登录经典版 Outlook（新版 Outlook 不支持）；首次运行时 Outlook 会弹出「程序正在尝试访问」授权对话框，请选择允许并设置最长时长。同步期间需保持 Outlook 运行。'
              })}
            </p>
          </div>
        </>
      ) : (
        <>
          <EnvField
            envKey="USER_EMAIL"
            control="text"
            label={t('settings.accounts.davmail.userEmail.label', {
              defaultValue: 'IMAP/SMTP 登录名'
            })}
            helper={t('settings.accounts.davmail.userEmail.helper', {
              defaultValue: 'DavMail 用它作 IMAP/SMTP 登录名（= USER_EMAIL）'
            })}
          />
          <DavMailManagedCard userEmail={userEmailVal} />
          {davmailManaged ? (
            <AdvancedDisclosure
              label={t('settings.accounts.davmail.managed.switchToExternalTitle', {
                defaultValue: '改用外部自建 DavMail'
              })}
              helper={t('settings.accounts.davmail.managed.switchToExternalHelper', {
                defaultValue:
                  '内置托管模式已自动管理本机监听地址、端口与加密密钥；仅当你自行运维外部 DavMail 时才需要切换。'
              })}
            >
              <div className="flex flex-wrap items-center justify-between gap-3 px-[var(--settings-tile-px,1rem)] py-[var(--settings-tile-py,0.875rem)]">
                <span className="text-aux text-ink-fg-2">
                  {t('settings.accounts.davmail.managed.legacyCredentialsHelper')}
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={switchingExternal || isWeb}
                  onClick={() => void handleSwitchToExternalDavmail()}
                >
                  {t('settings.accounts.davmail.managed.switchToExternalAction', {
                    defaultValue: '切换为外部自建 DavMail'
                  })}
                </Button>
              </div>
            </AdvancedDisclosure>
          ) : (
            <>
              <DavMailAuthRow />
              {davmailLegacyCredFields}
              <AdvancedDisclosure
                label={t('settings.accounts.davmail.advanced.title', {
                  defaultValue: '外部 DavMail 连接（Host / 端口）'
                })}
                helper={t('settings.accounts.davmail.advanced.helper', {
                  defaultValue: '外部自建 DavMail 桥的 host 与端口；默认 127.0.0.1 / 1143 / 1025 / 1080。'
                })}
              >
                <EnvField
                  envKey="DAVMAIL_HOST"
                  control="text"
                  label={t('settings.accounts.davmail.host.label', { defaultValue: 'DavMail Host' })}
                  helper={t('settings.accounts.davmail.host.helper', {
                    defaultValue: 'davmail 桥监听地址，默认 127.0.0.1。'
                  })}
                  placeholder="127.0.0.1"
                />
                <EnvField
                  envKey="DAVMAIL_IMAP_PORT"
                  control="number"
                  format="port"
                  label={t('settings.accounts.davmail.imapPort.label', { defaultValue: 'IMAP 端口' })}
                  helper={t('settings.accounts.davmail.imapPort.helper', {
                    defaultValue: '默认 1143。'
                  })}
                  min={1}
                  max={65535}
                />
                <EnvField
                  envKey="DAVMAIL_SMTP_PORT"
                  control="number"
                  format="port"
                  label={t('settings.accounts.davmail.smtpPort.label', { defaultValue: 'SMTP 端口' })}
                  helper={t('settings.accounts.davmail.smtpPort.helper', {
                    defaultValue: '默认 1025。'
                  })}
                  min={1}
                  max={65535}
                />
                <EnvField
                  envKey="DAVMAIL_CALDAV_PORT"
                  control="number"
                  format="port"
                  label={t('settings.accounts.davmail.caldavPort.label', {
                    defaultValue: 'CalDAV 端口'
                  })}
                  helper={t('settings.accounts.davmail.caldavPort.helper', {
                    defaultValue: '日历同步用，默认 1080。'
                  })}
                  min={1}
                  max={65535}
                />
              </AdvancedDisclosure>
            </>
          )}
        </>
      )}
    </Section>
  )
}

/** 邮件同步与文件夹 Section — 自定义文件夹选择器、草稿/已读状态同步、文件夹上限与发件映射。 */
function MailSyncSection(): React.ReactElement | null {
  const { t } = useTranslation()
  const platform = React.useMemo(() => detectUiPlatform(), [])
  const rawBackend = useEnvValue('MAILAGENT_BACKEND')
  const backend: MailBackend = coerceMailBackendForPlatform(rawBackend, platform)
  const davmailManagedRaw = useEnvValue('DAVMAIL_MANAGED')
  const davmailManaged = davmailManagedRaw === 'true' || davmailManagedRaw === '1'

  if (backend === 'outlook_com') return null

  return (
    <Section
      title={t('settings.accounts.mailSync.title', { defaultValue: '邮件同步与文件夹' })}
      helper={t('settings.accounts.mailSync.helper', {
        defaultValue: '控制要同步的邮箱文件夹、草稿/已读状态以及单个文件夹曝光上限。'
      })}
    >
      {backend === 'applescript' ? (
        <EnvField
          envKey="SYNC_MAILBOXES"
          control="tag-list"
          label={t('settings.sync.mailboxes.label')}
          helper={t('settings.sync.mailboxes.helper')}
          placeholder={t('settings.sync.mailboxes.placeholder') ?? undefined}
        />
      ) : (
        <>
          <div className="px-[var(--settings-tile-px,1rem)] py-[var(--settings-tile-py,0.875rem)]">
            <div className="text-aux font-medium text-ink-fg">
              {t('settings.folder.section.title', { defaultValue: '自定义文件夹同步' })}
            </div>
            <div className="text-aux text-ink-fg-2 mt-0.5 mb-3 leading-relaxed">
              {t('settings.folder.section.helper', {
                defaultValue:
                  '选择要同步进 MailAgent 的文件夹；邮件将享受 AI 分类、Notion 同步、全文搜索等完整能力。默认一个不选。'
              })}
            </div>
            <FolderPicker />
          </div>
          <EnvField
            envKey="DRAFTS_SYNC_ENABLED"
            control="toggle"
            defaultOn
            label={t('settings.accounts.davmail.draftsSync.label', {
              defaultValue: '草稿箱同步'
            })}
            helper={t('settings.accounts.davmail.draftsSync.helper', {
              defaultValue: '把 Exchange 草稿箱同步进本地列表（仅本地，不进 Notion / AI / 飞书）。'
            })}
          />
          <EnvField
            envKey="MAILAGENT_INBOUND_READ_RECONCILE_ENABLED"
            control="toggle"
            label={t('settings.accounts.davmail.readReconcile.label', {
              defaultValue: '别处已读同步'
            })}
            helper={t('settings.accounts.davmail.readReconcile.helper', {
              defaultValue:
                '在 Outlook 或网页版 Outlook 里把邮件标为已读后，本地收件箱的未读数会跟着更新（仅收件箱，仅「未读→已读」单向，不影响已读→未读或旗标）。每 5 分钟检查一次，默认关闭。'
            })}
          />
          <EnvField
            envKey="DAVMAIL_FOLDER_SIZE_LIMIT"
            control="number"
            label={t('settings.accounts.davmail.folderSizeLimit.label', {
              defaultValue: 'IMAP 文件夹视图上限（封）'
            })}
            helper={t('settings.accounts.davmail.folderSizeLimit.helper', {
              defaultValue:
                '只让 DavMail 在 IMAP 里暴露每个文件夹最近 N 封邮件。大邮箱（超过 1 万封）不限制时，每次同步都要让 DavMail 经 EWS 把整个文件夹枚举一遍——慢到超时，整条同步链停摆。代价：窗口外更早的邮件在 IMAP 层不可见（已同步到本地的历史邮件不受影响，只影响增量同步和标记/归档等写操作能触达的范围）。默认 500；填 0 表示不由 MailAgent 管理这一项。'
            })}
            min={0}
            max={100000}
          />
          <FolderSizeLimitStatus managed={davmailManaged} />
          <AdvancedDisclosure
            label={t('settings.accounts.davmail.mailSyncMore.title', {
              defaultValue: '更多文件夹与发件设置'
            })}
            helper={t('settings.accounts.davmail.mailSyncMore.helper', {
              defaultValue: '调整核心监听邮箱、首次同步窗口与发件/草稿文件夹名称映射。'
            })}
          >
            <EnvField
              envKey="SYNC_MAILBOXES"
              control="tag-list"
              label={t('settings.sync.mailboxes.label')}
              helper={t('settings.sync.mailboxes.helper')}
              placeholder={t('settings.sync.mailboxes.placeholder') ?? undefined}
            />
            <EnvField
              envKey="FOLDER_SYNC_PAST_DAYS"
              control="number"
              label={t('settings.folder.window.pastDays.label', {
                defaultValue: '首次同步窗口（天）'
              })}
              helper={t('settings.folder.window.pastDays.helper', {
                defaultValue: '只拉最近 N 天；越大首次越慢、占空间越多。'
              })}
              min={1}
              max={3650}
            />
            <EnvField
              envKey="FOLDER_SYNC_MAX_MESSAGES"
              control="number"
              label={t('settings.folder.window.maxMessages.label', {
                defaultValue: '单文件夹上限（封）'
              })}
              helper={t('settings.folder.window.maxMessages.helper', {
                defaultValue: '防极端大邮箱；超出按时间降序截断。'
              })}
              min={100}
              max={50000}
            />
            <EnvField
              envKey="DAVMAIL_ARCHIVE_SENT"
              control="toggle"
              label={t('settings.accounts.davmail.archiveSent.label', {
                defaultValue: '发送后归档到已发送'
              })}
              helper={t('settings.accounts.davmail.archiveSent.helper', {
                defaultValue: '开启后通过 SMTP 发出的邮件会写入已发送文件夹。'
              })}
            />
            <EnvField
              envKey="DAVMAIL_DRAFTS_FOLDER"
              control="text"
              label={t('settings.accounts.davmail.draftsFolder.label', {
                defaultValue: '草稿箱文件夹名'
              })}
              helper={t('settings.accounts.davmail.draftsFolder.helper', {
                defaultValue: '留空自动探测；仅服务器草稿箱名非标准时才需手填。'
              })}
            />
            <EnvField
              envKey="DAVMAIL_SENT_FOLDER"
              control="text"
              label={t('settings.accounts.davmail.sentFolder.label', {
                defaultValue: '已发送文件夹名'
              })}
              helper={t('settings.accounts.davmail.sentFolder.helper', {
                defaultValue: '留空自动探测；仅在「发送后归档」开启且服务器名非标准时才需手填。'
              })}
            />
          </AdvancedDisclosure>
        </>
      )}
    </Section>
  )
}

/** 日历同步 Section — 按 backend 条件渲染（从 SyncTab 迁来，归账户）。
 *  applescript 走本机 Calendar.app（AppleScript / EventKit）；davmail 走 CalDAV
 *  （把 Exchange 日历拉进本地）。
 *  🔴 Windows 恒不渲染（owner 2026-08-13 拍板：日历整体出范围，不论 backend）。 */
function CalendarSyncSection(): React.ReactElement | null {
  const { t } = useTranslation()
  const platform = detectUiPlatform()
  const rawBackend = useEnvValue('MAILAGENT_BACKEND')
  const backend: MailBackend = coerceMailBackendForPlatform(rawBackend, platform)
  const davmailManagedRaw = useEnvValue('DAVMAIL_MANAGED')
  const davmailManaged = davmailManagedRaw === 'true' || davmailManagedRaw === '1'
  if (!calendarUiEnabled(platform)) return null
  return (
    <Section
      title={t('settings.sync.calendar.title', { defaultValue: '日历同步' })}
      helper={
        backend === 'davmail'
          ? davmailManaged
            ? t('settings.accounts.calendar.helperDavmailManaged', {
                defaultValue: 'DavMail 经内置托管 CalDAV 自动把 Exchange 日历同步进本地。'
              })
            : t('settings.accounts.calendar.helperDavmail', {
                defaultValue:
                  'DavMail 经 CalDAV 把 Exchange 日历同步进本地（端口见上方「外部 DavMail 连接 · CalDAV 端口」）。'
              })
          : t('settings.accounts.calendar.helperApplescript', {
              defaultValue: 'Mail.app 经 AppleScript / EventKit 读取本机 Calendar.app。'
            })
      }
    >
      {backend === 'applescript' ? (
        <>
          <EnvField
            envKey="CALENDAR_SYNC_MODE"
            control="select"
            label={t('settings.sync.calendar.syncMode.label')}
            helper={t('settings.sync.calendar.syncMode.helper')}
            options={[
              { value: 'applescript', label: 'AppleScript' },
              { value: 'eventkit', label: 'EventKit' }
            ]}
          />
          <EnvField
            envKey="CALENDAR_PAST_DAYS"
            control="number"
            label={t('settings.sync.calendar.pastDays.label')}
            helper={t('settings.sync.calendar.pastDays.helper')}
            min={0}
            max={365}
          />
          <EnvField
            envKey="CALENDAR_FUTURE_DAYS"
            control="number"
            label={t('settings.sync.calendar.futureDays.label')}
            helper={t('settings.sync.calendar.futureDays.helper')}
            min={0}
            max={365}
          />
        </>
      ) : (
        <>
          <EnvField
            envKey="CALENDAR_CALDAV_SYNC_ENABLED"
            control="toggle"
            label={t('settings.accounts.calendar.caldav.enabled.label', {
              defaultValue: '启用 CalDAV 日历同步'
            })}
            helper={t('settings.accounts.calendar.caldav.enabled.helper', {
              defaultValue: '开启后从 DavMail CalDAV 周期性拉取 Exchange 日历进本地。'
            })}
          />
          <EnvField
            envKey="CALENDAR_CALDAV_SYNC_POLL_INTERVAL_SEC"
            control="number"
            label={t('settings.accounts.calendar.caldav.poll.label', {
              defaultValue: '轮询间隔（秒）'
            })}
            helper={t('settings.accounts.calendar.caldav.poll.helper', {
              defaultValue: '每隔多少秒检查一次日历变化，默认 60。'
            })}
            min={10}
            max={3600}
          />
          <EnvField
            envKey="CALENDAR_CALDAV_SYNC_WINDOW_PAST_DAYS"
            control="number"
            label={t('settings.accounts.calendar.caldav.pastDays.label', {
              defaultValue: '过去多少天'
            })}
            helper={t('settings.accounts.calendar.caldav.pastDays.helper', {
              defaultValue: '回溯历史事件窗口，默认 30。'
            })}
            min={0}
            max={3650}
          />
          <EnvField
            envKey="CALENDAR_CALDAV_SYNC_WINDOW_FUTURE_DAYS"
            control="number"
            label={t('settings.accounts.calendar.caldav.futureDays.label', {
              defaultValue: '未来多少天'
            })}
            helper={t('settings.accounts.calendar.caldav.futureDays.helper', {
              defaultValue: '向前扩展窗口，默认 180。'
            })}
            min={0}
            max={3650}
          />
          {/* Lane 2 #4 — 会前提醒提前量。纯偏好、零风险; 提醒挂 CalendarSyncWorker
              (davmail CalDAV 路径), 故只在 davmail 分支渲染; 无岛时静默不提醒。 */}
          <EnvField
            envKey="CALENDAR_REMINDER_LEAD_MINUTES"
            control="number"
            label={t('settings.accounts.calendar.reminderLead.label', {
              defaultValue: '会前提醒提前量（分钟）'
            })}
            helper={t('settings.accounts.calendar.reminderLead.helper', {
              defaultValue:
                '日程开始前多少分钟在灵动岛弹提醒卡，默认 10。需启用上方 CalDAV 日历同步和灵动岛；同一场会议只提醒一次。'
            })}
            min={0}
            max={720}
            placeholder="10"
          />
        </>
      )}
    </Section>
  )
}

/** 清空签名后的「撤销」。放在组件外：离开再回来后，提示还在屏幕上，撤销要让新的编辑框也恢复，
 *  写了新签名也要能收掉它。 */
const signatureUndo: { toastId: number | null; reload: () => void } = {
  toastId: null,
  reload: () => {}
}

/** 签名编辑框 — settings.signature (HTML/纯文本)。失焦或 ⌘↩ 保存, Esc 还原; 空串存 null。 */
function SignatureSection(): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const isWeb = isWebBuild()
  // 已保存的签名；null = 还没读到（加载中或读取失败），这时不能编辑。
  const [saved, setSaved] = useState<string | null>(null)
  const [value, setValue] = useState('')
  const [loadFailed, setLoadFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [status, setStatus] = useSaveStatus()

  useEffect(() => {
    signatureUndo.reload = () => setAttempt((n) => n + 1)
    return () => {
      signatureUndo.reload = () => {}
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    api.settings.get().then(
      (s) => {
        if (cancelled) return
        setSaved(s.signature ?? '')
        setValue(s.signature ?? '')
        setLoadFailed(false)
      },
      () => {
        if (!cancelled) setLoadFailed(true)
      }
    )
    return () => {
      cancelled = true
    }
  }, [api, attempt])

  async function save(): Promise<void> {
    if (saved === null || isWeb || status === 'saving' || value === saved) return
    const next = value.trim()
    if (next === saved) {
      setValue(saved)
      return
    }
    setStatus('saving')
    try {
      const updated = await api.settings.set({ signature: next === '' ? null : next })
      setSaved(updated.signature ?? '')
      setValue(updated.signature ?? '')
      setStatus('saved')
      if (signatureUndo.toastId !== null) useToastStore.getState().dismiss(signatureUndo.toastId)
      signatureUndo.toastId =
        next === ''
          ? offerUndo({
              title: t('settings.accounts.signature.cleared'),
              undo: () => api.settings.set({ signature: saved }),
              onUndone: () => signatureUndo.reload()
            })
          : null
    } catch (error) {
      setStatus('failed')
      toastFailure({ title: t('settings.accounts.signature.saveFail'), error, t })
    }
  }

  return (
    <Section
      title={t('settings.accounts.signature.title', { defaultValue: '邮件签名' })}
      meta={<SavedIndicator status={status} />}
      helper={t('settings.accounts.signature.helper', {
        defaultValue: '撰写邮件时点工具栏「签名」按钮，在光标处插入。支持纯文本或 HTML。'
      })}
    >
      <textarea
        value={value}
        disabled={saved === null}
        readOnly={isWeb || status === 'saving'}
        onChange={(e) => {
          setValue(e.target.value)
          setStatus('idle')
        }}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault()
            void save()
          } else if (e.key === 'Escape' && saved !== null && value !== saved) {
            e.preventDefault()
            setValue(saved)
            setStatus('idle')
          }
        }}
        rows={5}
        placeholder={
          saved === null
            ? undefined
            : t('settings.accounts.signature.placeholder', {
                defaultValue: '例如：\n<用户姓名>\n<公司或团队名称>'
              })
        }
        aria-label={t('settings.accounts.signature.title', { defaultValue: '邮件签名' })}
        className="w-full rounded-lg border border-ink-border bg-ink-2/60 px-3 py-2.5 text-aux text-ink-fg placeholder:text-ink-fg-3 leading-relaxed resize-y outline-none transition-colors duration-fast focus:border-coral/40 scrollbar-thin disabled:opacity-60"
      />
      {loadFailed ? (
        <div role="alert" className="flex items-center justify-between gap-3 px-3 py-2">
          <span className="text-aux text-fail">{t('settings.accounts.signature.loadFailed')}</span>
          <Button variant="ghost" size="sm" onClick={() => setAttempt((n) => n + 1)}>
            {t('settings.accounts.signature.retry')}
          </Button>
        </div>
      ) : (
        <p className="px-3 py-2 text-aux text-ink-fg-2">
          {isWeb
            ? t('settings.accounts.signature.readonly')
            : t('settings.accounts.signature.saveHint', { keys: formatShortcut('⌘↩') })}
        </p>
      )}
    </Section>
  )
}

/** Notion 集成 Section —— OAuth 入口（flag-on 且在 Electron 里）+ 手填三键。
 *
 *  task 08-20：手填路径**一行不改**地保留（internal integration 用户 / 高级用户
 *  fallback），只是在 OAuth 可用时收进「手动填写」折叠区。flag-off 或远程 web
 *  构建（无 IPC，起不了 loopback）→ 维持现状：三个字段平铺，无折叠、无按钮。 */
function NotionSection(): React.ReactElement {
  const { t } = useTranslation()
  // hooks 无条件调用（flag 是数据不是条件）—— 同 StandingDocsSection 的姿态。
  const { data: flagEnabled } = useQuery<boolean>({
    queryKey: qk.chat.config('notionOauthEnabled'),
    queryFn: fetchNotionOauthEnabled,
    staleTime: 30_000,
    retry: false
  })
  // default-ON flag：查询在途 (undefined) 先不渲染入口，落定 false 才永久隐藏。
  // notionOauthAvailable(): 远程 web 没有 IPC 桥，渲染一个点了必然报错的按钮更糟。
  const oauthUi = flagEnabled === true && notionOauthAvailable()

  const manualFields = (
    <>
      <EnvField
        envKey="NOTION_TOKEN"
        control="password"
        label={t('settings.accounts.notion.token.label')}
        helper={t('settings.accounts.notion.token.helper')}
        placeholder={t('settings.accounts.notion.token.placeholder') ?? undefined}
      />
      <EnvField
        envKey="EMAIL_DATABASE_ID"
        control="text"
        label={t('settings.accounts.notion.databaseId.label')}
        helper={t('settings.accounts.notion.databaseId.helper')}
      />
      {/* Windows 日历整体出范围（2026-08-13 拍板）→ 日历库 ID 字段一并隐藏 */}
      {calendarUiEnabled(detectUiPlatform()) && (
        <EnvField
          envKey="CALENDAR_DATABASE_ID"
          control="text"
          label={t('settings.accounts.notion.calendarDatabaseId.label')}
          helper={t('settings.accounts.notion.calendarDatabaseId.helper')}
        />
      )}
    </>
  )

  return (
    <Section title={t('settings.accounts.notion.title')}>
      <NotionDisabledNotice />
      {oauthUi ? (
        <>
          <NotionConnection />
          <AdvancedDisclosure
            label={t('settings.accounts.notion.manual.title', {
              defaultValue: '手动填写 Token 与数据库 ID'
            })}
            helper={t('settings.accounts.notion.manual.helper', {
              defaultValue: '自建 internal integration 或需要指定其它数据库时用。'
            })}
          >
            {manualFields}
          </AdvancedDisclosure>
        </>
      ) : (
        manualFields
      )}
    </Section>
  )
}

export interface AccountsTabProps {
  /** 由 SettingsShell 传入的同步窗口/历史/节拍区块（直接测试 <AccountsTab /> 时省略）。 */
  syncSlot?: React.ReactNode
}

export function AccountsTab({ syncSlot }: AccountsTabProps = {}): React.ReactElement {
  const { t } = useTranslation()

  return (
    <>
      <PageHeader
        eyebrow={t('settings.accounts.page.eyebrow', { defaultValue: 'ACCOUNTS & SYNC' })}
        title={t('settings.accounts.page.title', { defaultValue: '账户与同步' })}
        description={t('settings.accounts.page.intro', {
          defaultValue: '邮件账户连接、同步范围与频率、日历及外部集成。'
        })}
      />
      <MailSourceSection />

      <div id={SETTINGS_ANCHORS.signature} className={AI_TAB_ANCHOR_SCROLL_MT}>
        <SignatureSection />
      </div>

      <MailSyncSection />

      {syncSlot}

      <CalendarSyncSection />

      <div id={SETTINGS_ANCHORS.notion} className={AI_TAB_ANCHOR_SCROLL_MT}>
        <NotionSection />
      </div>
    </>
  )
}
