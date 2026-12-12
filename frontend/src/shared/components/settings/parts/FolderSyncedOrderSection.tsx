// Built-in readonly folder reference, synced folder drag-reorder/prefs section, and delete confirm dialog.

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle } from 'lucide-react'

import type { FolderPrefPatch, FolderTreeNode } from '@shared/api/types'
import {
  DragReorderList,
  type ReorderItem,
  type ReorderMessages
} from '@shared/components/ui/DragReorderList'
import type { FolderIconKey } from '@shared/components/icons'
import { ConfirmDialog } from '@shared/components/ui/ConfirmDialog'
import type { FolderPrefValue } from '@shared/hooks/useFolderPrefs'

import {
  BuiltinPrefRows,
  FolderIconButton,
  FolderIconPicker,
  PrefColumnHeader,
  PrefRowIndex,
  PrefRowName,
  PrefToggle,
  type IconPickerAnchor
} from './FolderPrefRows'

interface FolderSyncedOrderSectionProps {
  orderItems: ReorderItem[]
  onReorder: (list: ReorderItem[]) => void
  globalNotify: boolean
  globalAi: boolean
  prefOf: (imapName: string) => FolderPrefValue
  prefBusy: string | null
  savePref: (imapName: string, patch: FolderPrefPatch) => Promise<void>
  iconAnchor: IconPickerAnchor | null
  openIconPicker: (e: React.MouseEvent<HTMLButtonElement>, key: string, displayName: string) => void
  closeIconPicker: () => void
}

/** Built-in readonly folders + synced custom folders drag-reorder & per-folder prefs. */
export function FolderSyncedOrderSection({
  orderItems,
  onReorder,
  globalNotify,
  globalAi,
  prefOf,
  prefBusy,
  savePref,
  iconAnchor,
  openIconPicker,
  closeIconPicker
}: FolderSyncedOrderSectionProps): React.ReactElement | null {
  const { t } = useTranslation()
  const handleReorder = onReorder
  const setIconAnchor = (v: IconPickerAnchor | null): void => {
    if (v === null) closeIconPicker()
  }

  const reorderMessages = React.useMemo<ReorderMessages>(
    () => ({
      listLabel: t('settings.folder.picker.order.listLabel'),
      grip: (label, pos, count, grabbed) =>
        grabbed
          ? t('settings.folder.picker.order.gripGrabbed', {
              label,
              pos,
              count
            })
          : t('settings.folder.picker.order.grip', {
              label,
              pos,
              count
            }),
      grabbed: (label, pos, count) =>
        t('settings.folder.picker.order.grabbed', {
          label,
          pos,
          count
        }),
      dropped: (label, pos, count) =>
        t('settings.folder.picker.order.dropped', {
          label,
          pos,
          count
        }),
      moved: (label, pos, count) =>
        t('settings.folder.picker.order.moved', {
          label,
          pos,
          count
        }),
      cancelled: (label) =>
        t('settings.folder.picker.order.cancelled', {
          label
        })
    }),
    [t]
  )

  if (orderItems.length === 0) return null
  return (
    <>
      {/* 内建邮箱 (只读参照) — 位置固定、不可移除、图标不可换、两个 per-folder
              开关对它们**不生效** (后端 gate 先判 is_custom_folder_mailbox)。列在这里
              是为了看清自定义文件夹接在它们后面。 */}
      {orderItems.length > 0 ? (
        <div className="px-3 py-2.5 border-t border-ink-border-soft">
          <div className="mb-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="text-aux font-medium text-ink-fg">
              {t('settings.folder.picker.pref.builtinTitle')}
            </span>
            <span className="rounded-[3px] border border-ink-border px-1 py-px text-micro text-ink-fg-2">
              {t('settings.folder.picker.pref.builtinReadonly')}
            </span>
            <span className="text-meta text-ink-fg-2">
              {t('settings.folder.picker.pref.builtinHint')}
            </span>
          </div>
          <PrefColumnHeader globalNotify={globalNotify} globalAi={globalAi} />
          <BuiltinPrefRows />
          <p className="mt-1.5 text-meta leading-relaxed text-ink-fg-3">
            {t('settings.folder.picker.pref.builtinNote')}
          </p>
        </div>
      ) : null}
      {/* 已同步文件夹 (排序 task + per-folder 配置) — 数组序 = 侧边栏显示顺序 */}
      {orderItems.length > 0 ? (
        <div className="px-3 py-2.5 border-t border-ink-border-soft">
          <div className="mb-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="text-aux font-medium text-ink-fg">
              {t('settings.folder.picker.order.title')}
            </span>
            <span className="text-meta text-ink-fg-2">
              {t('settings.folder.picker.order.hint')}
            </span>
          </div>
          <p className="mb-2 rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-2.5 py-2 text-meta leading-relaxed text-ink-fg-2">
            {t('settings.folder.picker.pref.archiveNote')}
          </p>
          <PrefColumnHeader globalNotify={globalNotify} globalAi={globalAi} />
          <DragReorderList
            items={orderItems}
            onReorder={handleReorder}
            messages={reorderMessages}
            rowClassName="py-2 pr-3"
            renderItem={(item, index) => {
              const pref = prefOf(item.id)
              return (
                <span className="group/row flex min-w-0 items-center gap-2.5">
                  <FolderIconButton
                    icon={pref.icon}
                    name={item.label}
                    open={iconAnchor?.key === item.id}
                    onOpen={(e) => openIconPicker(e, item.id, item.label)}
                  />
                  <PrefRowName label={item.label} imapName={item.id} />
                  <PrefToggle
                    kind="notify"
                    on={pref.notify}
                    folderName={item.label}
                    globalOff={!globalNotify}
                    disabled={prefBusy === item.id}
                    onChange={(v) => void savePref(item.id, { notify_enabled: v })}
                  />
                  <PrefToggle
                    kind="ai"
                    on={pref.ai}
                    folderName={item.label}
                    globalOff={!globalAi}
                    disabled={prefBusy === item.id}
                    // 🔴 UI 的「AI 分类」与落库列 llm_disabled 反向。
                    onChange={(v) => void savePref(item.id, { llm_disabled: !v })}
                  />
                  <PrefRowIndex index={index} />
                </span>
              )
            }}
          />
          <p className="mt-1.5 text-meta leading-relaxed text-ink-fg-3">
            {t('settings.folder.picker.pref.defaultsHint')}
          </p>
        </div>
      ) : null}
      {iconAnchor ? (
        <FolderIconPicker
          anchor={iconAnchor}
          value={prefOf(iconAnchor.key).icon}
          onPick={(key: FolderIconKey) => {
            void savePref(iconAnchor.key, { icon: key })
            setIconAnchor(null)
          }}
          // 「恢复默认」= 清空 icon 列 → 走 patch 的 `icon: null`。
          onReset={() => {
            void savePref(iconAnchor.key, { icon: null })
            setIconAnchor(null)
          }}
          onClose={() => setIconAnchor(null)}
        />
      ) : null}
    </>
  )
}

interface FolderDeleteConfirmDialogProps {
  open: boolean
  target: FolderTreeNode | null
  deleting: boolean
  onCancel: () => void
  onConfirm: () => Promise<void>
}

/** P4 folder delete confirmation dialog (Exchange + local copy warning). */
export function FolderDeleteConfirmDialog({
  open,
  target,
  deleting,
  onCancel,
  onConfirm
}: FolderDeleteConfirmDialogProps): React.ReactElement | null {
  const { t } = useTranslation()
  if (!target) return null
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel()
      }}
      title={t('settings.folder.picker.manage.deleteTitle', { name: target.display_name })}
      description={
        <>
          {typeof target.message_count === 'number'
            ? t('settings.folder.picker.manage.deleteBodyWithCount', {
                count: target.message_count
              })
            : t('settings.folder.picker.manage.deleteBody')}
          <span className="mt-3 flex items-start gap-2 rounded-md bg-warn/10 px-3 py-2 text-ink-fg-1">
            <AlertTriangle size={14} strokeWidth={2} className="mt-0.5 shrink-0 text-warn" />
            <span>{t('settings.folder.picker.manage.deleteWarn')}</span>
          </span>
        </>
      }
      cancelLabel={t('settings.folder.picker.manage.cancel')}
      confirmLabel={
        deleting
          ? t('settings.folder.picker.manage.deleting')
          : t('settings.folder.picker.manage.deleteConfirm')
      }
      busy={deleting}
      onConfirm={() => void onConfirm()}
    />
  )
}
