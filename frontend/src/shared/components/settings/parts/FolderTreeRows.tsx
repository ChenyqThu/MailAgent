// Folder tree row, inline create/rename row, and P5 cleanup prompt UI extracted from FolderPicker.

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type { FolderInfo, FolderTreeNode } from '@shared/api/types'
import {
  Check,
  EllipsisIcon,
  FolderIcon,
  FolderPlusIcon,
  InboxIcon,
  LockIcon,
  PencilIcon,
  SendIcon,
  Trash2,
  TriangleAlert,
  X
} from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Checkbox } from '@shared/components/ui/checkbox'
import { CollapseChevron } from '@shared/components/ui/collapsible'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { Popmenu } from '@shared/components/ui/Popmenu'
import { StatusText } from '@shared/components/ui/StatusText'
import { cn } from '@shared/lib/cn'

// 大文件夹阈值 — 超过则展示「较大」徽标 + 首次同步较慢提示 (照 mockup ① · §4)。
const LARGE_FOLDER_THRESHOLD = 1000

/** system folder 图标 — special_use / INBOX 用对应图标, 其余 fallback Folder。 */
function systemIcon(node: FolderInfo): React.ReactNode {
  const Icon =
    node.special_use === '\\sent'
      ? SendIcon
      : node.imap_name.toUpperCase() === 'INBOX'
        ? InboxIcon
        : FolderIcon
  return <Icon size={15} active={false} className="shrink-0 text-ink-fg-2" />
}

// 管理操作 (P4) — inline 输入态: create(在 parent 下新建) / rename(改本节点)。
export type EditState =
  | { mode: 'create'; parentImapName: string | null; value: string }
  | { mode: 'rename'; imapName: string; value: string }

export interface ManageHandlers {
  /** 当前打开 ⋯ 菜单的 imap_name (null = 全关)。 */
  menuFor: string | null
  /** 当前 inline 编辑态 (null = 无)。 */
  edit: EditState | null
  /** 编辑提交中 (新建/重命名) 锁输入。 */
  editBusy: boolean
  onOpenMenu: (imapName: string | null) => void
  onStartCreate: (parentImapName: string) => void
  onStartRename: (node: FolderTreeNode) => void
  onRequestDelete: (node: FolderTreeNode) => void
  onEditChange: (value: string) => void
  onEditSubmit: () => void
  onEditCancel: () => void
}

// P5 — inline 清理提示 props。
export interface CleanupRowHandlers {
  /** 当前待确认清理的 imap_name 集合。 */
  cleanupPrompts: ReadonlySet<string>
  onCleanup: (imapName: string, displayName: string) => void
  onDismissCleanup: (imapName: string) => void
}

export interface FolderRowProps {
  node: FolderTreeNode
  depth: number
  selected: ReadonlySet<string>
  expanded: ReadonlySet<string>
  onToggleSelect: (imapName: string) => void
  onToggleExpand: (imapName: string) => void
  manage: ManageHandlers
  cleanup: CleanupRowHandlers
}

/** inline 输入行 (新建子文件夹 / 重命名)。勾/叉确认。 */
function InlineEditRow({
  depth,
  value,
  placeholder,
  busy,
  icon,
  onChange,
  onSubmit,
  onCancel
}: {
  depth: number
  value: string
  placeholder: string
  busy: boolean
  icon: React.ReactNode
  onChange: (v: string) => void
  onSubmit: () => void
  onCancel: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const indentPx = depth * 22
  // inline 编辑刚由用户主动触发 → mount 时聚焦 + 全选 (ref+effect, 不用 autoFocus
  // 属性以满足 jsx-a11y 与 React 受控聚焦时机)。
  const inputRef = React.useRef<HTMLInputElement>(null)
  React.useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])
  return (
    <div className="flex items-center gap-2 py-1.5" style={{ paddingLeft: `${indentPx}px` }}>
      <span className="shrink-0 w-4 h-4" aria-hidden="true" />
      <span className="shrink-0 w-4 h-4" aria-hidden="true" />
      {icon}
      <Input
        ref={inputRef}
        value={value}
        placeholder={placeholder}
        disabled={busy}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          if (e.key === 'Enter') onSubmit()
          else if (e.key === 'Escape') onCancel()
        }}
        className="h-7 min-w-0 flex-1"
      />
      <HoverTip asChild text={t('common.save')}>
        <Button
          variant="ghost"
          size="sm"
          onClick={onSubmit}
          disabled={value.trim() === ''}
          pending={busy}
          aria-label={t('common.save')}
          className="size-7 shrink-0 px-0"
        >
          <Check />
        </Button>
      </HoverTip>
      <HoverTip asChild text={t('common.cancel')}>
        <Button
          variant="ghost"
          size="sm"
          onClick={onCancel}
          disabled={busy}
          aria-label={t('common.cancel')}
          className="size-7 shrink-0 px-0 text-ink-fg-2"
        >
          <X />
        </Button>
      </HoverTip>
    </div>
  )
}

/** 单行 + 递归子节点。系统文件夹: lock 灰态不可选; 自定义: checkbox + count + 大徽标
 *  + 行尾 ⋯ 管理菜单 (P4, hover 显)。 */
export function FolderRow({
  node,
  depth,
  selected,
  expanded,
  onToggleSelect,
  onToggleExpand,
  manage,
  cleanup
}: FolderRowProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const hasChildren = node.children.length > 0
  const isOpen = expanded.has(node.imap_name)
  const isChecked = selected.has(node.imap_name)
  const isLarge = (node.message_count ?? 0) > LARGE_FOLDER_THRESHOLD
  // 缩进: 22px / 层 (照 mockup f-ind 宽度)。chevron 占位让叶子与父对齐。
  const indentPx = depth * 22

  const isRenaming = manage.edit?.mode === 'rename' && manage.edit.imapName === node.imap_name
  const isCreatingHere =
    manage.edit?.mode === 'create' && manage.edit.parentImapName === node.imap_name
  const menuOpen = manage.menuFor === node.imap_name
  const menuTriggerRef = React.useRef<HTMLButtonElement>(null)

  // 重命名态: 整行替换为 inline 输入 (预填当前名)。
  if (isRenaming && manage.edit) {
    return (
      <InlineEditRow
        depth={depth}
        value={manage.edit.value}
        placeholder={t('settings.folder.picker.manage.renamePlaceholder', {
          defaultValue: '文件夹名称'
        })}
        busy={manage.editBusy}
        icon={<PencilIcon size={15} active={false} className="shrink-0 text-ink-fg-2" />}
        onChange={manage.onEditChange}
        onSubmit={manage.onEditSubmit}
        onCancel={manage.onEditCancel}
      />
    )
  }

  return (
    <>
      <div
        className={cn(
          'group/frow relative flex items-center gap-2 py-2',
          // 悬停底色用伪元素向两侧探出 8px，文字仍和小节标题左对齐。
          !node.is_system && [
            'isolate before:absolute before:-inset-x-2 before:inset-y-0 before:-z-10',
            'before:rounded-[var(--r-ctl)] before:transition-colors before:duration-fast',
            'hover:before:bg-ink-fg/[0.04]'
          ]
        )}
        style={{ paddingLeft: `${indentPx}px` }}
      >
        {/* checkbox / lock */}
        {node.is_system ? (
          <HoverTip
            asChild
            text={t('settings.folder.picker.systemLockTip', {
              defaultValue: '系统文件夹 · 始终同步'
            })}
          >
            <span className="inline-flex size-4 shrink-0 items-center justify-center text-ink-fg-3">
              <LockIcon size={13} active={false} />
            </span>
          </HoverTip>
        ) : (
          <Checkbox
            checked={isChecked}
            onCheckedChange={() => onToggleSelect(node.imap_name)}
            aria-label={node.display_name}
            // 原生勾选框只认空格，回车也要能勾。
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return
              e.preventDefault()
              onToggleSelect(node.imap_name)
            }}
          />
        )}

        {/* expand chevron (有子才可点, 叶子占位对齐) */}
        {hasChildren ? (
          <HoverTip
            asChild
            text={
              isOpen
                ? t('settings.folder.picker.collapse', { defaultValue: '收起' })
                : t('settings.folder.picker.expand', { defaultValue: '展开' })
            }
          >
            <button
              type="button"
              onClick={() => onToggleExpand(node.imap_name)}
              aria-label={
                isOpen
                  ? t('settings.folder.picker.collapse', { defaultValue: '收起' })
                  : t('settings.folder.picker.expand', { defaultValue: '展开' })
              }
              aria-expanded={isOpen}
              className={cn(
                'relative inline-flex size-4 shrink-0 items-center justify-center rounded-[var(--r-small)]',
                'text-ink-fg-2 transition-colors duration-fast hover:text-ink-fg',
                'after:absolute after:-inset-1 after:content-[""]',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70'
              )}
            >
              <CollapseChevron expanded={isOpen} size={14} />
            </button>
          </HoverTip>
        ) : (
          <span className="shrink-0 w-4 h-4" aria-hidden="true" />
        )}

        {/* folder icon */}
        {node.is_system ? (
          systemIcon(node)
        ) : (
          <FolderIcon size={15} active={false} className="shrink-0 text-ink-fg-2" />
        )}

        {/* name */}
        <span
          className={cn(
            'min-w-0 flex-1 truncate text-body',
            node.is_system ? 'text-ink-fg-2' : 'text-ink-fg'
          )}
        >
          {node.display_name}
        </span>

        {/* count */}
        {typeof node.message_count === 'number' ? (
          <span className="shrink-0 text-aux tabular-nums text-ink-fg-2">
            {node.message_count.toLocaleString(i18n?.language || undefined)}
          </span>
        ) : null}

        {/* large badge */}
        {isLarge && !node.is_system ? (
          <HoverTip
            asChild
            text={t('settings.folder.picker.largeTip', {
              defaultValue: '超过 1000 封，首次同步可能较慢'
            })}
          >
            <StatusText tone="warn" className="shrink-0">
              {t('settings.folder.picker.large', { defaultValue: '较大' })}
            </StatusText>
          </HoverTip>
        ) : null}

        {/* system state label */}
        {node.is_system ? (
          <span className="shrink-0 text-aux text-ink-fg-2">
            {t('settings.folder.picker.systemState', { defaultValue: '系统 · 始终同步' })}
          </span>
        ) : null}

        {/* ⋯ 管理菜单 (P4) — hover / 键盘聚焦时显 (菜单打开时常驻); 系统文件夹禁用 + tooltip。 */}
        <HoverTip
          asChild
          text={
            node.is_system
              ? t('settings.folder.picker.manage.systemHint', {
                  defaultValue: '系统文件夹不可修改'
                })
              : t('settings.folder.picker.manage.menuLabel', { defaultValue: '管理文件夹' })
          }
        >
          <Button
            ref={menuTriggerRef}
            variant="ghost"
            size="sm"
            aria-label={t('settings.folder.picker.manage.menuLabel', {
              defaultValue: '管理文件夹'
            })}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-disabled={node.is_system || undefined}
            onClick={() => {
              if (!node.is_system) manage.onOpenMenu(menuOpen ? null : node.imap_name)
            }}
            className={cn(
              // 负外边距：按钮不撑高这一行。
              '-my-1 size-7 shrink-0 px-0',
              node.is_system
                ? 'cursor-not-allowed text-ink-fg-3 opacity-40 hover:bg-transparent hover:text-ink-fg-3'
                : menuOpen
                  ? 'bg-ink-3 text-ink-fg'
                  : 'text-ink-fg-2 opacity-0 focus-visible:opacity-100 group-hover/frow:opacity-100'
            )}
          >
            <EllipsisIcon />
          </Button>
        </HoverTip>

        {!node.is_system ? (
          <Popmenu
            open={menuOpen}
            onClose={() => manage.onOpenMenu(null)}
            ariaLabel={t('settings.folder.picker.manage.menuLabel', {
              defaultValue: '管理文件夹'
            })}
            items={[
              {
                kind: 'action',
                id: 'newChild',
                label: t('settings.folder.picker.manage.newChild', {
                  defaultValue: '新建子文件夹'
                }),
                icon: <FolderPlusIcon size={14} />,
                onSelect: () => manage.onStartCreate(node.imap_name)
              },
              {
                kind: 'action',
                id: 'rename',
                label: t('settings.folder.picker.manage.rename', { defaultValue: '重命名' }),
                icon: <PencilIcon size={14} />,
                onSelect: () => manage.onStartRename(node)
              },
              { kind: 'separator', id: 'sep' },
              {
                kind: 'action',
                id: 'delete',
                label: t('settings.folder.picker.manage.delete', { defaultValue: '删除' }),
                icon: <Trash2 size={14} />,
                tone: 'danger',
                onSelect: () => manage.onRequestDelete(node)
              }
            ]}
            triggerRef={menuTriggerRef}
            portal
            align="end"
            width={200}
          />
        ) : null}
      </div>

      {hasChildren && isOpen
        ? node.children.map((child) => (
            <FolderRow
              key={child.imap_name}
              node={child}
              depth={depth + 1}
              selected={selected}
              expanded={expanded}
              onToggleSelect={onToggleSelect}
              onToggleExpand={onToggleExpand}
              manage={manage}
              cleanup={cleanup}
            />
          ))
        : null}

      {/* inline 新建子文件夹行 — 在本节点的子列表末尾 (depth+1)。 */}
      {isCreatingHere && manage.edit ? (
        <InlineEditRow
          depth={depth + 1}
          value={manage.edit.value}
          placeholder={t('settings.folder.picker.manage.newChildPlaceholder', {
            defaultValue: '子文件夹名称'
          })}
          busy={manage.editBusy}
          icon={<FolderPlusIcon size={15} active={false} className="shrink-0 text-ink-fg-2" />}
          onChange={manage.onEditChange}
          onSubmit={manage.onEditSubmit}
          onCancel={manage.onEditCancel}
        />
      ) : null}

      {/* P5 — 本地副本清理提示。仅自定义文件夹 + 有 pending 清理请求时渲染。 */}
      {!node.is_system && cleanup.cleanupPrompts.has(node.imap_name) ? (
        <div
          className="flex items-center gap-2 py-1.5"
          style={{ paddingLeft: `${depth * 22 + 24}px` }}
          role="group"
          aria-label={t('settings.folder.picker.manage.cleanupPrompt', {
            defaultValue: '也清理本地副本？'
          })}
        >
          <TriangleAlert size={14} className="shrink-0 text-warn" aria-hidden="true" />
          <span className="min-w-0 flex-1 text-aux text-ink-fg-2">
            {typeof node.message_count === 'number' && node.message_count > 0
              ? t('settings.folder.picker.manage.cleanupHint', {
                  defaultValue: '仅删本地已同步的 {count} 封副本，不删 Exchange 文件夹/邮件',
                  count: node.message_count
                })
              : t('settings.folder.picker.manage.cleanupHintNoCount', {
                  defaultValue: '仅删本地已同步副本，不删 Exchange 文件夹/邮件'
                })}
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => cleanup.onDismissCleanup(node.imap_name)}
            className="shrink-0"
          >
            {t('settings.folder.picker.manage.cleanupKeep', { defaultValue: '保留' })}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => cleanup.onCleanup(node.imap_name, node.display_name)}
            className="shrink-0 text-fail hover:text-fail"
          >
            <Trash2 />
            {t('settings.folder.picker.manage.cleanupDo', { defaultValue: '清理' })}
          </Button>
        </div>
      ) : null}
    </>
  )
}
