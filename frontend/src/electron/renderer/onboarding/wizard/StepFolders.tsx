// Onboarding step 3.5 (davmail-only): Custom folder selection.

import { useCallback, useEffect, useRef, useState } from 'react'

import type { FolderInfo, FolderTreeNode } from '@shared/api/types'

import { Banner, Icon, WizFooter } from '../components'
import * as ipc from '../ipc'
import { collectSystemImapNames } from './types'

/* ─── Step 3.5 · 选择要同步的文件夹 (多文件夹同步 P4, davmail-only) ──────────────
   邮箱配置 (StepConfig commitConfig 已起后端) 之后插一步。临摹 wiz-body 版式 +
   FolderPicker 的树渲染 (缩进 + 展开/收起)。系统文件夹默认选中并锁定; 自定义默认全
   不选; 大文件夹轻量提示。底部 [跳过](弱) + [继续](coral), 强调可跳过 —— 整步可跳过
   (拉取失败 / 非 davmail / 用户不想选), 不阻塞 onboarding。此步不放管理操作 (保持简洁)。

   注: onboarding 是 Chinese-only 移植原型 (全部 7 步硬编码中文, 无 i18n), 本步保持同一
   约定以维持隔离一致性; FolderPicker (设置页) 才走双语 t()。 */

const ONBOARDING_LARGE_FOLDER_THRESHOLD = 1000

interface OnboardingFolderRowProps {
  node: FolderTreeNode
  depth: number
  selected: ReadonlySet<string>
  expanded: ReadonlySet<string>
  onToggle: (imapName: string) => void
  onToggleExpand: (imapName: string) => void
}

/** onboarding 文件夹树单行 — 临摹 FolderPicker.FolderRow, 但不含管理 ⋯ 菜单 (引导简洁)。 */
function OnboardingFolderRow({
  node,
  depth,
  selected,
  expanded,
  onToggle,
  onToggleExpand
}: OnboardingFolderRowProps): React.JSX.Element {
  const hasChildren = node.children.length > 0
  const isOpen = expanded.has(node.imap_name)
  const isChecked = selected.has(node.imap_name)
  const isLarge = (node.message_count ?? 0) > ONBOARDING_LARGE_FOLDER_THRESHOLD
  const indentPx = depth * 22

  return (
    <>
      <div
        className="flex items-center gap-2 px-3 py-2"
        style={{ paddingLeft: `${12 + indentPx}px`, opacity: node.is_system ? 0.75 : 1 }}
      >
        {node.is_system ? (
          <span
            className="shrink-0 inline-flex items-center justify-center w-4 h-4 rounded-[4px] bg-ink-3 border border-ink-border-soft text-ink-fg-3"
            title="系统文件夹 · 默认同步"
          >
            <Icon name="lock" size={9} />
          </span>
        ) : (
          <button
            type="button"
            role="checkbox"
            aria-checked={isChecked}
            aria-label={node.display_name}
            onClick={() => onToggle(node.imap_name)}
            className={`shrink-0 inline-flex items-center justify-center w-4 h-4 rounded-[4px] border transition-colors ${
              isChecked
                ? 'border-transparent text-ink-fg'
                : 'bg-transparent border-ink-border hover:border-ink-fg-2'
            }`}
            style={
              isChecked
                ? { background: 'rgb(var(--c-accent))', color: 'rgb(var(--c-accent-fg))' }
                : undefined
            }
          >
            {isChecked ? <Icon name="check" size={11} sw={3} /> : null}
          </button>
        )}

        {hasChildren ? (
          <button
            type="button"
            onClick={() => onToggleExpand(node.imap_name)}
            aria-label={isOpen ? '收起' : '展开'}
            aria-expanded={isOpen}
            className="shrink-0 inline-flex items-center justify-center w-4 h-4 rounded text-ink-fg-2 hover:text-ink-fg"
          >
            <Icon
              name="chevron"
              size={12}
              style={{
                transition: 'transform var(--dur-fast, 120ms)',
                transform: isOpen ? 'rotate(90deg)' : undefined
              }}
            />
          </button>
        ) : (
          <span className="shrink-0 w-4 h-4" aria-hidden="true" />
        )}

        <span className="text-ink-fg-2 shrink-0">
          <Icon
            name={
              node.is_system
                ? node.special_use === '\\sent'
                  ? 'send'
                  : node.imap_name.toUpperCase() === 'INBOX'
                    ? 'inbox'
                    : 'folder'
                : 'folder'
            }
            size={14}
          />
        </span>
        <span className="flex-1 min-w-0 truncate text-[13px] text-ink-fg">{node.display_name}</span>

        {typeof node.message_count === 'number' ? (
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-fg-2">
            {node.message_count.toLocaleString()}
          </span>
        ) : null}

        {isLarge && !node.is_system ? (
          <span className="shrink-0 inline-flex items-center gap-1 px-1.5 py-px rounded text-[10px] font-mono bg-warn/15 text-warn">
            <Icon name="clock" size={10} /> 首次同步较慢
          </span>
        ) : null}

        {node.is_system ? (
          <span className="shrink-0 text-[11px] text-ink-fg-3">默认 · 已锁定</span>
        ) : null}
      </div>

      {hasChildren && isOpen
        ? node.children.map((child) => (
            <OnboardingFolderRow
              key={child.imap_name}
              node={child}
              depth={depth + 1}
              selected={selected}
              expanded={expanded}
              onToggle={onToggle}
              onToggleExpand={onToggleExpand}
            />
          ))
        : null}
    </>
  )
}

export interface StepFoldersProps {
  /** 仅 davmail 渲染本步 (OnboardingRoot 在 applescript 时跳过)。 */
  onNext: () => void
  onBack: () => void
  eyebrow: string
}

export function StepFolders({ onNext, onBack, eyebrow }: StepFoldersProps): React.JSX.Element {
  // null = 加载中; [] 视情况为空态; 'gated'/'error' 走可跳过降级。
  const [tree, setTree] = useState<FolderTreeNode[] | null>(null)
  const [folders, setFolders] = useState<FolderInfo[]>([])
  const [phase, setPhase] = useState<'loading' | 'ready' | 'gated' | 'error'>('loading')
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const alive = useRef(true)
  // ~8s hang 兜底 (twin of StepFDA/StepConfig): discover 走 IMAP LIST 可能 hang →
  // 降级到 error 态 (仍可跳过), 不把用户钉死在 spinner。
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 每次获取一个编号：重新获取之后，上一次的迟到结果不再覆盖新列表和已勾选的项。
  const loadId = useRef(0)

  const load = useCallback((): void => {
    const id = ++loadId.current
    const current = (): boolean => alive.current && id === loadId.current
    setPhase('loading')
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      if (!current()) return
      setPhase((p) => (p === 'loading' ? 'error' : p))
    }, 8000)
    const clearTimer = (): void => {
      if (current() && timer.current) {
        clearTimeout(timer.current)
        timer.current = null
      }
    }
    // counts:false (issue #45) — 大邮箱逐文件夹 STATUS 分钟级, 带计数必超上面 8s
    // 兜底把本步钉死在 error 态; 树选择不依赖计数, count 缺失渲染已 null-safe。
    void ipc
      .discoverFolders(false)
      .then((res) => {
        if (!current()) return
        setFolders(res.folders)
        setTree(res.tree)
        // 系统文件夹默认选中并锁定; 自定义默认全不选 (whitelist 在 onboarding 不预选)。
        setSelected(collectSystemImapNames(res.folders))
        setPhase('ready')
      })
      .catch((e: unknown) => {
        if (!current()) return
        const code = (e as { code?: string } | null)?.code
        // 非 davmail 后端 (E_INVALID_ARG) → 门控态 (理论上 applescript 不渲染本步, 兜底)。
        setPhase(code === 'E_INVALID_ARG' ? 'gated' : 'error')
      })
      .finally(clearTimer)
  }, [])

  useEffect(() => {
    alive.current = true
    // 初始就是 'loading'，这里的同步 setState 只在重新获取时才有变化。
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load()
    return () => {
      alive.current = false
      if (timer.current) clearTimeout(timer.current)
    }
  }, [load])

  const toggle = (imapName: string): void =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(imapName)) next.delete(imapName)
      else next.add(imapName)
      return next
    })

  const toggleExpand = (imapName: string): void =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(imapName)) next.delete(imapName)
      else next.add(imapName)
      return next
    })

  // 「继续」: 把已选的自定义文件夹 (排除系统) 存白名单, 然后进 StepSync。
  // 系统文件夹由后端 SYNC_MAILBOXES 处理, 不进 SYNC_FOLDERS 白名单。
  const proceed = (): void => {
    if (saving) return
    // 列表没拿到就没有可保存的选择，不写名单。
    if (phase !== 'ready') return onNext()
    const systemSet = collectSystemImapNames(folders)
    const custom = Array.from(selected).filter((n) => !systemSet.has(n))
    // 没有自定义勾选 = 等价跳过, 但仍显式写空白名单以收敛状态。
    setSaving(true)
    void ipc
      .setFolderWhitelist(custom)
      .then(
        () => true,
        () => false
      )
      .then((saved) => {
        if (!alive.current) return
        setSaving(false)
        if (saved) onNext()
        else setSaveFailed(true)
      })
  }

  const customCount = tree
    ? folders.filter((f) => !f.is_system && selected.has(f.imap_name)).length
    : 0

  return (
    <>
      <div className="wiz-body scrollbar-thin step-enter">
        <div className="eyebrow">{eyebrow}</div>
        <h1 ref={titleRef} tabIndex={-1} className="wiz-h1">
          选择要同步的文件夹
        </h1>
        <p className="wiz-lede">
          除了收件箱和发件箱，还可以勾选其他要同步的文件夹。新勾选的文件夹在退出并重新打开 MailAgent
          之后开始同步。之后可以在「设置 → 账户与同步」里修改。
        </p>

        {phase === 'loading' && (
          <div className="ds-card ds-card-pad mt-6 flex items-center justify-center gap-2 text-ink-fg-2">
            <Icon name="refresh" size={15} cls="spin" /> 正在获取文件夹列表…
          </div>
        )}

        {phase === 'gated' && (
          <div className="mt-6">
            <Banner kind="info" icon="folder">
              只有使用 DavMail 时才能选择文件夹。当前的邮件后端不需要选，点「继续」即可。
            </Banner>
          </div>
        )}

        {phase === 'error' && (
          <div className="mt-6">
            <Banner kind="warn" icon="alert">
              <div>
                暂时拿不到文件夹列表，DavMail
                可能还在启动。可以点「重新获取列表」，也可以先跳过，之后在「设置 →
                账户与同步」里选择。
              </div>
              <button
                type="button"
                className="btn-sec mt-2.5"
                onClick={() => {
                  // 按钮会随列表状态卸载，先把焦点交给标题。
                  titleRef.current?.focus()
                  load()
                }}
              >
                <Icon name="refresh" size={13} /> 重新获取列表
              </button>
            </Banner>
          </div>
        )}

        {phase === 'ready' && tree && tree.length === 0 && (
          <div className="mt-6">
            <Banner kind="info" icon="folder">
              你的邮箱里没有收件箱和发件箱以外的文件夹，点「继续」即可。
            </Banner>
          </div>
        )}

        {phase === 'ready' && tree && tree.length > 0 && (
          <>
            <div className="ds-card mt-6 overflow-hidden">
              <div className="max-h-72 overflow-y-auto scrollbar-thin divide-y divide-ink-border-soft/60">
                {tree.map((node) => (
                  <OnboardingFolderRow
                    key={node.imap_name}
                    node={node}
                    depth={0}
                    selected={selected}
                    expanded={expanded}
                    onToggle={toggle}
                    onToggleExpand={toggleExpand}
                  />
                ))}
              </div>
            </div>
            <p className="text-[12px] text-ink-fg-2 mt-3 font-mono">
              已选 {customCount} 个自定义文件夹（收件箱 / 发件箱始终同步）。
            </p>
          </>
        )}

        {saveFailed && (
          <div className="mt-5" role="alert">
            <Banner kind="fail">
              <div>
                没能保存你选的文件夹。可以重试，或先跳过，之后在「设置 → 账户与同步」里重新选择。
              </div>
              <div className="flex flex-wrap gap-2 mt-2.5">
                <button type="button" className="btn-sec" onClick={proceed}>
                  {saving ? '正在重试…' : '重试保存'}
                </button>
                <button type="button" className="btn-sec" onClick={onNext} disabled={saving}>
                  先跳过，稍后再选
                </button>
              </div>
            </Banner>
          </div>
        )}
      </div>
      <WizFooter
        onBack={saving ? null : onBack}
        secondary={
          saveFailed ? null : (
            <button type="button" className="btn-link" onClick={onNext} disabled={saving}>
              跳过（仅同步收件箱 / 发件箱）
            </button>
          )
        }
        onNext={proceed}
        nextLabel={saving ? '保存中…' : '继续'}
        busy={saving}
      />
    </>
  )
}
