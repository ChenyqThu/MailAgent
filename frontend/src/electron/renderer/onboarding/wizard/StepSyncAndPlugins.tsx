// Onboarding steps 4 & 5: Initial sync progress polling and optional plugins.

import { useEffect, useRef, useState } from 'react'

import { errorMessage } from '@shared/lib/ipcErrors'
import { calendarUiEnabled, detectUiPlatform } from '@shared/lib/mailBackend'

import { Banner, Icon, ProgressBar, Toggle, WizFooter } from '../components'
import * as ipc from '../ipc'
import type { BackendKind } from '../ipc'
import { PLUGINS, type PluginDef } from './plugins'

/* ─── Step 4 · First init sync (real progress polling) ─────────────────────── */
const SYNC_STAGES = ['准备本地数据库', '下载邮件']
const NOTION_STAGE = '同步到 Notion'

/** 这么久没有任何变化，就说明后台服务可能没起来。 */
const STALL_MS = 60_000

export interface StepSyncProps {
  onNext: () => void
  onBack: () => void
  /** lifted so StepDone can show the background banner */
  setBackground: (v: boolean) => void
  notionConnected: boolean
  eyebrow: string
}

export function StepSync({
  onNext,
  onBack,
  setBackground,
  notionConnected,
  eyebrow
}: StepSyncProps): React.JSX.Element {
  const [total, setTotal] = useState(0)
  const [synced, setSynced] = useState(0)
  const [stage, setStage] = useState(0) // SYNC_STAGES 的下标，2 = NOTION_STAGE
  // 数据库就绪后就能往下走；邮件仍在后台下载，所以继续轮询真实进度。
  const [ready, setReady] = useState(false)
  const [stalled, setStalled] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [retryError, setRetryError] = useState<string | null>(null)
  const alive = useRef(true)
  // In-flight guard: skip a tick if the previous syncProgress() hasn't settled,
  // so a slow/wedged handler can't accumulate pending IPC every 1.5s.
  const inFlight = useRef(false)
  const lastChange = useRef({ signature: '', at: 0 })

  useEffect(() => {
    alive.current = true
    lastChange.current = { signature: '', at: Date.now() }
    const poll = (): void => {
      // 按时间判断：主进程出错时返回的是空进度而不是报错，也可能一直不返回。
      if (Date.now() - lastChange.current.at >= STALL_MS) {
        setStalled(true)
        setRetrying(false)
      }
      if (inFlight.current) return
      inFlight.current = true
      void ipc
        .syncProgress()
        .then((r) => {
          if (!alive.current || !r) return
          const signature = [r.exists, r.dbVersion, r.synced, r.total].join()
          if (signature !== lastChange.current.signature) {
            // 第一次轮询只是记下起点，空进度不算有进展。
            if (lastChange.current.signature !== '') {
              setStalled(false)
              setRetryError(null)
            }
            lastChange.current = { signature, at: Date.now() }
          }
          // 写库繁忙时某次查询会读不到数字，已经显示的进度不往回退。
          setTotal((prev) => Math.max(prev, r.total ?? 0))
          setSynced((prev) => Math.max(prev, r.synced ?? 0))
          if (r.ready) setReady(true)
          if (r.ready || (r.exists && r.dbVersion != null)) {
            const next = notionConnected && (r.synced ?? 0) > 0 ? 2 : 1
            setStage((prev) => Math.max(prev, next))
          }
        })
        .catch(() => undefined) // never throw — keep polling, keep wizard alive
        .finally(() => {
          inFlight.current = false
        })
    }
    poll()
    const timer = setInterval(poll, 1500)
    return () => {
      alive.current = false
      clearInterval(timer)
    }
  }, [notionConnected])

  const retryBoot = (): void => {
    if (retrying) return
    setRetrying(true)
    setRetryError(null)
    lastChange.current = { ...lastChange.current, at: Date.now() }
    inFlight.current = false
    const settle = (error: string | null): void => {
      if (!alive.current) return
      setRetrying(false)
      setRetryError(error)
      if (error === null) {
        setStalled(false)
        lastChange.current = { ...lastChange.current, at: Date.now() }
      }
    }
    void ipc.bootBackend({ stay: true }).then(
      (res) =>
        settle(res?.ok ? null : (res?.error?.message ?? '后台服务没有启动成功，请稍后再试。')),
      (err: unknown) => settle(errorMessage(err))
    )
  }

  // 提示消失时「重试启动」跟着卸载，焦点会掉到 body；交给标题。
  const stallShown = !ready && (stalled || retryError !== null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const wasStallShown = useRef(false)
  useEffect(() => {
    if (wasStallShown.current && !stallShown && document.activeElement === document.body) {
      titleRef.current?.focus()
    }
    wasStallShown.current = stallShown
  }, [stallShown])

  const stages = notionConnected ? [...SYNC_STAGES, NOTION_STAGE] : SYNC_STAGES
  const pct = total > 0 ? Math.min(100, Math.round((synced / total) * 100)) : 0
  const indeterminate = total === 0

  const goBackground = (): void => {
    setBackground(true)
    onNext()
  }

  return (
    <>
      <div className="wiz-body scrollbar-thin step-enter">
        <div className="eyebrow">{eyebrow}</div>
        <h1 ref={titleRef} tabIndex={-1} className="wiz-h1">
          {ready ? '本地数据库已就绪' : '正在准备并下载邮件'}
        </h1>
        <p className="wiz-lede">
          {!ready
            ? '正在准备本地数据库并下载你的邮件。邮件较多时可能要几分钟，可以点「转入后台并继续」先往下走。'
            : notionConnected
              ? '邮件正在下载，并会陆续同步到 Notion。这会在后台继续，可以先往下走。'
              : '邮件正在下载，只保存在这台电脑上。这会在后台继续，可以先往下走。'}
        </p>

        <div className="ds-card ds-card-pad mt-6">
          <div className="flex items-center justify-between mb-2.5">
            <div className="flex items-center gap-2.5">
              <span style={{ color: 'rgb(var(--c-accent))' }}>
                <Icon name="refresh" size={18} cls="spin" />
              </span>
              <span className="text-[15px] font-semibold text-ink-fg">{stages[stage]}</span>
            </div>
            <span className="font-mono text-[12px] text-ink-fg-2 tabular-nums">
              已同步 {synced.toLocaleString()}
              {total > 0 ? ` / ${total.toLocaleString()}` : ''}
            </span>
          </div>
          <ProgressBar value={pct} indeterminate={indeterminate} />
          <div className="flex justify-end mt-3">
            <span className="font-mono text-[11px] text-ink-fg-2">
              {indeterminate ? '…' : `${pct}%`}
            </span>
          </div>

          <div className="flex items-center gap-3 mt-4">
            {stages.map((label, i) => (
              <div
                key={label}
                className="flex items-center gap-1.5 text-[12px]"
                style={{
                  color:
                    i < stage
                      ? 'rgb(var(--c-ok))'
                      : i === stage
                        ? 'rgb(var(--c-accent))'
                        : 'rgb(var(--ink-fg-3))'
                }}
              >
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 99,
                    background: 'currentColor',
                    display: 'inline-block'
                  }}
                />
                {label}
              </div>
            ))}
          </div>
        </div>

        {stallShown && (
          <div className="mt-4" role="alert">
            <Banner kind="warn">
              <div>还没收到同步进度，后台服务可能没有启动成功。可以重试启动，或先进入主窗口。</div>
              {retryError !== null && <div className="mt-1">{retryError}</div>}
              <div className="flex flex-wrap gap-2 mt-2.5">
                <button type="button" className="btn-sec" onClick={retryBoot}>
                  {retrying ? '正在启动…' : '重试启动'}
                </button>
                <button
                  type="button"
                  className="btn-sec"
                  onClick={() => void ipc.enterApp().catch(() => undefined)}
                >
                  先进入主窗口
                </button>
              </div>
            </Banner>
          </div>
        )}
        {!ready && (
          <div className="mt-4">
            <Banner kind="info" icon="clock">
              邮箱里有几万封邮件时，首次同步可能需要几分钟到几小时。可以让它在后台继续，先往下设置。
            </Banner>
          </div>
        )}
      </div>
      <WizFooter
        onBack={ready ? null : onBack}
        secondary={
          !ready ? (
            <button type="button" className="btn-link" onClick={goBackground}>
              转入后台并继续
            </button>
          ) : null
        }
        onNext={onNext}
        nextLabel={ready ? '下一步' : '请稍候…'}
        busy={!ready}
      />
    </>
  )
}

/* ─── Step 5 · Plugins (feature bundles) ───────────────────────────────────── */
export interface StepPluginsProps {
  plugins: Record<string, boolean>
  setPlugins: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
  backend: BackendKind
  notionConnected: boolean
  /** 「AI 模型」步已经保存过模型服务。 */
  aiConfigured: boolean
  onNext: () => void
  onBack: () => void
  eyebrow: string
}

export function StepPlugins({
  plugins,
  setPlugins,
  backend,
  notionConnected,
  aiConfigured,
  onNext,
  onBack,
  eyebrow
}: StepPluginsProps): React.JSX.Element {
  const toggle = (k: string): void => setPlugins((p) => ({ ...p, [k]: !p[k] }))
  // win 恒隐藏日历插件卡 (日历整体出范围, owner 2026-08-13 拍板; 不是置灰是不渲染)。
  const visiblePlugins = calendarUiEnabled(detectUiPlatform())
    ? PLUGINS
    : PLUGINS.filter((pl) => pl.key !== 'calendar')
  // 依赖是否满足: core plugin (如 'notion') 恒视为已开启 —— 它从不出现在
  // plugins[] 勾选 map 里 (用户从不勾它, 它是核心)。旧实现把 needs:'notion' 当
  // 普通 plugins.notion 判断 → 永远 false → 依赖它的插件永久置灰。
  const depSatisfied = (key: string): boolean => {
    const dep = PLUGINS.find((x) => x.key === key)
    if (dep?.core) return true
    return Boolean(plugins[key])
  }
  const isGrayed = (pl: PluginDef): boolean =>
    Boolean(
      (pl.needs && !depSatisfied(pl.needs)) || (pl.needsBackend && backend !== pl.needsBackend)
    )
  const grayReason = (pl: PluginDef): string =>
    pl.needsBackend && backend !== pl.needsBackend
      ? '只有使用 DavMail 时才能开启'
      : pl.needs
        ? `需先开启「${PLUGINS.find((x) => x.key === pl.needs)?.name ?? pl.needs}」`
        : ''
  return (
    <>
      <div className="wiz-body scrollbar-thin step-enter">
        <div className="eyebrow">{eyebrow}</div>
        <h1 className="wiz-h1">按需开启功能</h1>
        <p className="wiz-lede">
          这些功能都可以不开，之后也能在设置里调整。标着「未配置」的还缺密钥，不影响继续。
        </p>

        <div className="flex flex-col gap-2.5 mt-6">
          {visiblePlugins.map((pl) => {
            const on = pl.core ? notionConnected : plugins[pl.key]
            const grayed = isGrayed(pl)
            const unconfigured = Boolean(on && !pl.core && pl.needCred && !aiConfigured)
            return (
              <div
                key={pl.key}
                className="ds-card"
                style={{ padding: '13px 15px', opacity: grayed ? 0.5 : 1 }}
              >
                <div className="flex items-center gap-3">
                  <span
                    style={{
                      color: on && !grayed ? 'rgb(var(--c-accent))' : 'rgb(var(--ink-fg-2))',
                      flexShrink: 0
                    }}
                  >
                    <Icon name={pl.icon} size={18} fill={pl.icon === 'spark'} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[14px] font-semibold text-ink-fg">{pl.name}</span>
                      {pl.core && on && <span className="pill pill-ok">已连接</span>}
                      {unconfigured && (
                        <span className="pill pill-warn">
                          <Icon name="alert" size={10} /> 未配置
                        </span>
                      )}
                      {pl.extDep && on && !pl.core && (
                        <span className="pill pill-info">安装引导</span>
                      )}
                    </div>
                    <div className="text-[12px] text-ink-fg-2 mt-1 leading-snug">
                      {grayed ? (
                        <span className="text-warn">{grayReason(pl)}</span>
                      ) : pl.core && !on ? (
                        '还没有连接 Notion，邮件只保存在这台电脑上。之后可以在「设置 → 账户与同步」里连接。'
                      ) : (
                        pl.desc
                      )}
                    </div>
                    {on && pl.needCred && (
                      <div className="text-[12px] text-ink-fg-2 mt-1 leading-snug">
                        还要在「设置 → 模型与 AI」里确认默认模型和它的密钥，才会开始处理邮件。
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <Toggle
                      aria-label={pl.name}
                      on={Boolean(on)}
                      disabled={pl.core || grayed}
                      onChange={() => toggle(pl.key)}
                    />
                  </div>
                </div>
              </div>
            )
          })}
        </div>
        <div className="mt-4">
          <Banner kind="info">这里的开关在退出并重新打开 MailAgent 之后生效。</Banner>
        </div>
      </div>
      <WizFooter onBack={onBack} onNext={onNext} nextLabel="完成设置" nextIcon="arrowRight" />
    </>
  )
}
