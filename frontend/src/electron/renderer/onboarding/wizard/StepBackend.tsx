// Onboarding step 2: Mail backend selection (DavMail vs AppleScript).

import { useRef, useState } from 'react'

import { detectUiPlatform } from '@shared/lib/mailBackend'

import { Banner, Icon, WizFooter } from '../components'
import type { BackendKind } from '../ipc'

/* ─── Step 2 · Backend selection ───────────────────────────────────────────── */
export interface StepBackendProps {
  backend: BackendKind
  setBackend: (b: BackendKind) => void
  davAck: boolean
  setDavAck: (v: boolean) => void
  /** outlook_com (Windows) 前提确认勾选 — 镜像 davAck 的角色。 */
  comAck: boolean
  setComAck: (v: boolean) => void
  onNext: () => void
  onBack: () => void
}

export function StepBackend({
  backend,
  setBackend,
  davAck,
  setDavAck,
  comAck,
  setComAck,
  onNext,
  onBack
}: StepBackendProps): React.JSX.Element {
  const [advOpen, setAdvOpen] = useState(false)
  // 平台双卡 (owner 2026-08-13 拍板, 单源 @shared/lib/mailBackend):
  //   mac = AppleScript(推荐) + DavMail; win = Outlook 本机(推荐) + DavMail。
  const isWin = detectUiPlatform() === 'win32'
  const options: BackendKind[] = [isWin ? 'outlook_com' : 'applescript', 'davmail']
  const groupRef = useRef<HTMLDivElement>(null)
  const select = (next: BackendKind): void => {
    setBackend(next)
    if (next === 'davmail') setAdvOpen(true)
  }
  const onGroupKeyDown = (e: React.KeyboardEvent): void => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]
    if (step === undefined) return
    e.preventDefault()
    const index = (options.indexOf(backend) + step + options.length) % options.length
    select(options[index])
    groupRef.current?.querySelectorAll<HTMLElement>('[role="radio"]')[index]?.focus()
  }
  /** 单选卡片的语义；Tab 只停在选中的那张上，方向键换选。 */
  const radioProps = (
    kind: BackendKind
  ): Pick<
    React.ButtonHTMLAttributes<HTMLButtonElement>,
    'type' | 'role' | 'aria-checked' | 'tabIndex' | 'onClick'
  > => ({
    type: 'button',
    role: 'radio',
    'aria-checked': backend === kind,
    tabIndex: backend === kind ? 0 : -1,
    onClick: () => select(kind)
  })
  const canNext =
    backend === 'applescript' ||
    (backend === 'davmail' && davAck) ||
    (backend === 'outlook_com' && comAck)

  // DavMail 卡两平台共用同一 JSX (mac 渲染树零变化)。
  const davmailCard = (
    <button
      {...radioProps('davmail')}
      className={`opt-card ${backend === 'davmail' ? 'on' : ''}`}
    >
      <div className="flex items-start gap-3">
        <span className="opt-radio mt-0.5" />
        <span
          className="text-ink-fg-1 mt-0.5"
          style={{ color: backend === 'davmail' ? 'rgb(var(--c-accent))' : undefined }}
        >
          <Icon name="server" size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-[15px] font-semibold text-ink-fg">DavMail</span>
            <span className="pill pill-info">企业 · Microsoft 365 Graph</span>
            <span className="pill pill-warn">Beta</span>
          </div>
          <div className="text-[13px] text-ink-fg-1 mt-1 leading-snug">
            支持 Microsoft 365 官方 Graph (OIDC) 与 Outlook 模拟两种接入方式，下一步可内置一键部署并完成引导式 OAuth 授权。
          </div>
        </div>
      </div>
    </button>
  )

  return (
    <>
      <div className="wiz-body scrollbar-thin step-enter">
        <div className="eyebrow">Step 2 — 后端选择</div>
        <h1 className="wiz-h1">选择邮件后端</h1>
        <p className="wiz-lede">
          {isWin
            ? '决定 MailAgent 如何读写你的邮件。推荐使用本机 Outlook —— 零外部依赖。'
            : '决定 MailAgent 如何读写你的邮件。个人用户推荐 AppleScript —— 零配置、零合规风险。'}
        </p>

        <div
          ref={groupRef}
          role="radiogroup"
          aria-label="邮件后端"
          onKeyDown={onGroupKeyDown}
          className="flex flex-col gap-3 mt-6"
        >
          {isWin ? (
            <button
              {...radioProps('outlook_com')}
              className={`opt-card ${backend === 'outlook_com' ? 'on' : ''}`}
            >
              <div className="flex items-start gap-3">
                <span className="opt-radio mt-0.5" />
                <span
                  className="text-ink-fg-1 mt-0.5"
                  style={{
                    color: backend === 'outlook_com' ? 'rgb(var(--c-accent))' : undefined
                  }}
                >
                  <Icon name="mail" size={18} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[15px] font-semibold text-ink-fg">Outlook（本机）</span>
                    <span className="pill pill-ok">推荐</span>
                  </div>
                  <div className="text-[13px] text-ink-fg-1 mt-1 leading-snug">
                    使用本机 Outlook 里已登录的账户读写邮件。零外部依赖，需已安装并登录 classic
                    Outlook。
                  </div>
                </div>
              </div>
            </button>
          ) : (
            <button
              {...radioProps('applescript')}
              className={`opt-card ${backend === 'applescript' ? 'on' : ''}`}
            >
              <div className="flex items-start gap-3">
                <span className="opt-radio mt-0.5" />
                <span
                  className="text-ink-fg-1 mt-0.5"
                  style={{
                    color: backend === 'applescript' ? 'rgb(var(--c-accent))' : undefined
                  }}
                >
                  <Icon name="mail" size={18} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[15px] font-semibold text-ink-fg">AppleScript</span>
                    <span className="pill pill-ok">推荐</span>
                  </div>
                  <div className="text-[13px] text-ink-fg-1 mt-1 leading-snug">
                    使用你 Mail.app 里已登录的账户读写邮件。零配置，需要上一步授予完全磁盘访问。
                  </div>
                </div>
              </div>
            </button>
          )}

          {davmailCard}
        </div>

        {backend === 'outlook_com' && (
          <div className="mt-3 step-enter">
            <Banner kind="info">
              <div className="font-semibold text-[13px] mb-1.5">使用前请确认</div>
              <ul
                className="text-[12.5px] text-ink-fg-1 leading-relaxed space-y-1.5"
                style={{ listStyle: 'disc', paddingLeft: 16 }}
              >
                <li>
                  需要 <span className="text-ink-fg">classic Outlook</span>（经典版）—— 新版「New
                  Outlook」已移除自动化接口，不受支持。
                </li>
                <li>同步期间请保持 Outlook 运行并已登录邮箱账户。</li>
                <li>
                  首次运行时 Outlook 会弹出「有程序正尝试访问」授权提示（Programmatic
                  Access），请点「允许访问」并选择最长时长。
                </li>
              </ul>
              {/* 整行单 button — 镜像 davmail 合规勾选的可点性修复 (方块+文字都可点)。 */}
              <button
                type="button"
                className="flex w-full items-center gap-2.5 mt-3 cursor-pointer select-none text-left"
                onClick={() => setComAck(!comAck)}
                aria-pressed={comAck}
              >
                <span className={`cb ${comAck ? 'cb-on' : ''}`} />
                <span className="text-[13px] text-ink-fg">
                  我已确认本机安装的是 classic Outlook，并了解上述运行前提
                </span>
              </button>
            </Banner>
          </div>
        )}

        {backend === 'davmail' && (
          <div className="mt-3 step-enter">
            <button
              type="button"
              className="flex items-center gap-1.5 text-[13px] text-ink-fg-2 hover:text-ink-fg transition"
              onClick={() => setAdvOpen(!advOpen)}
            >
              <Icon name={advOpen ? 'x' : 'alert'} size={13} />{' '}
              {advOpen ? '收起合规说明' : '展开合规说明（必读）'}
            </button>
            {advOpen && (
              <div className="mt-3">
                <Banner kind="warn">
                  <div className="font-semibold text-[13px] mb-1.5">接入说明 · 请仔细阅读</div>
                  <ul
                    className="text-aux text-ink-fg-1 leading-relaxed space-y-1.5"
                    style={{ listStyle: 'disc', paddingLeft: 16 }}
                  >
                    <li>
                      提供两种 O365Graph 接入方式：<span className="text-ink-fg">官方 Microsoft 365 Graph（OIDC）</span>（可填公司自建 Entra ID 应用或使用 DavMail 官方默认 Graph OIDC 客户端）与{' '}
                      <span className="text-ink-fg">Outlook 桌面模拟</span>（免 IT 审批，仅限个人评估用途）。
                    </li>
                    <li>
                      Exchange EWS 协议将于 <span className="font-mono text-meta">2026-10-01</span>{' '}
                      关停；MailAgent 内置部署官方 DavMail 7.1.0，默认直接启用{' '}
                      <span className="font-mono text-meta">O365Graph</span> 模式。
                    </li>
                    <li>
                      下一步支持内置一键部署（优先复用本机 Java 11+，缺失时可按需下载便携版 Temurin JRE 21）并引导完成 Microsoft 365 OAuth 授权。
                    </li>
                  </ul>
                  {/* 整行单 button: 点方块或文字都能勾 (原 label+span 只有 14px 方块
                      可点、文字无反应 → 勾不上 → canNext 永 false 卡死)。 */}
                  <button
                    type="button"
                    className="flex w-full items-center gap-2.5 mt-3 cursor-pointer select-none text-left"
                    onClick={() => setDavAck(!davAck)}
                    aria-pressed={davAck}
                  >
                    <span className={`cb ${davAck ? 'cb-on' : ''}`} />
                    <span className="text-[13px] text-ink-fg">
                      我已了解两种接入方式的前提与合规边界，继续配置 DavMail
                    </span>
                  </button>
                </Banner>
              </div>
            )}
          </div>
        )}
      </div>
      <WizFooter onBack={onBack} onNext={onNext} nextDisabled={!canNext} />
    </>
  )
}
