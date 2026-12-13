// Onboarding branch scenarios — ported from docs/packaging/onboarding/scenarios.jsx
// to production TSX, wired to the real onboarding:* IPC.
//
//   - LegacyFlow:  detect → backup/copy (legacyInherit) → migrate (legacyMigrate)
//                  → verify (legacyVerify) → backfill (informational) → complete.
//                  Only supports the SAFE COPY path (the demo's in-place
//                  "就地继承（指向旧路径）" button is removed). Verify failure →
//                  RollbackScreen (legacyRollback).
//   - HalfFlow:    bootBackend() then reload to app.
//   - DBCorruptScreen / RollbackScreen: diagnostic screens.
//
// InboxMock is dropped — the real app loads on completion instead.

import { useEffect, useRef, useState } from 'react'

import { Banner, Icon, ProgressBar, type IconName } from './components'
import { errorMessage } from '@shared/lib/ipcErrors'
import * as ipc from './ipc'
import type { CompleteConfig, DetectLegacyResult, VerifyCheck } from './ipc'

/* ─── LEGACY migration flow (safe-copy state machine) ──────────────────────── */
type LegacyPhase = 'detect' | 'copy' | 'migrate' | 'verify' | 'backfill'

export interface LegacyFlowProps {
  detect: DetectLegacyResult | null
  /** assembled config from the NEW wizard, if the user also filled it; else handler
   *  reuses the old .env when hasConfig. */
  cfg?: CompleteConfig
  /** main reloads the window into the app on success */
  onComplete: () => void
  onRollback: () => void
  /** 回到新用户向导；旧版设置不全时要先在那里填写。 */
  onBack: () => void
}

// command 以后端 `mailagent backfill` 实际提供的子命令为准；没有对应命令的项写 null，界面如实说明。
const BACKFILL_TASKS: { name: string; sub: string; command: string | null }[] = [
  {
    name: '邮件正文和附件',
    sub: '约 1.5 到 2 小时，从 Mail.app 读取，运行时会拖慢收信',
    command: 'mailagent backfill body --all'
  },
  {
    name: '收件人、抄送和发件人',
    sub: '约 15 到 25 分钟，从 Notion 读取',
    command: 'mailagent backfill metadata --all'
  },
  { name: 'AI 优先级和待办', sub: '约 15 到 25 分钟，从 Notion 读取', command: null }
]

function BackfillCommand({ name, command }: { name: string; command: string }): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  return (
    <div className="mt-2 flex items-center gap-2">
      <code className="mono min-w-0 flex-1 truncate text-[12px] text-ink-fg-1">{command}</code>
      <button
        type="button"
        className="btn-link shrink-0"
        aria-label={`复制补全${name}的命令`}
        onClick={() => {
          void navigator.clipboard.writeText(command).then(
            () => setCopied(true),
            () => setCopied(false)
          )
        }}
      >
        {copied ? '已复制' : '复制'}
      </button>
    </div>
  )
}

export function LegacyFlow({
  detect,
  cfg,
  onComplete,
  onRollback,
  onBack
}: LegacyFlowProps): React.JSX.Element {
  const [phase, setPhase] = useState<LegacyPhase>('detect')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [doubleWriter, setDoubleWriter] = useState(false)
  const [checks, setChecks] = useState<VerifyCheck[]>([])
  // Authoritative verify result straight from the backend's `verified` flag —
  // NOT re-derived from `checks`. The推进 button keys off this so a backend that
  // returns verified:true with an empty/odd checks array can never trap the user.
  const [verifiedOk, setVerifiedOk] = useState(false)
  // Idle-timeout escape: when an async phase (copy/migrate/verify) runs longer
  // than expected (or its IPC promise hangs and never resolves), surface a
  // 返回/重试 control so the user is never钉死 on a disabled spinner button.
  const [stuck, setStuck] = useState(false)
  const stuckTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // finish()'s bootBackend can hang (never settle): spawn wedged / FDA TCC prompt
  // blocking the spawn / IPC reply lost. A separate idle-timer un-pins the footer
  // so the user can still 完成 (boot here is best-effort — backend may already be
  // running from migrate, and the main window can start it manually).
  const finishTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [bootHung, setBootHung] = useState(false)
  // "升级仍在进行" (E_NOT_READY): migrate handler waitReady 超时但迁移仍在跑。
  // 停在 migrate phase, 解除 busy, 给一个「重新检查」按钮 (走 legacyVerify);
  // verify 通过 (db_version==17) → 正常 startVerify 流程, 否则继续等。
  const [migrating, setMigrating] = useState(false)
  // E_BACKEND_FAILED (davmail 桥没开 / 配置错) vs E_NOT_READY (仅慢): failed 时按钮给
  // 「重试迁移」(重跑 startMigrate) 而非「重新检查」(verify 对死后端无意义)。
  const [migrateFailed, setMigrateFailed] = useState(false)
  // Generation token: every bail-to-detect AND every fresh startCopy bumps this.
  // Each async start* captures the gen at kickoff; its .then/.catch/.finally
  // bail out BEFORE any setState / phase advance / onRollback if the gen has
  // moved on. This isolates in-flight promises from a NEW attempt or a bail so a
  // stale legacyInherit/Migrate/Verify can never drag the user back into an old
  // phase — or, worst case, fire onRollback() and delete the current COPY.
  const genRef = useRef(0)

  // Clear any pending timers on unmount.
  useEffect(() => {
    return () => {
      if (stuckTimer.current) clearTimeout(stuckTimer.current)
      if (finishTimer.current) clearTimeout(finishTimer.current)
    }
  }, [])

  // Arm the idle-timeout for a long-running phase. Cleared on resolve/reject
  // (clearStuck) or when re-armed for the next phase.
  const armStuck = (ms: number): void => {
    if (stuckTimer.current) clearTimeout(stuckTimer.current)
    setStuck(false)
    stuckTimer.current = setTimeout(() => setStuck(true), ms)
  }
  const clearStuck = (): void => {
    if (stuckTimer.current) {
      clearTimeout(stuckTimer.current)
      stuckTimer.current = null
    }
    setStuck(false)
  }

  // Bail out of a stuck async phase back to detect (safe: copy/migrate are
  // idempotent re-runnable, and the original old data is never mutated). Bumping
  // genRef neutralizes any still-in-flight start* promise so its late callback
  // can't startMigrate/startVerify/onRollback after we've left the phase.
  const bailToDetect = (): void => {
    genRef.current++
    clearStuck()
    setBusy(false)
    setError(null)
    setMigrating(false)
    setPhase('detect')
  }

  const titleFor: Record<LegacyPhase, string> = {
    detect: '检测到旧版本数据',
    copy: '正在复制旧数据',
    migrate: '正在升级旧数据',
    verify: '校验迁移结果',
    backfill: '建议补全的历史数据'
  }

  const startCopy = (): void => {
    // New attempt → bump generation so any prior in-flight start* promise is
    // neutralized before this one kicks off.
    const gen = ++genRef.current
    setError(null)
    setDoubleWriter(false)
    setMigrating(false)
    setBusy(true)
    setPhase('copy')
    armStuck(20000)
    void ipc
      .legacyInherit(cfg)
      .then((res) => {
        if (gen !== genRef.current) return // stale: a bail / newer attempt superseded us
        clearStuck()
        if (!res?.ok) {
          if (res?.error?.code === 'E_DOUBLE_WRITER') {
            setDoubleWriter(true)
            setError(res.error.message)
          } else {
            // E_MISSING_CONFIG 及其它真实错误都落这里, 显示 message + 停在 detect 可返回。
            setError(res?.error?.message ?? '复制失败，请重试。')
          }
          setBusy(false)
          setPhase('detect')
          return
        }
        startMigrate()
      })
      .catch((err: unknown) => {
        if (gen !== genRef.current) return
        clearStuck()
        setError(`复制出错：${errorMessage(err)}`)
        setBusy(false)
        setPhase('detect')
      })
  }

  const startMigrate = (): void => {
    const gen = genRef.current
    setError(null)
    setMigrating(false)
    setMigrateFailed(false)
    setBusy(true)
    setPhase('migrate')
    // 大库 CREATE INDEX 会锁表数秒；给一个宽松窗口再 surface 逃生口。
    armStuck(30000)
    void ipc
      .legacyMigrate()
      .then((res) => {
        if (gen !== genRef.current) return // stale: bail / newer attempt superseded us
        clearStuck()
        if (!res?.ok) {
          // 两类"非数据错误"都绝不 rollback (COPY 完好, 误删才是灾难):
          //  - E_NOT_READY: 大库慢迁移 waitReady 超时但仍在进行 → 停 migrate, 「重新检查」(recheck→verify)。
          //  - E_BACKEND_FAILED: 后端崩 (davmail 桥没开 / 配置错 / spawn 失败) → 停 migrate,
          //    显示错误 + 「重试迁移」(用户修配置后重跑 startMigrate, 不重新复制)。
          const code = res?.error?.code
          if (code === 'E_NOT_READY' || code === 'E_BACKEND_FAILED') {
            setError(res.error?.message ?? '后台服务还没有准备好。')
            setMigrating(true)
            setMigrateFailed(code === 'E_BACKEND_FAILED')
            setBusy(false)
            return
          }
          setError(res?.error?.message ?? '迁移失败。')
          setBusy(false)
          // 其它真实 (数据/异常) 错误 → rollback path
          onRollback()
          return
        }
        startVerify()
      })
      .catch((err: unknown) => {
        if (gen !== genRef.current) return
        clearStuck()
        setError(`迁移出错：${errorMessage(err)}`)
        setBusy(false)
        onRollback()
      })
  }

  // E_NOT_READY 的「重新检查」: 后端可能已迁移完, 但 migrate handler 当时 waitReady
  // 超时。轻量 legacyVerify 探一下: verified (db_version==17 + 表齐 + 行数) → 进入
  // 正常 verify 流程; 否则仍在升级, 停在 migrate 继续等 (不 rollback)。
  const recheck = (): void => {
    const gen = genRef.current
    setError(null)
    setBusy(true)
    void ipc
      .legacyVerify()
      .then((res) => {
        if (gen !== genRef.current) return
        if (res?.verified) {
          // 迁移确已就绪 → 走正常 verify 流程渲染 checks + 推进按钮。
          setMigrating(false)
          startVerify()
          return
        }
        // 仍未就绪: 继续等待, 保持 migrating 提示。
        setBusy(false)
        setMigrating(true)
      })
      .catch((err: unknown) => {
        if (gen !== genRef.current) return
        setError(`检查出错：${errorMessage(err)}`)
        setBusy(false)
        setMigrating(true)
      })
  }

  const startVerify = (): void => {
    const gen = genRef.current
    setError(null)
    setMigrating(false)
    setBusy(true)
    setPhase('verify')
    armStuck(15000)
    void ipc
      .legacyVerify()
      .then((res) => {
        if (gen !== genRef.current) return // stale: bail / newer attempt superseded us
        clearStuck()
        setChecks(Array.isArray(res?.checks) ? res.checks : [])
        // Trust the backend's authoritative verified flag — do NOT re-derive
        // from checks (a true flag with an empty checks array must still pass).
        setVerifiedOk(!!res?.verified)
        setBusy(false)
        if (!res?.verified) {
          // verification failed → rollback (RollbackScreen calls legacyRollback)
          onRollback()
        }
      })
      .catch((err: unknown) => {
        if (gen !== genRef.current) return
        clearStuck()
        setError(`检查出错：${errorMessage(err)}`)
        setBusy(false)
        onRollback()
      })
  }

  // backfill → finish: boot backend if needed, then reload to app.
  // bootBackend is best-effort here; a hung IPC must never pin both footer
  // buttons on the busy flag forever, so a ~12s idle-timer releases busy and
  // surfaces a "可直接完成" banner while still letting 完成 call onComplete().
  const finish = (): void => {
    setBusy(true)
    setBootHung(false)
    if (finishTimer.current) clearTimeout(finishTimer.current)
    finishTimer.current = setTimeout(() => {
      finishTimer.current = null
      setBusy(false)
      setBootHung(true)
    }, 12000)
    void ipc
      .bootBackend()
      .catch(() => undefined) // backend may already be running from migrate; ignore
      .finally(() => {
        if (finishTimer.current) {
          clearTimeout(finishTimer.current)
          finishTimer.current = null
        }
        onComplete()
      })
  }

  // bootHung 逃生口 (codex #2 / BLOCKER 1 残留): bootBackend hang 时, 原"直接完成"
  // 调的是 no-op onComplete → 进不去 app。改走主进程 enterApp (纯 reload, 不 waitReady,
  // 必定生效)。
  const goEnterApp = (): void => {
    setBusy(true)
    void ipc.enterApp().catch(() => undefined)
  }

  // Display-only: all individual check rows passed (used purely for the "校验
  // 全部通过" banner). The推进 button uses `verifiedOk` (backend authoritative)
  // instead, so a backend-verified result with empty/partial checks is never a trap.
  const allChecksPass = checks.length > 0 && checks.every((c) => c.pass)

  return (
    <div className="wiz-content">
      <div className="wiz-body scrollbar-thin step-enter">
        <div className="eyebrow">从旧版导入</div>
        <h1 className="wiz-h1">{titleFor[phase]}</h1>

        {phase === 'detect' && (
          <>
            <p className="wiz-lede">
              在旧文件夹里找到了历史数据。导入时会先复制一份，再升级成新版格式，原来的数据不会被修改。
            </p>
            <div className="ds-card ds-card-pad mt-6">
              <div className="grid grid-cols-2 gap-y-3 gap-x-4 text-[13px]">
                <div className="text-ink-fg-2">旧数据位置</div>
                <div className="font-mono text-[12px] text-ink-fg text-right">
                  {detect?.oldDataPath ?? '~/Documents/MailAgent'}
                </div>
                <div className="text-ink-fg-2">历史邮件</div>
                <div className="text-[12px] text-ink-fg text-right tabular-nums">
                  {(detect?.emailCount ?? 0).toLocaleString()} 封
                </div>
              </div>
            </div>
            {doubleWriter ? (
              <div className="mt-4">
                <Banner kind="fail" icon="alert">
                  <div className="font-semibold text-[13px] mb-1">旧版 MailAgent 可能还在运行</div>
                  {error ?? '旧数据刚刚还在被写入。请先退出旧版 MailAgent，再重试。'}
                </Banner>
              </div>
            ) : (
              <div className="mt-4">
                <Banner kind="warn">
                  请先确认旧版 MailAgent 已经退出，再开始导入。升级后的数据不能再用旧版打开。
                </Banner>
              </div>
            )}
            {error && !doubleWriter && (
              <div className="mt-4">
                <Banner kind="fail">{error}</Banner>
              </div>
            )}
          </>
        )}

        {(phase === 'copy' || phase === 'migrate') && (
          <>
            <p className="wiz-lede">
              {phase === 'copy'
                ? '正在把旧数据复制到新位置。原来的数据不会被修改。'
                : '正在把旧数据升级到新版格式。数据较多时可能需要几分钟，期间请不要关闭 MailAgent。'}
            </p>
            <div className="ds-card ds-card-pad mt-6">
              <div className="flex items-center justify-between mb-2.5">
                <span className="text-[14px] font-semibold text-ink-fg flex items-center gap-2">
                  <Icon
                    name={phase === 'copy' ? 'archive' : 'layers'}
                    size={16}
                    style={{ color: 'rgb(var(--c-accent))' }}
                  />
                  {phase === 'copy' ? '正在复制' : '正在升级'}
                </span>
                <span className="text-[12px] text-ink-fg-2">请稍候…</span>
              </div>
              <ProgressBar indeterminate />
            </div>
            {phase === 'migrate' && (
              <div className="mt-4">
                <Banner kind="warn" icon="lock">
                  升级期间请不要关闭 MailAgent。
                </Banner>
              </div>
            )}
            {stuck && !migrating && (
              <div className="mt-4">
                <Banner kind="warn" icon="clock">
                  {phase === 'copy' ? '复制' : '升级'}
                  花的时间比较长，可能还在进行。可以继续等，或点下方「返回」回到上一步重试。原来的数据不会被修改。
                </Banner>
              </div>
            )}
            {migrating && (
              <div className="mt-4">
                <Banner kind="warn" icon="clock">
                  {error ??
                    '旧数据还在升级，数据较多时需要几分钟。可以等一会儿再点「重新检查」。原来的数据不受影响。'}
                </Banner>
              </div>
            )}
          </>
        )}

        {phase === 'verify' && (
          <>
            <p className="wiz-lede">升级完成，正在检查数据是否完整。</p>
            <div className="flex flex-col gap-2 mt-6">
              {(checks.length > 0
                ? checks
                : [{ key: 'pending', label: '正在检查…', pass: false }]
              ).map((c) => (
                <div key={c.key} className="chk-row">
                  <span className={`chk-icon ${c.pass ? 'chk-pass' : 'chk-pending'}`}>
                    {c.pass ? (
                      <Icon name="check" size={13} sw={3} style={{ color: 'rgb(var(--c-ok))' }} />
                    ) : (
                      <Icon
                        name="refresh"
                        size={13}
                        cls="spin"
                        style={{ color: 'rgb(var(--ink-fg-2))' }}
                      />
                    )}
                  </span>
                  <span className="text-[13.5px] text-ink-fg flex-1">{c.label}</span>
                </div>
              ))}
            </div>
            {(verifiedOk || allChecksPass) && (
              <div className="mt-4">
                <Banner kind="info" icon="check">
                  检查都通过了，旧数据可以在新版里使用。
                </Banner>
              </div>
            )}
            {stuck && busy && (
              <div className="mt-4">
                <Banner kind="warn" icon="clock">
                  检查花的时间比较长。可以继续等，或点下方「返回」重新开始。原来的数据不受影响。
                </Banner>
              </div>
            )}
            {error && (
              <div className="mt-4">
                <Banner kind="fail">{error}</Banner>
              </div>
            )}
          </>
        )}

        {phase === 'backfill' && (
          <>
            <p className="wiz-lede">
              不补全也能正常使用，新邮件会照常同步。旧版导入的历史邮件可能缺少下面这些内容。
            </p>
            <ul className="flex flex-col gap-2.5 mt-6">
              {BACKFILL_TASKS.map((b) => (
                <li key={b.name} className="ds-card" style={{ padding: '12px 14px' }}>
                  <div className="text-[14px] text-ink-fg">{b.name}</div>
                  <div className="text-[12px] text-ink-fg-2 mt-0.5">{b.sub}</div>
                  {b.command ? (
                    <BackfillCommand name={b.name} command={b.command} />
                  ) : (
                    <div className="text-[12px] text-ink-fg-3 mt-2">
                      还没有现成的命令，暂时只能保留旧数据里的这部分内容。
                    </div>
                  )}
                </li>
              ))}
            </ul>
            <div className="mt-4">
              <Banner kind="info">
                这些补全任务不会自动运行，目前也没有界面入口，需要在终端里运行上面的命令。同步到
                Notion 时会用本机的数据，请先运行前两条命令补全正文和收件人信息，否则 Notion
                里已有的内容可能被空值覆盖。
              </Banner>
            </div>
            {bootHung && (
              <div className="mt-4">
                <Banner kind="warn" icon="clock">
                  后台服务启动得比较慢，可能还在进行。可以点「进入主窗口」直接进入，不用再等。
                </Banner>
              </div>
            )}
          </>
        )}
      </div>

      <div className="wiz-footer">
        {phase === 'detect' && (
          <>
            <button className="btn-link" onClick={onBack}>
              <Icon name="arrowLeft" size={13} /> 返回
            </button>
            <div className="ml-auto">
              <button className="btn-primary" onClick={startCopy} disabled={busy}>
                安全复制并迁移 <Icon name="arrowRight" size={14} />
              </button>
            </div>
          </>
        )}
        {(phase === 'copy' || phase === 'migrate') && (
          <>
            {/* Idle-timeout escape: a hung copy/migrate IPC (handler deadlock /
                stuck CREATE INDEX) can no longer钉死 the screen — after the
                window elapses (or on E_NOT_READY), a 返回 link routes back to
                detect for a retry. */}
            {(stuck || migrating) && (
              <button className="btn-link" onClick={bailToDetect}>
                <Icon name="arrowLeft" size={13} /> 返回（重试）
              </button>
            )}
            <div className="ml-auto">
              {migrating && migrateFailed ? (
                // E_BACKEND_FAILED: 后端崩 (davmail 桥没开 / 配置错)。recheck(verify) 无意义,
                // 给「重试迁移」重跑 startMigrate (用户修配置后重启后端, 不重新复制)。绝不 rollback。
                <button className="btn-primary" onClick={startMigrate} disabled={busy}>
                  {busy ? (
                    <>
                      <Icon name="refresh" size={14} cls="spin" /> 重试中…
                    </>
                  ) : (
                    <>
                      <Icon name="refresh" size={14} /> 重试迁移
                    </>
                  )}
                </button>
              ) : migrating ? (
                // E_NOT_READY: 后端仍在升级。给一个可点的「重新检查」走 recheck
                // (legacyVerify); 通过即进 verify 流程, 否则继续等。绝不自动 rollback。
                <button className="btn-primary" onClick={recheck} disabled={busy}>
                  {busy ? (
                    <>
                      <Icon name="refresh" size={14} cls="spin" /> 检查中…
                    </>
                  ) : (
                    <>
                      <Icon name="refresh" size={14} /> 重新检查
                    </>
                  )}
                </button>
              ) : (
                <button className="btn-primary" disabled>
                  {phase === 'copy' ? '复制中…' : '迁移中…'}
                </button>
              )}
            </div>
          </>
        )}
        {phase === 'verify' && (
          <>
            {/* Escape hatch so the verify screen is never a one-disabled-button
                trap: works for both a backend/UI verified disagreement (button
                keyed off backend-authoritative verifiedOk now) and a hung verify. */}
            <button className="btn-link" onClick={bailToDetect}>
              <Icon name="arrowLeft" size={13} /> 返回（重试迁移）
            </button>
            <div className="ml-auto">
              <button
                className="btn-primary"
                disabled={busy || !verifiedOk}
                onClick={() => setPhase('backfill')}
              >
                查看补全建议 <Icon name="arrowRight" size={14} />
              </button>
            </div>
          </>
        )}
        {phase === 'backfill' && (
          <>
            {/* After a hung boot (bootHung), the button routes straight to onComplete
                instead of re-arming bootBackend — boot is best-effort here, so a
                wedged spawn can never re-trap the user in another busy cycle. */}
            <div className="ml-auto">
              <button
                className="btn-primary"
                onClick={bootHung ? goEnterApp : finish}
                disabled={busy}
              >
                {busy ? (
                  <>
                    <Icon name="refresh" size={14} cls="spin" /> 启动中…
                  </>
                ) : (
                  <>
                    进入主窗口 <Icon name="arrowRight" size={14} />
                  </>
                )}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

/* ─── HALF shortcut (boot backend + reload to app) ─────────────────────────── */
export interface HalfFlowProps {
  onComplete: () => void
}

export function HalfFlow({ onComplete }: HalfFlowProps): React.JSX.Element {
  const [state, setState] = useState<'idle' | 'booting' | 'done' | 'error'>('idle')
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)
  // bootBackend can hang (never resolve AND never reject): spawn wedged / FDA TCC
  // prompt blocking the spawn / IPC reply lost. .catch only covers reject, so a
  // pure hang would pin the single disabled button on '启动中…' forever. A timeout
  // (backend boot is slower than checkEnv → ~14s) degrades to 'error' so the
  // 重试/逃生口 become reachable. Mirrors StepFDA's degradeToWarn timer.
  const bootTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (bootTimer.current) clearTimeout(bootTimer.current)
    }
  }, [])

  const clearBootTimer = (): void => {
    if (bootTimer.current) {
      clearTimeout(bootTimer.current)
      bootTimer.current = null
    }
  }

  const boot = (): void => {
    setError(null)
    setState('booting')
    clearBootTimer()
    bootTimer.current = setTimeout(() => {
      if (!alive.current) return
      bootTimer.current = null
      setError('后台服务启动超时。可以重试，或先进入主窗口。')
      setState('error')
    }, 14000)
    void ipc
      .bootBackend()
      .then((res) => {
        if (!alive.current) return
        clearBootTimer()
        if (!res?.ok) {
          setError(res?.error?.message ?? '后台服务没有启动成功，请重试。')
          setState('error')
          return
        }
        setState('done')
      })
      .catch((err: unknown) => {
        if (!alive.current) return
        clearBootTimer()
        setError(`启动出错：${errorMessage(err)}`)
        setState('error')
      })
  }

  const primary =
    state === 'done' ? onComplete : state === 'idle' || state === 'error' ? boot : undefined

  return (
    <div className="wiz-content">
      <div
        className="wiz-body scrollbar-thin step-enter flex flex-col items-center justify-center text-center"
        style={{ minHeight: '100%' }}
      >
        <span
          className="grid place-items-center w-16 h-16 rounded-2xl mb-5"
          style={{
            background: 'rgb(var(--c-accent)/0.12)',
            border: '1px solid rgb(var(--c-accent)/0.3)',
            color: 'rgb(var(--c-accent))'
          }}
        >
          <Icon
            name={state === 'done' ? 'check' : 'server'}
            size={28}
            sw={state === 'done' ? 3 : 2}
          />
        </span>
        <div className="eyebrow">继续安装</div>
        <h1 className="wiz-h1">{state === 'done' ? '后台服务已启动' : '检测到未完成的安装'}</h1>
        <p className="wiz-lede" style={{ textAlign: 'center' }}>
          {state === 'done'
            ? '可以进入主窗口了。'
            : '账户已经设置好，但后台服务还没有成功运行过。点下方按钮启动同步。'}
        </p>
        {state === 'booting' && (
          <div className="w-full mt-7" style={{ maxWidth: 360 }}>
            <div className="flex items-center justify-between mb-2 text-[12px] text-ink-fg-2">
              <span className="flex items-center gap-2">
                <Icon name="refresh" size={13} cls="spin" /> 正在启动后台服务…
              </span>
            </div>
            <ProgressBar indeterminate />
          </div>
        )}
        {state === 'error' && error && (
          <div className="w-full mt-5" style={{ maxWidth: 360 }}>
            <Banner kind="fail">{error}</Banner>
          </div>
        )}
        <button
          className="btn-primary mt-7"
          style={{ padding: '10px 22px' }}
          onClick={primary}
          disabled={state === 'booting'}
        >
          {state === 'done' ? (
            <>
              进入收件箱 <Icon name="arrowRight" size={15} />
            </>
          ) : state === 'booting' ? (
            <>
              <Icon name="refresh" size={15} cls="spin" /> 启动中…
            </>
          ) : (
            <>
              {state === 'error' ? '重试启动' : '启动同步'} <Icon name="arrowRight" size={15} />
            </>
          )}
        </button>
        {/* Always-available escape so this single-button screen is never a
            one-disabled-button trap — even mid-boot the user can fall back to
            the main window (which can start the backend manually). Hidden once
            done since the primary button already enters the inbox. */}
        {state !== 'done' && (
          <button className="btn-link mt-3" onClick={onComplete}>
            稍后再启动（进入主窗口）
          </button>
        )}
      </div>
    </div>
  )
}

/* ─── Diagnostic: DB corrupt ───────────────────────────────────────────────── */
export interface DBCorruptScreenProps {
  onRetry: () => void
}

export function DBCorruptScreen({ onRetry }: DBCorruptScreenProps): React.JSX.Element {
  const options: { ic: IconName; t: string; d: string; primary?: boolean }[] = [
    { ic: 'archive', t: '从最近备份恢复', d: '使用最近一次自动备份的数据', primary: true },
    { ic: 'refresh', t: '重新初始化（清空重建）', d: '本机的历史数据会丢失，需要重新同步' },
    { ic: 'download', t: '导出损坏文件供排查', d: '复制到桌面，并附上日志' }
  ]
  return (
    <div className="wiz-content">
      <div className="wiz-body scrollbar-thin step-enter">
        <span
          className="grid place-items-center w-14 h-14 rounded-2xl mb-4"
          style={{
            background: 'rgb(var(--c-fail)/0.12)',
            border: '1px solid rgb(var(--c-fail)/0.3)',
            color: 'rgb(var(--c-fail))'
          }}
        >
          <Icon name="fileWarn" size={26} />
        </span>
        <div className="eyebrow" style={{ color: 'rgb(var(--c-fail))' }}>
          数据异常
        </div>
        <h1 className="wiz-h1">数据库文件损坏</h1>
        <p className="wiz-lede">本机的邮件数据库打不开了。请选择恢复方式，优先从最近的备份恢复。</p>
        {/* These recovery actions are not wired to IPC in 0.1.0 (no
            restore-from-backup / reinit / export-corrupt handlers exist yet)
            AND this screen is currently unreachable (OnboardingRoot never sets
            mode='dbcorrupt'). Rather than ship three live-looking no-op buttons,
            they are rendered DISABLED with a "暂未支持" title so they don't read
            as clickable. The only working control is 返回 below. When the
            handlers land, drop `disabled` and wire each onClick. */}
        <div className="flex flex-col gap-2.5 mt-6">
          {options.map((o) => (
            <button
              key={o.t}
              type="button"
              disabled
              title="目前还不支持自动恢复，请手动从备份恢复，或联系支持"
              className="ds-card flex items-center gap-3 text-left"
              style={{
                padding: '13px 15px',
                borderColor: o.primary ? 'rgb(var(--c-accent)/0.4)' : undefined,
                opacity: 0.5,
                cursor: 'not-allowed'
              }}
            >
              <span style={{ color: o.primary ? 'rgb(var(--c-accent))' : 'rgb(var(--ink-fg-2))' }}>
                <Icon name={o.ic} size={18} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[14px] text-ink-fg flex items-center gap-2">
                  {o.t}
                  <span className="pill pill-muted">暂不支持</span>
                </div>
                <div className="text-[12px] text-ink-fg-2 mt-0.5">{o.d}</div>
              </div>
            </button>
          ))}
        </div>
      </div>
      <div className="wiz-footer">
        <button className="btn-link" onClick={onRetry}>
          <Icon name="arrowLeft" size={13} /> 返回
        </button>
      </div>
    </div>
  )
}

/* ─── Diagnostic: migration rollback (calls legacyRollback on mount) ───────── */
export interface RollbackScreenProps {
  /** "重试迁移" → back to legacy detect */
  onRetry: () => void
  onBack: () => void
}

export function RollbackScreen({ onRetry, onBack }: RollbackScreenProps): React.JSX.Element {
  const [rolling, setRolling] = useState(true)
  const [rolledBack, setRolledBack] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Idle-timeout escape: a hung legacyRollback (stop backend wedged / IPC reply
  // lost) would pin `rolling=true` forever → "返回" stays disabled forever (we
  // disable it while rolling to prevent the data-loss race below). After ~12s
  // un-pin: release rolling + surface a "状态未知" banner so 返回 becomes reachable.
  const [stuck, setStuck] = useState(false)
  const alive = useRef(true)
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Roll back the COPY on mount (original old data is never touched → always safe).
  // While rolling, "返回" is disabled: a late-arriving rollback handler that does
  // `rm DATA_ROOT/data` + clears .env must NOT race a user who已返回 'new' and
  // re-configured (it would delete the freshly re-configured data). Normal
  // rollback is fast, so the user can't reach 返回 before it settles; only the
  // idle-timeout (hang) path re-opens 返回, after the rm is provably not running.
  useEffect(() => {
    alive.current = true
    idleTimer.current = setTimeout(() => {
      if (!alive.current) return
      idleTimer.current = null
      setStuck(true)
      setRolling(false)
    }, 12000)
    const clearIdle = (): void => {
      if (idleTimer.current) {
        clearTimeout(idleTimer.current)
        idleTimer.current = null
      }
    }
    void ipc
      .legacyRollback()
      .then((res) => {
        if (!alive.current) return
        if (!res?.ok) setError(res?.error?.message ?? '清理时遇到问题，原来的旧数据不受影响。')
        else setRolledBack(true)
      })
      .catch((err: unknown) => {
        if (!alive.current) return
        setError(`清理出错：${errorMessage(err)}`)
      })
      .finally(() => {
        clearIdle()
        if (alive.current) {
          setStuck(false)
          setRolling(false)
        }
      })
    return () => {
      alive.current = false
      clearIdle()
    }
  }, [])

  return (
    <div className="wiz-content">
      <div className="wiz-body scrollbar-thin step-enter">
        <span
          className="grid place-items-center w-14 h-14 rounded-2xl mb-4"
          style={{
            background: 'rgb(var(--c-fail)/0.12)',
            border: '1px solid rgb(var(--c-fail)/0.3)',
            color: 'rgb(var(--c-fail))'
          }}
        >
          <Icon name="alert" size={26} />
        </span>
        <div className="eyebrow" style={{ color: 'rgb(var(--c-fail))' }}>
          迁移没有完成
        </div>
        <h1 className="wiz-h1">旧数据没有导入成功</h1>
        <p className="wiz-lede">
          {rolling
            ? '正在清理复制出来的数据…'
            : rolledBack
              ? '复制出来的数据已经清理。原来的旧数据没有改动，可以重试迁移。'
              : '没能确认复制出来的数据是否清理干净。原来的旧数据没有改动，可以重试迁移。'}
        </p>
        <div className="ds-card ds-card-pad mt-6">
          <div className="flex items-center gap-2.5 text-[13px]">
            <Icon
              name="archive"
              size={16}
              style={{ color: rolledBack ? 'rgb(var(--c-ok))' : 'rgb(var(--ink-fg-2))' }}
            />
            <span className="text-ink-fg">{rolling ? '正在清理' : '原来的旧数据没有改动'}</span>
            {rolledBack && <span className="pill pill-ok ml-auto">已清理副本</span>}
          </div>
        </div>
        {error && (
          <div className="mt-4">
            <Banner kind="fail">{error}</Banner>
          </div>
        )}
        {stuck && (
          <div className="mt-4">
            <Banner kind="warn" icon="clock">
              清理花的时间比较长，可能还在进行。原来的旧数据不受影响，可以点「返回」重新设置。
            </Banner>
          </div>
        )}
        <div className="mt-4">
          <Banner kind="info">旧数据保持迁移前的状态，可以继续用旧版 MailAgent 打开。</Banner>
        </div>
      </div>
      <div className="wiz-footer">
        {/* 返回 disabled while rolling: prevents a late-arriving rollback (rm
            DATA_ROOT/data + clear .env) from racing a user who已返回 'new' and
            re-configured — that would delete the just-re-configured data. Only
            the idle-timeout (stuck) path re-opens 返回, after the rm is provably
            not in flight. */}
        <button className="btn-link" onClick={onBack} disabled={rolling}>
          <Icon name="arrowLeft" size={13} /> 返回
        </button>
        <div className="ml-auto flex items-center gap-2.5">
          <button className="btn-primary" onClick={onRetry} disabled={rolling}>
            <Icon name="refresh" size={14} /> 重试迁移
          </button>
        </div>
      </div>
    </div>
  )
}
