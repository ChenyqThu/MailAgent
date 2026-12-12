// Onboarding step 2: Mail source selection (DavMail vs AppleScript / Outlook).

import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'

import { detectUiPlatform } from '@shared/lib/mailBackend'

import { Banner, Icon, moveRadio, radioProps, WizFooter } from '../components'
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
  /** 眉标，由步骤序号生成（「第 n 步 · 标题」）。 */
  eyebrow: string
}

export function StepBackend({
  backend,
  setBackend,
  davAck,
  setDavAck,
  comAck,
  setComAck,
  onNext,
  onBack,
  eyebrow
}: StepBackendProps): React.JSX.Element {
  // 还没确认时保持展开：确认是继续的前提，返回上一步再回来也要看得见。
  const [advOpen, setAdvOpen] = useState(() => backend === 'davmail' && !davAck)
  // 平台双卡 (owner 2026-08-13 拍板, 单源 @shared/lib/mailBackend):
  //   mac = AppleScript(推荐) + DavMail; win = Outlook 本机(推荐) + DavMail。
  const isWin = detectUiPlatform() === 'win32'
  const options: BackendKind[] = [isWin ? 'outlook_com' : 'applescript', 'davmail']
  const select = (next: BackendKind): void => {
    setBackend(next)
    if (next === 'davmail') setAdvOpen(true)
  }
  const canNext =
    backend === 'applescript' ||
    (backend === 'davmail' && davAck) ||
    (backend === 'outlook_com' && comAck)
  const ackRef = useRef<HTMLButtonElement>(null)
  const proceed = (): void => {
    if (canNext) return onNext()
    flushSync(() => setAdvOpen(true))
    ackRef.current?.focus()
  }

  // DavMail 卡两平台共用同一 JSX (mac 渲染树零变化)。
  const davmailCard = (
    <button
      {...radioProps(backend === 'davmail')}
      onClick={() => select('davmail')}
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
            <span className="pill pill-info">Microsoft 365</span>
            <span className="pill pill-warn">Beta</span>
          </div>
          <div className="text-[13px] text-ink-fg-1 mt-1 leading-snug">
            适合公司或学校的 Microsoft 365 邮箱。下一步可以一键安装 DavMail，并按提示登录账号。
          </div>
        </div>
      </div>
    </button>
  )

  return (
    <>
      <div className="wiz-body scrollbar-thin step-enter">
        <div className="eyebrow">{eyebrow}</div>
        <h1 className="wiz-h1">选择邮件源</h1>
        <p className="wiz-lede">
          {isWin
            ? '决定 MailAgent 如何读写你的邮件。推荐使用本机 Outlook，不用另外安装软件。'
            : '决定 MailAgent 如何读写你的邮件。个人使用推荐 AppleScript，不用额外配置。'}
        </p>

        <div
          role="radiogroup"
          aria-label="邮件源"
          onKeyDown={(e) => moveRadio(e, options, backend, select)}
          className="flex flex-col gap-3 mt-6"
        >
          {isWin ? (
            <button
              {...radioProps(backend === 'outlook_com')}
              onClick={() => select('outlook_com')}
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
                    使用本机 Outlook 里已登录的账户读写邮件。需要已安装并登录经典版
                    Outlook。
                  </div>
                </div>
              </div>
            </button>
          ) : (
            <button
              {...radioProps(backend === 'applescript')}
              onClick={() => select('applescript')}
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
                    使用你在 Mail.app 里已登录的账户读写邮件。需要「完全磁盘访问」权限，下一步会检查。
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
                  需要<span className="text-ink-fg">经典版 Outlook</span>。新版「New
                  Outlook」不允许其他程序读取邮件，所以不支持。
                </li>
                <li>同步期间请保持 Outlook 运行并已登录邮箱账户。</li>
                <li>
                  首次运行时 Outlook 会弹出「有程序正尝试访问」的提示，
                  请点「允许访问」，并选择最长的时长。
                </li>
              </ul>
              {/* 整行单 button — 镜像 davmail 合规勾选的可点性修复 (方块+文字都可点)。 */}
              <button
                ref={ackRef}
                type="button"
                className="flex w-full items-center gap-2.5 mt-3 cursor-pointer select-none text-left"
                onClick={() => setComAck(!comAck)}
                role="checkbox"
                aria-checked={comAck}
              >
                <span className={`cb ${comAck ? 'cb-on' : ''}`} />
                <span className="text-[13px] text-ink-fg">
                  我已确认本机安装的是经典版 Outlook，并了解上面的使用条件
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
              {advOpen ? '收起说明' : '查看接入方式与合规说明'}
            </button>
            {advOpen && (
              <div className="mt-3">
                <Banner kind="warn">
                  <div className="font-semibold text-[13px] mb-1.5">接入方式与合规说明</div>
                  <ul
                    className="text-aux text-ink-fg-1 leading-relaxed space-y-1.5"
                    style={{ listStyle: 'disc', paddingLeft: 16 }}
                  >
                    <li>
                      <span className="text-ink-fg">官方 Microsoft 365 接入</span>
                      ：使用微软正式开放的接口，公司可能要求 IT 管理员先批准。
                    </li>
                    <li>
                      <span className="text-ink-fg">Outlook 桌面模拟</span>
                      ：不需要管理员批准，但可能不符合公司的 IT 规定，只适合个人试用。
                    </li>
                    <li>
                      DavMail 需要 Java 11 或更高版本。这台电脑上没有时，下一步可以自动下载一份给它单独使用。
                    </li>
                  </ul>
                  {/* 整行单 button: 点方块或文字都能勾 (原 label+span 只有 14px 方块
                      可点、文字无反应 → 勾不上 → canNext 永 false 卡死)。 */}
                  <button
                    ref={ackRef}
                    type="button"
                    className="flex w-full items-center gap-2.5 mt-3 cursor-pointer select-none text-left"
                    onClick={() => setDavAck(!davAck)}
                    role="checkbox"
                    aria-checked={davAck}
                  >
                    <span className={`cb ${davAck ? 'cb-on' : ''}`} />
                    <span className="text-[13px] text-ink-fg">
                      我已了解这两种接入方式的前提与合规要求
                    </span>
                  </button>
                </Banner>
              </div>
            )}
          </div>
        )}
      </div>
      <WizFooter
        onBack={onBack}
        onNext={proceed}
        blockedReason={canNext ? undefined : '勾选上方的确认后才能继续'}
      />
    </>
  )
}
