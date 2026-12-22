// AttachmentTray — compose 附件区: 汇总行 + 附件格子。
// 纯展示组件 (T3 lane) — 不接线 ComposePanel、不碰上传逻辑本身 (T5 接线时把现有
// `attachList` 状态 (ComposePanel.tsx `ComposeAttachmentChip`) 映射成 AttachmentTrayItem)。
//
// 数据模型对齐现有 attachList 状态形状 (localId/filename/size/status), 只是决定
// staged {stage_id} / 库内 {attachment_id} 走哪条 payload refs 的字段 (stageId/
// attachmentId) 是上传管线内部关心的, 纯展示层不需要, 故未带入; T5 映射时按需附加。
//
// 格子的样子（类型图标、类型名称、两行文字）和邮件详情的附件条一致，图标和类型名称共用
// ../attachmentPreview。
//
// i18n: T3 落地时缺口已由 T5 接线补齐 — 文案走 `compose.attachTray.*` (summary/add/
// uploading/uploadFailed/…) + 复用既有 `compose.attachmentRemove`,
// zh-CN / en-US 两份 locales 均有 key (ICU 单花括号插值)。

import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { AttachmentMeta } from '@shared/api/types'
import { CircleAlert, PaperclipIcon, PlusIcon, TriangleAlert, X } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { CollapseChevron } from '@shared/components/ui/collapsible'
import { cn } from '@shared/lib/cn'
import { formatFileSize } from '@shared/format'

import { attachmentTypeLabel, pickIconTone } from '../attachmentPreview'
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_MB } from './attachmentLimits'

/** 附件类型分桶 — 按扩展名判定, 参考 design/attachments.jsx `kindFromName`。 */
export type AttachmentKind = 'pdf' | 'sheet' | 'doc' | 'zip' | 'image' | 'text' | 'file'

/** 上传态。与 ComposePanel.tsx `ComposeAttachmentChip.status` 同源, 不发明新枚举。 */
export type AttachmentTrayItemStatus = 'uploading' | 'done' | 'error'

/** 展示层附件条目。字段名对齐 `ComposeAttachmentChip` (localId/filename/size/status),
 *  但不带 stageId/attachmentId — 那是上传/发送管线内部字段, 纯展示不需要。 */
export interface AttachmentTrayItem {
  /** 稳定本地 key, 对齐 ComposeAttachmentChip.localId。 */
  localId: number
  filename: string
  size: number | null
  status: AttachmentTrayItemStatus
  /** 图片缩略预览 URL (staged 文件用 `URL.createObjectURL(file)`; 库内附件若有
   *  已解出的预览通道由调用方传入, 没有则回退类型图标 — 不在此组件内新造读取接口)。
   *  非图片 kind 忽略此字段。 */
  previewUrl?: string
  /** 0-100 上传进度。现有生产上传管线只有 uploading/done/error 布尔态、无百分比 —
   *  该字段留给未来接真实进度用; status='uploading' 且此字段缺省时渲染不定态进度条。 */
  progress?: number
  /** status='error' 且手里没有原文件：不能重试，只能重新添加。 */
  needsReattach?: boolean
}

export interface AttachmentTrayProps {
  items: readonly AttachmentTrayItem[]
  /** 顶部「添加」按钮点击回调 — 由父层决定触发文件选择 (通常是隐藏 input[type=file].click())。 */
  onAdd: () => void
  /** 卡片 hover 删除钮回调, 传 item.localId。 */
  onRemove: (localId: number) => void
  /** 失败卡片的「重试上传」, 传 item.localId。 */
  onRetry: (localId: number) => void
  className?: string
}

/** 格子宽度。 */
const ATTACHMENT_CARD_WIDTH = 208
/** grid 行列间距 (Tailwind gap-2)。 */
const ATTACHMENT_GRID_GAP = 8
/** 格子高度: 上下内边距 20 + 两行文字 40。只用于算展开态的高度上限。 */
const ATTACHMENT_CARD_HEIGHT = 60
/** 展开态 grid 高度上限 = 两行格子 + 一个行间距; 超出由 grid 自己内部滚动,
 *  附件再多也不会把正文/引用挤出可视区。 */
const ATTACHMENT_GRID_MAX_HEIGHT = ATTACHMENT_CARD_HEIGHT * 2 + ATTACHMENT_GRID_GAP
/** 附件数 ≤ 此值默认展开 (1-2 个只占一行, 直接看到缩略图比数字摘要有用);
 *  更多则默认折叠成一行摘要, 优先把可视区留给正文。 */
const AUTO_EXPAND_MAX_ITEMS = 2
/** 用量到上限的这个比例就提醒。 */
const WARN_USAGE = 0.8

/** 按扩展名判定附件类型桶 — 逐字对齐 design/attachments.jsx `kindFromName`。 */
// eslint-disable-next-line react-refresh/only-export-components -- 附件类型判定纯函数与展示组件同源 (ComposePanel 接线复用: staged 图片 previewUrl 判定)。
export function kindFromName(name: string): AttachmentKind {
  const ext = (name.split('.').pop() ?? '').toLowerCase()
  if (ext === 'pdf') return 'pdf'
  if (['xls', 'xlsx', 'csv', 'numbers'].includes(ext)) return 'sheet'
  if (['doc', 'docx', 'pages', 'ppt', 'pptx', 'key'].includes(ext)) return 'doc'
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return 'zip'
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'heic', 'bmp'].includes(ext)) return 'image'
  if (['txt', 'md', 'log', 'json'].includes(ext)) return 'text'
  return 'file'
}

function AttachCard({
  item,
  onRemove,
  onRetry
}: {
  item: AttachmentTrayItem
  onRemove: (localId: number) => void
  onRetry: (localId: number) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const kind = kindFromName(item.filename)
  const file = { filename: item.filename, content_type: null }
  // 只按文件名和类型选图标，用不到其余字段。
  const { Icon, text: iconTone } = pickIconTone(file as AttachmentMeta)
  const uploading = item.status === 'uploading'
  const pct = uploading ? (item.progress ?? null) : null

  return (
    <div
      className="group/file relative flex items-center gap-2.5 overflow-hidden rounded-[var(--r-card)] bg-[var(--surface-card)] py-2.5 pl-3 pr-2"
      title={item.filename}
      data-kind={kind}
      data-status={item.status}
    >
      <span className="grid size-9 shrink-0 place-items-center">
        {kind === 'image' && item.previewUrl ? (
          <img
            src={item.previewUrl}
            alt=""
            className="size-full rounded-[var(--r-ctl)] object-cover"
          />
        ) : (
          <Icon size={24} strokeWidth={1.5} className={iconTone} />
        )}
      </span>

      <div className="min-w-0 flex-1 text-aux">
        <div className="truncate pr-6 font-medium text-ink-fg">{item.filename}</div>
        {item.status === 'error' ? (
          <div className="flex flex-wrap items-center gap-x-2 text-fail">
            {t(
              item.needsReattach
                ? 'compose.attachTray.needsReattach'
                : 'compose.attachTray.uploadFailed'
            )}
            {!item.needsReattach && (
              <button
                type="button"
                aria-label={t('compose.attachTray.retryNamed', { name: item.filename })}
                onClick={() => onRetry(item.localId)}
                className="rounded-[var(--r-small)] font-medium text-ink-fg underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
              >
                {t('compose.attachTray.retry')}
              </button>
            )}
          </div>
        ) : (
          <div className="truncate tabular-nums text-ink-fg-2">
            {uploading ? t('compose.attachTray.uploading') : attachmentTypeLabel(file, t)}
            {item.size != null && ` · ${formatFileSize(item.size)}`}
          </div>
        )}
      </div>

      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={t('compose.attachmentRemove', { name: item.filename })}
        onClick={() => onRemove(item.localId)}
        className={cn(
          'absolute right-1.5 top-1.5 size-6 rounded-[var(--r-tag)] text-ink-fg-2 [&_svg]:size-3.5',
          item.status !== 'error' &&
            'opacity-0 focus-visible:opacity-100 group-focus-within/file:opacity-100 group-hover/file:opacity-100'
        )}
      >
        <X aria-hidden />
      </Button>

      {uploading && (
        <div
          className="absolute inset-x-0 bottom-0 h-0.5 bg-ink-fg/10"
          role="progressbar"
          aria-label={`${item.filename} · ${t('compose.attachTray.uploading')}`}
          {...(pct != null
            ? { 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100 }
            : {})}
        >
          <span
            className={cn('block h-full bg-ink-fg-2', pct == null && 'w-2/5 animate-pulse')}
            style={pct != null ? { width: `${pct}%` } : undefined}
          />
        </div>
      )}
    </div>
  )
}

/** 汇总行 + 附件格子。空数组渲染 null。 */
export function AttachmentTray({
  items,
  onAdd,
  onRemove,
  onRetry,
  className
}: AttachmentTrayProps): React.ReactElement | null {
  const { t } = useTranslation()
  // 传失败的不会随信发出，不占用量。
  const totalSize = useMemo(
    () => items.reduce((sum, it) => sum + (it.status === 'error' ? 0 : (it.size ?? 0)), 0),
    [items]
  )
  const failed = items.filter((it) => it.status === 'error').length
  // 有上传中/失败的条目 = 用户刚挑了文件 → 展开: 进度条和失败态藏在折叠摘要后面
  // 等于没有。draft-edit / forward 异步 hydrate 出来的原附件一进来就是 done,
  // 不触发这条, 仍按条数走默认 (多附件默认折叠, 把可视区留给正文)。
  const hasPendingItem = items.some((it) => it.status !== 'done')
  const [isExpanded, setExpanded] = useState(
    hasPendingItem || items.length <= AUTO_EXPAND_MAX_ITEMS
  )
  // 上传态**粘住**展开: 传完就自动收起会让刚加的附件在眼前消失。渲染期调整自己的
  // state 是 React 官方的「上游变化时同步 state」写法 (立即重跑本组件且不落屏),
  // 比 useEffect 少一帧, 也不踩 set-state-in-effect。
  const [sawPendingItem, setSawPendingItem] = useState(hasPendingItem)
  if (hasPendingItem !== sawPendingItem) {
    setSawPendingItem(hasPendingItem)
    if (hasPendingItem) setExpanded(true)
  }
  if (items.length === 0) return null

  const usage =
    totalSize > MAX_ATTACHMENT_BYTES
      ? 'over'
      : totalSize >= MAX_ATTACHMENT_BYTES * WARN_USAGE
        ? 'near'
        : 'ok'

  return (
    <div className={cn('px-4 py-1', className)}>
      <div className="flex items-center justify-between">
        {/* 摘要行即折叠开关 (chevron + N 个附件 · 总大小), 与同面板引用块的
            disclosure 同构 —— 折叠态只剩这一行, 正文永远有空间。 */}
        <button
          type="button"
          aria-expanded={isExpanded}
          onClick={() => setExpanded(!isExpanded)}
          className="inline-flex h-7 min-w-0 items-center gap-1.5 rounded-[var(--r-ctl)] pr-2 text-aux tabular-nums text-ink-fg-2 transition-colors duration-fast hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
        >
          <CollapseChevron expanded={isExpanded} />
          {usage === 'over' ? (
            <CircleAlert size={14} aria-hidden className="shrink-0 text-fail" />
          ) : usage === 'near' ? (
            <TriangleAlert size={14} aria-hidden className="shrink-0 text-warn" />
          ) : (
            <PaperclipIcon size={14} active={false} />
          )}
          <span className={cn(usage === 'near' && 'text-warn', usage === 'over' && 'text-fail')}>
            {t('compose.attachTray.summary', {
              n: items.length,
              size: formatFileSize(totalSize),
              max: MAX_ATTACHMENT_MB
            })}
          </span>
          {failed > 0 && (
            <span className="text-fail">{t('compose.attachTray.failedCount', { n: failed })}</span>
          )}
        </button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onAdd}
          className="-mr-2 px-2 font-normal [&_svg]:size-3.5"
        >
          <PlusIcon />
          {t('compose.attachTray.add')}
        </Button>
      </div>
      {isExpanded && (
        <div
          data-testid="attachment-tray-grid"
          className="mt-1 grid gap-2 overflow-y-auto scrollbar-thin"
          style={{
            gridTemplateColumns: `repeat(auto-fill, ${ATTACHMENT_CARD_WIDTH}px)`,
            maxHeight: ATTACHMENT_GRID_MAX_HEIGHT
          }}
        >
          {items.map((it) => (
            <AttachCard key={it.localId} item={it} onRemove={onRemove} onRetry={onRetry} />
          ))}
        </div>
      )}
    </div>
  )
}
