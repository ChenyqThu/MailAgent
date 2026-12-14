// Onboarding steps: Welcome, and the environment check that runs after the mail source is chosen.

import { useEffect, useRef, useState } from 'react'

import { detectUiPlatform, type UiPlatform } from '@shared/lib/mailBackend'

import { Banner, Icon, WizFooter, type IconName } from '../components'
import * as ipc from '../ipc'
import type { BackendKind, CheckEnvResult, Status } from '../ipc'

/* ─── Step 0 · Welcome ─────────────────────────────────────────────────────── */
export interface StepWelcomeProps {
  onNext: () => void
  onLegacy: () => void
  legacyFound: boolean
  /** 已有配置里还缺的必填项（环境变量名）。 */
  missing?: string[]
  eyebrow: string
}

/** 必填项在「连接 Notion 与邮箱」那一步里的名称。 */
const REQUIRED_FIELD_LABEL: Record<string, string> = { USER_EMAIL: '用户邮箱' }

export function StepWelcome({
  onNext,
  onLegacy,
  legacyFound,
  missing = [],
  eyebrow
}: StepWelcomeProps): React.JSX.Element {
  const features: { ic: IconName; t: string; d: string }[] = [
    { ic: 'mail', t: '实时同步', d: '新邮件实时收到本机，也可以写入 Notion 数据库' },
    { ic: 'spark', t: 'AI 分类', d: '优先级 · 待办 · 起草回复' },
    { ic: 'lock', t: '本地优先', d: '邮件保存在这台电脑上' }
  ]
  return (
    <>
      <div className="wiz-body scrollbar-thin step-enter">
        <div className="flex flex-col items-center text-center pt-3">
          <span
            className="grid place-items-center w-16 h-16 rounded-2xl mb-5"
            style={{
              background: 'rgb(var(--c-accent)/0.12)',
              border: '1px solid rgb(var(--c-accent)/0.3)',
              color: 'rgb(var(--c-accent))'
            }}
          >
            <Icon name="spark" size={30} fill />
          </span>
          <div className="eyebrow">{eyebrow}</div>
          <h1 className="wiz-h1">欢迎使用 MailAgent</h1>
          <p className="wiz-lede" style={{ textAlign: 'center' }}>
            把邮件收到这台电脑上，可以写入 Notion，并用 AI 帮你分类、起草回复。接下来约 5
            分钟完成设置。
          </p>
        </div>

        <div className="grid grid-cols-3 gap-3 mt-8">
          {features.map((c) => (
            <div key={c.t} className="ds-card" style={{ padding: '14px 13px' }}>
              <span className="text-ink-fg-1" style={{ color: 'rgb(var(--c-accent))' }}>
                <Icon name={c.ic} size={18} fill={c.ic === 'spark'} />
              </span>
              <div className="text-[14px] font-semibold text-ink-fg mt-2.5">{c.t}</div>
              <div className="text-[12px] text-ink-fg-2 mt-1 leading-snug">{c.d}</div>
            </div>
          ))}
        </div>

        <div className="mt-5">
          <Banner kind="info" icon="folder">
            数据保存在这台电脑上。只有你连接 Notion 或 AI 模型服务之后，相关邮件内容才会发给它们。
          </Banner>
        </div>
        {missing.length > 0 && (
          <div className="mt-3">
            <Banner kind="info">
              已有的设置里还缺：{missing.map((k) => REQUIRED_FIELD_LABEL[k] ?? k).join('、')}
              。请在「连接 Notion 与邮箱」那一步补上。邮件源、同步邮箱和功能也会按这次的选择重新保存。
            </Banner>
          </div>
        )}
      </div>
      <WizFooter
        onNext={onNext}
        nextLabel="开始设置"
        left={
          legacyFound ? (
            <button
              type="button"
              className="btn-link ml-2 inline-flex items-center gap-1.5 whitespace-nowrap"
              onClick={onLegacy}
            >
              <Icon name="folder" size={13} /> 我已有旧版数据，从旧目录导入
            </button>
          ) : null
        }
      />
    </>
  )
}

/* ─── Environment check (after the mail source is chosen) ──────────────────── */
interface FdaCheckDef {
  key: keyof CheckEnvResult
  label: string
  detail: string
  /** system 没通过会挡住「下一步」；perm 是需要用户去授权的项；app 是收信要用的应用。 */
  kind: 'system' | 'perm' | 'app'
}

/** 这台电脑、这个邮件源要检查哪些项。与主进程 extraEnvChecks 的规则一致：完全磁盘访问和
 *  自动化只在用 Mail.app 收信时需要，经典版 Outlook 只在 Windows 上用 Outlook 收信时需要。 */
function envChecks(platform: UiPlatform, backend: BackendKind): FdaCheckDef[] {
  const isWin = platform === 'win32'
  const checks: FdaCheckDef[] = [
    isWin
      ? { key: 'os', label: 'Windows 版本', detail: '需要 Windows 10 或更高版本', kind: 'system' }
      : { key: 'os', label: 'macOS 版本', detail: '需要 macOS 12 或更高版本', kind: 'system' },
    {
      key: 'pythonRuntime',
      label: '运行组件',
      detail: 'MailAgent 自带的运行组件已安装',
      kind: 'system'
    },
    {
      key: 'dataWritable',
      label: '数据文件夹可写入',
      detail: '用来保存邮件和设置',
      kind: 'system'
    }
  ]
  if (!isWin && backend === 'applescript') {
    checks.push(
      { key: 'fda', label: '完全磁盘访问', detail: '用来读取 Mail.app 里的邮件', kind: 'perm' },
      {
        key: 'automation',
        label: '自动化 · 控制 Mail.app',
        detail: '第一次需要操作 Mail.app 时，系统会弹窗询问，选择「好」即可',
        kind: 'perm'
      }
    )
  }
  if (isWin && backend === 'outlook_com') {
    checks.push({
      key: 'outlook',
      label: '经典版 Outlook',
      detail: '用 Outlook 收信需要经典版 Outlook，新版 Outlook 不支持',
      kind: 'app'
    })
  }
  return checks
}

/** 'unchecked' = 这次检测没完成（超时或调用失败），不代表这一项有问题。 */
type CheckState = Status | 'pending' | 'unchecked'

export interface StepFdaProps {
  /** 上一步选的邮件源，决定要检查哪些项。 */
  backend: BackendKind
  onNext: () => void
  onBack: () => void
  /** 离开这一步时记下：是不是没有「完全磁盘访问」权限就继续了。 */
  setFdaSkipped: (skipped: boolean) => void
  eyebrow: string
}

export function StepFDA({
  backend,
  onNext,
  onBack,
  setFdaSkipped,
  eyebrow
}: StepFdaProps): React.JSX.Element {
  const [checks] = useState(() => envChecks(detectUiPlatform(), backend))
  const allChecks = (state: CheckState): Record<string, CheckState> =>
    Object.fromEntries(checks.map((c) => [c.key, state]))
  const [results, setResults] = useState<Record<string, CheckState>>({})
  const [scanning, setScanning] = useState(true)
  const [scanIssue, setScanIssue] = useState<'timeout' | 'error' | null>(null)
  const alive = useRef(true)
  const scanTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 每次检测一个编号：重新检测之后，上一次的迟到结果不再覆盖新的。
  const scanId = useRef(0)

  const runScan = (): void => {
    const id = ++scanId.current
    const current = (): boolean => alive.current && id === scanId.current
    setScanning(true)
    setScanIssue(null)
    setResults(allChecks('pending'))
    const giveUp = (issue: 'timeout' | 'error'): void => {
      if (!current()) return
      setResults(allChecks('unchecked'))
      setScanIssue(issue)
      setScanning(false)
    }
    if (scanTimer.current) clearTimeout(scanTimer.current)
    // checkEnv 可能一直不返回：8 秒后放行，不把人钉在「检测中」。
    scanTimer.current = setTimeout(() => giveUp('timeout'), 8000)
    const clearScanTimer = (): void => {
      if (!current() || !scanTimer.current) return
      clearTimeout(scanTimer.current)
      scanTimer.current = null
    }
    void ipc
      .checkEnv(backend)
      .then((r) => {
        if (!current()) return
        // Map real result; any missing key degrades to 'warn' (non-blocking).
        const next: Record<string, CheckState> = {}
        for (const c of checks) {
          const v = r?.[c.key]
          next[c.key] = v === 'pass' || v === 'fail' || v === 'warn' ? v : 'warn'
        }
        setResults(next)
        setScanIssue(null)
        setScanning(false)
      })
      .catch(() => giveUp('error'))
      .finally(clearScanTimer)
  }

  useEffect(() => {
    alive.current = true
    // runScan() sets 'pending'/scanning synchronously then resolves via IPC; the
    // initial render already shows scanning=true, so the sync setState here is
    // intentional (kick off the first scan on mount).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    runScan()
    return () => {
      alive.current = false
      if (scanTimer.current) {
        clearTimeout(scanTimer.current)
        scanTimer.current = null
      }
    }
    // 只在进入这一步时检测一次。邮件源要回上一步才能改，回来时这一步重新挂载。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const openSettings = (): void => {
    void ipc.openPrivacyPane('AllFiles').catch(() => undefined)
  }

  const r = results
  const allDone = checks.every((c) => r[c.key] && r[c.key] !== 'pending') && !scanning
  // systemBlocked only when os/pythonRuntime/dataWritable == fail (automation 'warn' is never blocking).
  const systemBlocked = checks.some((c) => c.kind === 'system' && r[c.key] === 'fail')
  const hasPerms = checks.some((c) => c.kind === 'perm')
  const fdaMissing = hasPerms && (r.fda === 'fail' || r.fda === 'warn')
  const checksOutlook = checks.some((c) => c.key === 'outlook')
  const outlookCheck = checksOutlook ? r.outlook : undefined
  const canProceed = allDone && !systemBlocked
  // 自动化恒为 warn（没法提前探测），不算没通过。
  const allPassed = checks.every((c) => c.key === 'automation' || r[c.key] === 'pass')
  const proceed = (): void => {
    setFdaSkipped(fdaMissing)
    onNext()
  }

  const iconFor = (st: CheckState): React.JSX.Element =>
    st === 'pass' ? (
      <Icon name="check" size={13} sw={3} style={{ color: 'rgb(var(--c-ok))' }} />
    ) : st === 'fail' ? (
      <Icon name="x" size={13} sw={3} style={{ color: 'rgb(var(--c-fail))' }} />
    ) : st === 'warn' ? (
      <Icon name="alert" size={13} style={{ color: 'rgb(var(--c-warn))' }} />
    ) : st === 'unchecked' ? (
      <Icon name="clock" size={13} style={{ color: 'rgb(var(--ink-fg-2))' }} />
    ) : (
      <Icon name="refresh" size={13} cls="spin" style={{ color: 'rgb(var(--ink-fg-2))' }} />
    )
  const boxClass = (st: CheckState): string =>
    st === 'pass'
      ? 'chk-pass'
      : st === 'fail'
        ? 'chk-fail'
        : st === 'warn'
          ? 'chk-warn'
          : 'chk-pending'

  return (
    <>
      <div className="wiz-body scrollbar-thin step-enter">
        <div className="eyebrow">{eyebrow}</div>
        <h1 className="wiz-h1">检查运行环境</h1>
        <p className="wiz-lede">
          {hasPerms
            ? '检查系统环境和需要的权限。用 Mail.app 收信需要「完全磁盘访问」权限。'
            : checksOutlook
              ? '检查系统环境，并确认这台电脑装有经典版 Outlook。'
              : '检查系统环境。'}
        </p>

        <div className="flex flex-col gap-2 mt-6">
          {checks.map((c) => {
            const st = r[c.key] ?? 'pending'
            return (
              <div key={c.key} className="chk-row">
                <span className={`chk-icon ${boxClass(st)}`}>{iconFor(st)}</span>
                <div className="min-w-0 flex-1">
                  <div className="text-[14px] text-ink-fg flex items-center gap-2">
                    {c.label}
                    {c.kind === 'perm' && <span className="pill pill-muted">需授权</span>}
                    {st === 'unchecked' && <span className="pill pill-muted">未完成检测</span>}
                  </div>
                  <div className="text-[12px] text-ink-fg-2 mt-0.5">{c.detail}</div>
                </div>
                {fdaMissing && c.key === 'fda' && (
                  <button
                    type="button"
                    className="btn-sec"
                    style={{ padding: '5px 10px', fontSize: 13 }}
                    onClick={openSettings}
                  >
                    <Icon name="external" size={13} /> 打开系统设置
                  </button>
                )}
              </div>
            )
          })}
        </div>

        {systemBlocked && allDone && (
          <div className="mt-5">
            <Banner kind="fail" icon="alert">
              <div className="font-semibold text-[13px] mb-1">系统环境检查没有通过</div>
              <span>
                上面标红的项目有问题，同步可能无法启动。处理后点「重新检测」；也可以先点「跳过并继续」，但同步可能启动不了。
              </span>
            </Banner>
          </div>
        )}
        {scanIssue !== null && (
          <div className="mt-5">
            <Banner kind="warn" icon="clock">
              {scanIssue === 'timeout'
                ? '检测超时：8 秒内没有完成环境检测。可以重新检测，也可以先继续。'
                : '没能完成环境检测。可以重新检测，也可以先继续。'}
            </Banner>
          </div>
        )}
        {!systemBlocked && fdaMissing && allDone && (
          <div className="mt-5">
            <Banner kind="warn">
              <div className="font-semibold text-[13px] mb-1">还没有「完全磁盘访问」权限</div>
              <span>
                点「打开系统设置」，在「隐私与安全性 → 完全磁盘访问」里打开
                MailAgent，再回来点「重新检测」。也可以先跳过，但在授权之前读不到 Mail.app
                里的邮件。
              </span>
            </Banner>
          </div>
        )}
        {allDone && outlookCheck === 'fail' && (
          <div className="mt-5">
            <Banner kind="warn">
              <div className="font-semibold text-[13px] mb-1">没有找到经典版 Outlook</div>
              <span>
                用 Outlook 收信需要经典版 Outlook，新版 Outlook
                不支持。装好经典版后点「重新检测」；也可以返回上一步改用 DavMail。
              </span>
            </Banner>
          </div>
        )}
        {allDone && outlookCheck === 'warn' && (
          <div className="mt-5">
            <Banner kind="warn">
              没能确认这台电脑是否装有经典版
              Outlook。可以先继续；如果之后同步启动不了，请确认装的是经典版 Outlook。
            </Banner>
          </div>
        )}
        {canProceed && allPassed && (
          <div className="mt-5">
            <Banner kind="info" icon="check">
              环境检查通过，可以继续。
            </Banner>
          </div>
        )}
      </div>
      <WizFooter
        onBack={onBack}
        secondary={
          // 系统检查没通过时主按钮不可用，这是唯一的出口。
          allDone && systemBlocked ? (
            <button type="button" className="btn-link" onClick={proceed}>
              跳过并继续
            </button>
          ) : null
        }
        left={
          allDone ? (
            <button type="button" className="btn-link ml-3" onClick={runScan}>
              <Icon name="refresh" size={13} /> 重新检测
            </button>
          ) : null
        }
        onNext={proceed}
        nextDisabled={!canProceed}
        busy={scanning}
        nextLabel={canProceed && fdaMissing ? '先跳过，稍后授权' : '下一步'}
      />
    </>
  )
}
