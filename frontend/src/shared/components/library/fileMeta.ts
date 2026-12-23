// 资料库文件对象的纯函数层（design §2.3 / §2.4 / §9.5）：寻址、显示名、图标色调、frontmatter
// 剥离、时间 / 废纸篓倒计时。不产 JSX、不 import 组件，FolderView / FilePreview / 树 / 附件面共用。

import type { TFunction } from 'i18next'
import type { LucideIcon } from 'lucide-react'

import type { LibraryFile } from '@shared/api/types/library'
import { dayText, isSameDay } from '@shared/components/calendar/lib/format'
import { weekdayLong } from '@shared/components/calendar/lib/weekdays'
import {
  CloudDownload,
  File,
  FileArchive,
  FileCode,
  FileSpreadsheet,
  FileText,
  Image,
  Music,
  Presentation,
  Video
} from '@shared/components/icons'
import { caps } from '@shared/lib/caps'
import { describeError } from '@shared/lib/describeError'
import {
  ERROR_REASONS,
  PROJECTION_SLUG,
  RESOURCE_KEY_PREFIX,
  TRASH_SLUG,
  TRASH_TTL_DAYS,
  type LibraryErrorReason
} from '@shared/libraryConstants'
import { MOUNTS_GROUP_PATH } from './tree'

/** 文件寻址：库内文件按 `id`，邮件附件投影行按 `attachment_id`（`id` 为 null，design §1.1）。
 *  预览面只认这个 ref，端点选择在 hooks 层做，子视图不分支。 */
export type LibraryFileRef = { id: number } | { attachmentId: number }

export function refOf(file: Pick<LibraryFile, 'id' | 'attachment_id'>): LibraryFileRef | null {
  if (typeof file.id === 'number') return { id: file.id }
  if (typeof file.attachment_id === 'number') return { attachmentId: file.attachment_id }
  return null
}

export function refKey(ref: LibraryFileRef): string {
  return 'id' in ref ? `f:${ref.id}` : `a:${ref.attachmentId}`
}

export function sameRef(a: LibraryFileRef | null, b: LibraryFileRef | null): boolean {
  if (a === null || b === null) return a === b
  return refKey(a) === refKey(b)
}

/** 能不能开成标签。邮件附件的投影没有资料库 id；废纸篓里的文件只能看一眼，不占标签。 */
export function canOpenInTab(file: Pick<LibraryFile, 'id' | 'status'>): boolean {
  return file.id !== null && file.status !== 'trashed'
}

export function isProjection(file: Pick<LibraryFile, 'is_projection' | 'path'>): boolean {
  return file.is_projection === true || file.path.startsWith(`${PROJECTION_SLUG}/`)
}

/** 邮件附件和废纸篓的顺序由服务端定死，不能改。 */
export function isSortLocked(path: string): boolean {
  return [PROJECTION_SLUG, TRASH_SLUG].some((slug) => path === slug || path.startsWith(`${slug}/`))
}

/** 文件类型的图标。 */
export function libraryFileIcon(file: Pick<LibraryFile, 'kind' | 'mime' | 'filename'>): LucideIcon {
  if (file.kind === 'placeholder') return CloudDownload
  if (file.kind === 'image') return Image
  if (file.kind === 'html') return FileCode
  const name = file.filename.toLowerCase()
  const mime = file.mime ?? ''
  if (/\.(xlsx?|csv)$/.test(name)) return FileSpreadsheet
  if (/\.pptx?$/.test(name)) return Presentation
  if (/\.(zip|rar|7z|tar|gz)$/.test(name)) return FileArchive
  if (mime.startsWith('video/')) return Video
  if (mime.startsWith('audio/')) return Music
  return file.kind === 'other' ? File : FileText
}

/** 列表「名称」列：md 取 frontmatter.title 回落文件名（design §2.3）。P1 服务端不算 title，
 *  读侧照样支持 —— 字段一旦补上这里不用动。 */
export function displayName(file: Pick<LibraryFile, 'filename' | 'kind' | 'title'>): string {
  const title = file.title?.trim()
  return file.kind === 'markdown' && title ? title : file.filename
}

/** 主文件名与扩展名（带点）。`.env` 这类只有一段的算没有扩展名。 */
export function splitFilename(filename: string): { stem: string; ext: string } {
  const dot = filename.lastIndexOf('.')
  return dot > 0
    ? { stem: filename.slice(0, dot), ext: filename.slice(dot) }
    : { stem: filename, ext: '' }
}

/** 预览协议用的虚拟路径：投影行没有磁盘路径，走 `mail-attachments/<attachment_id>/<文件名>`
 *  （主进程按 attachment_id 落到 `email_attachment.local_path` 所在目录，同目录相对引用可解析）。 */
export function previewPathOf(
  file: Pick<LibraryFile, 'path' | 'filename' | 'attachment_id' | 'is_projection'>
): string {
  if (isProjection(file) && typeof file.attachment_id === 'number') {
    return `${PROJECTION_SLUG}/${file.attachment_id}/${file.filename}`
  }
  return file.path
}

/** F2：解析版（`source='derived'`）指回原文件的 id；不是派生文件或 ref 坏了返回 null。 */
export function derivedSourceId(file: Pick<LibraryFile, 'source' | 'source_ref'>): number | null {
  if (file.source !== 'derived' || !file.source_ref) return null
  const id = Number(file.source_ref)
  return Number.isInteger(id) && id > 0 ? id : null
}

/** 来源邮件的附件 id（`source='mail'` 时 `source_ref` 就是 `email_attachment.id`，见
 *  `src/library/service.py::keep_attachment`）。
 *
 *  🔴 投影行**不走这里**：它自己带 `internal_id` / `subject` / `sender`，不必再查一次。
 *  这个函数只服务「另存到资料库」之后的库内行 —— 那种行上除了 `source_ref` 什么邮件信息都没有。 */
export function mailSourceAttachmentId(
  file: Pick<LibraryFile, 'source' | 'source_ref' | 'is_projection' | 'path'>
): number | null {
  if (isProjection(file) || file.source !== 'mail' || !file.source_ref) return null
  const id = Number(file.source_ref)
  return Number.isInteger(id) && id > 0 ? id : null
}

/** 来源会话的 session id（`source='chat'` 时 `source_ref` 是 `'{sessionId}:{uiMessageId}'`）。
 *
 *  🔴 会话段**可能是空串**：新会话的第一条消息在发出时 session 还没持久化下来
 *  （`chatAttachmentAdapter.ts` 的注释说的就是这一种），那种行没有可跳转的落点，返回 null。 */
export function chatSourceSessionId(
  file: Pick<LibraryFile, 'source' | 'source_ref'>
): number | null {
  if (file.source !== 'chat' || !file.source_ref) return null
  const id = Number(file.source_ref.split(':')[0])
  return Number.isInteger(id) && id > 0 ? id : null
}

/** 跨模块引用键（design §9.0）：事项侧就是拿这个串挂的资料。 */
export function libraryResourceKey(fileId: number): string {
  return `${RESOURCE_KEY_PREFIX}${fileId}`
}

/** 这一行在事项里的资料键：库内文件是 `library:{id}`，邮件附件的投影行是
 *  `attachment:{id}`（与事项「附件」tab 挂的是同一份）。两样都没有时为 null。 */
export function matterResourceKeyOf(
  file: Pick<LibraryFile, 'id' | 'attachment_id'>
): string | null {
  if (file.id !== null) return libraryResourceKey(file.id)
  return file.attachment_id != null ? `attachment:${file.attachment_id}` : null
}

/** 「用 X 打开」里那个 X 的值域。
 *
 *  🔴 是**固定产品名**，不是本机默认应用的真名。取真名唯一可行的路子是
 *  `NSWorkspace.URLForApplicationToOpenURL`（osascript / JXA），而它只对**存在的文件**返回结果，
 *  且给的是**系统语言**的本地化名 —— 与 app 自己的 i18n 语言无关，两个 locale 都管不到它。
 *  见 `library.common.app.*` 的取舍说明。
 *
 *  数组形态是为了让 i18n 闸能遍历（`tests/components/library/libraryI18nKeys.test.ts`）——
 *  这几个 key 曾整片缺失、UI 上原样吐出 `library.common.app.excel`。 */
export const OPEN_WITH_APPS = [
  'word',
  'excel',
  'powerpoint',
  'preview',
  'browser',
  'player'
] as const
export type OpenWithApp = (typeof OPEN_WITH_APPS)[number]

/** 原件该交给哪个应用打开（design §2.4「原件 · 用 X 打开」）；null = 泛称「系统应用」。 */
export function openWithApp(file: Pick<LibraryFile, 'filename' | 'mime'>): OpenWithApp | null {
  const name = file.filename.toLowerCase()
  if (/\.(docx?|rtf)$/.test(name)) return 'word'
  if (/\.(xlsx?|csv)$/.test(name)) return 'excel'
  if (/\.pptx?$/.test(name)) return 'powerpoint'
  if (name.endsWith('.pdf')) return 'preview'
  if (/\.html?$/.test(name)) return 'browser'
  if ((file.mime ?? '').startsWith('video/') || /\.(mp4|mov|m4v|webm)$/.test(name)) return 'player'
  return null
}

/** 「打开原件」的文案。网页版没有系统应用可交，同一个动作改成下载原件。 */
export function openActionLabel(
  file: Pick<LibraryFile, 'filename' | 'mime'>,
  t: TFunction
): string {
  if (!caps.nativeFiles) return t('library.actions.downloadOriginal')
  const app = openWithApp(file)
  if (!app) return t('library.actions.openSystem')
  const name = { app: t(`library.common.app.${app}`) }
  // Word、Excel、PowerPoint 在中文里也写英文名，两边要留空格；「预览」「浏览器」不用。
  return app === 'word' || app === 'excel' || app === 'powerpoint'
    ? t('library.actions.openWithOffice', name)
    : t('library.actions.openWith', name)
}

/** 只有桌面应用做得到的动作（在访达中显示、移到系统废纸篓、添加文件夹）在网页版的禁用原因；桌面端为 null。 */
export function desktopOnlyReason(t: TFunction): string | null {
  return caps.nativeFiles ? null : t('library.error.desktopOnly')
}

/** 需要读原件的动作（打开、改名、用邮件发送）此刻做不了的原因；做得了是 null。 */
export function fileBlockedReason(
  file: Pick<LibraryFile, 'status'>,
  mountUnavailable: boolean,
  t: TFunction
): string | null {
  if (mountUnavailable) return t('library.preview.blocked.mountOffline')
  if (file.status === 'missing') return t('library.preview.blocked.missing')
  if (file.status === 'trashed') return t('library.preview.blocked.trashed')
  return null
}

/** 「新建 Markdown」起的默认名（`未命名.md`、`未命名 2.md`…），用户还没给它起过名字。 */
export function isUntitledName(filename: string, t: TFunction): boolean {
  const base = t('library.folder.untitledName').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${base}( \\d+)?\\.md$`).test(filename.normalize('NFC'))
}

/** 正文里第一个一级标题，清掉文件名里不能用的字符；没有就是 null。 */
export function headingFilename(markdown: string): string | null {
  const match = /^#[ \t]+(.+?)[ \t#]*$/m.exec(stripFrontmatter(markdown).body)
  if (match === null) return null
  const name = match[1]
    .replace(/[\\/:]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+/, '')
    .trim()
    .slice(0, 80)
    .trim()
  return name === '' ? null : name
}

/** 删除动作的文案 key（F12）。
 *
 *  🔴 库内与挂载区**删的不是同一件事**：库内进 `.trash`（30 天可恢复），挂载区动的是用户
 *  磁盘上的真文件、交给系统废纸篓（服务端对挂载区的 `DELETE /library/file/{id}` 恒拒）。
 *  差异前移到菜单文案上 —— 都叫「删除」会让用户以为进的是库内废纸篓。 */
export function deleteActionLabelKey(file: Pick<LibraryFile, 'mount_id'>): string {
  return file.mount_id > 0 ? 'library.trash.moveToSystemTrash' : 'library.actions.moveToTrash'
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** `YYYY-MM-DD HH:mm`（本地时区）。投影行没有 mtime，调用方回落 `date_received` 文本。 */
export function formatShortTime(epochSeconds: number | null | undefined): string {
  if (typeof epochSeconds !== 'number' || !Number.isFinite(epochSeconds)) return '—'
  const d = new Date(epochSeconds * 1000)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/** 给人看的日期：今天、昨天，一周内写星期，更早写「3 月 16 日」，不是今年的带年份。 */
function relativeDay(d: Date, t: TFunction): string {
  const today = new Date()
  const daysAgo = (n: number): Date =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - n)
  if (isSameDay(d, today)) return t('library.common.today')
  if (isSameDay(d, daysAgo(1))) return t('library.common.yesterday')
  if (d < today && d >= daysAgo(6)) return weekdayLong(t, d.getDay())
  return dayText(t, d)
}

/** 历史版本这类要看清先后的：日期后面带时刻，「今天 09:31」。 */
export function momentLabel(epochSeconds: number, t: TFunction): string {
  const d = new Date(epochSeconds * 1000)
  return `${relativeDay(d, t)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/** 列表 / 元信息的时间：库内行用 mtime；投影行用邮件收件时间（`'YYYY-MM-DD hh:mm:ss'` 文本）。
 *  `full` 是完整时间，放在悬停提示里。 */
export function fileTime(
  file: Pick<LibraryFile, 'mtime' | 'date_received'>,
  t: TFunction
): { label: string; full: string | undefined } {
  if (typeof file.mtime === 'number') {
    return {
      label: relativeDay(new Date(file.mtime * 1000), t),
      full: formatShortTime(file.mtime)
    }
  }
  const received = file.date_received
  if (!received) return { label: '—', full: undefined }
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(received)
  return {
    label: m ? relativeDay(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])), t) : received,
    full: received.slice(0, 16)
  }
}

/** 废纸篓倒计时（design §1.5：30 天 sweep）。进废纸篓的时刻 = 行的 `updated_at`。 */
export function trashDaysLeft(file: Pick<LibraryFile, 'updated_at'>, now = Date.now()): number {
  const deadline = (file.updated_at + TRASH_TTL_DAYS * 86400) * 1000
  const days = Math.ceil((deadline - now) / 86_400_000)
  return Math.min(TRASH_TTL_DAYS, Math.max(0, days))
}

export interface FrontmatterMeta {
  title: string | null
  summary: string | null
  tags: string[]
}

function unquote(value: string): string {
  const v = value.trim()
  if (
    v.length >= 2 &&
    ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))
  ) {
    return v.slice(1, -1)
  }
  return v
}

function parseTags(inline: string, following: readonly string[]): string[] {
  const v = inline.trim()
  if (v.startsWith('[') && v.endsWith(']')) {
    return v.slice(1, -1).split(',').map(unquote).filter(Boolean)
  }
  if (v.length > 0) return [unquote(v)]
  const out: string[] = []
  for (const line of following) {
    const m = /^\s*-\s*(.+)$/.exec(line)
    if (!m) break
    out.push(unquote(m[1]))
  }
  return out
}

/** F1（owner 09-03 拍板）：只读预览与解析视图**剥掉** YAML frontmatter —— Streamdown 不认它，
 *  `---` 会渲成分隔线、`title:` 当成正文。把 `title` / `summary` / `tags` 交给渲染层做成正文上方
 *  一行元信息。🔴 只在渲染层剥：编辑态 textarea 保留原文，磁盘内容永不改写，`library_read` 也不剥。 */
export function stripFrontmatter(markdown: string): { body: string; meta: FrontmatterMeta | null } {
  if (!markdown.startsWith('---')) return { body: markdown, meta: null }
  const firstLineEnd = markdown.indexOf('\n')
  if (firstLineEnd < 0 || markdown.slice(0, firstLineEnd).trim() !== '---') {
    return { body: markdown, meta: null }
  }
  const closing = /\n---[ \t]*(?:\n|$)/.exec(markdown.slice(firstLineEnd))
  if (!closing) return { body: markdown, meta: null }
  const headerEnd = firstLineEnd + closing.index
  const header = markdown.slice(firstLineEnd + 1, headerEnd)
  const body = markdown.slice(headerEnd + closing[0].length).replace(/^\n+/, '')
  const lines = header.split('\n')
  const meta: FrontmatterMeta = { title: null, summary: null, tags: [] }
  lines.forEach((line, index) => {
    const m = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line)
    if (!m) return
    const key = m[1].toLowerCase()
    if (key === 'title') meta.title = unquote(m[2]) || null
    else if (key === 'summary' || key === 'description') meta.summary = unquote(m[2]) || null
    else if (key === 'tags') meta.tags = parseTags(m[2], lines.slice(index + 1))
  })
  return { body, meta }
}

/** 顶层根的 i18n key。两处 path→key 偏移：`.trash` 去前导点、挂载分组用固定 `mounts`。
 *  放在这个叶子里而不是 `LibraryTreePanel`，是因为 `react-refresh/only-export-components`
 *  要求组件文件只导出组件 —— 规则给的修法就是「换个文件放共享常量与函数」。 */
export function rootLabelKey(path: string): string {
  if (path === TRASH_SLUG) return 'library.tree.roots.trash'
  if (path === MOUNTS_GROUP_PATH) return 'library.tree.roots.mounts'
  return `library.tree.roots.${path}`
}

/** 虚拟路径的逐段显示名：第一段是内置根的 slug 时换成界面上的名字，挂载根去掉 `@`，
 *  其余是真实目录名，原样显示；AI 给的路径可能不在任何内置根下，第一段也原样显示。 */
export function pathLabels(path: string, t: TFunction): string[] {
  return path.split('/').map((segment, index) => {
    if (index > 0) return segment
    return segment.startsWith('@')
      ? segment.slice(1)
      : t(rootLabelKey(segment), { defaultValue: segment })
  })
}

/** 给人看的路径：`my-docs/合同` → 「我的文档 / 合同」。 */
export function displayPath(path: string, t: TFunction): string {
  return pathLabels(path, t).join(' / ')
}

const ERROR_TEXT_KEY: Record<LibraryErrorReason, string> = {
  mount_rejected: 'library.error.mountRejected',
  mount_too_many: 'library.mount.tooMany',
  mount_overlaps: 'library.error.mountOverlaps',
  mount_unavailable: 'library.error.mountUnavailable',
  label_invalid: 'library.error.labelInvalid',
  label_taken: 'library.error.labelTaken',
  name_taken: 'library.error.targetExists',
  restore_occupied: 'library.error.restoreOccupied',
  read_only: 'library.error.readOnly',
  file_missing: 'library.error.fileMissing',
  too_large: 'library.error.tooLarge',
  not_utf8: 'library.error.notUtf8',
  snapshot_damaged: 'library.error.snapshotDamaged'
}

/** 服务端给的具体原因（错误信封 `data.reason`）；没有或不认识时是 null。 */
export function libraryErrorReason(err: unknown): LibraryErrorReason | null {
  const reason = (err as { data?: { reason?: unknown } | null } | null)?.data?.reason
  return ERROR_REASONS.find((known) => known === reason) ?? null
}

/** 资料库操作失败的原因和下一步。先看服务端给的具体原因，再按错误码说。原始报错不进这句话，
 *  用 `toastFailure` / `QueryErrorState` 提示时在「复制详情」里。 */
export function libraryErrorText(err: unknown, t: TFunction): string {
  const reason = libraryErrorReason(err)
  if (reason !== null) {
    const { file_count: n, label } = (err as { data: { file_count?: number; label?: string } }).data
    return t(ERROR_TEXT_KEY[reason], { n, label })
  }
  // 桌面端 IPC 的失败结果是普通对象，不是 Error，所以直接取 code。
  const { code, httpStatus } = (err ?? {}) as { code?: unknown; httpStatus?: unknown }
  // 「现在的状态下做不了」也是 HTTP 409，describeError 会把它说成「内容已在别处被修改」。
  if (code === 'E_INVALID_STATE') return t('library.toast.actionFailed')
  // 资料库用它拒绝不该碰的名字和位置，describeError 会让用户去检查账户。401 才是登录问题。
  if (code === 'E_AUTH_FAILED' && httpStatus !== 401) return t('library.error.notAllowed')
  if (code === 'E_UNSUPPORTED') return t('library.error.desktopOnly')
  return describeError(err, t).message
}

/** 谁写的文件（`created_by` / `changed_by`）。只有自定义 Agent 要按 id 去查名字，见
 *  `parts.tsx::ActorName`，这里查不到就返回 null。 */
export function knownActorLabel(who: string, t: TFunction): string | null {
  if (who === 'user') return t('library.history.changedByUser')
  if (who === 'external') return t('library.history.changedByExternal')
  if (who === 'main_agent') return t('library.common.actorMainAgent')
  return null
}

/** 已移到废纸篓、还在撤销窗口里的文件（`deferCommit` 的隐藏范围）。 */
export const LIBRARY_TRASH_HIDE_SCOPE = 'library-trash'

/** 批量移动的撤销窗口里，从原文件夹列表里隐藏的文件（按文件 id）。 */
export const LIBRARY_MOVE_HIDE_SCOPE = 'library-move'

/** 上面那个范围里按路径找文件用的键。大小写与 Unicode 归一的口径同服务端的 `rel_key`。 */
export function trashPathKey(path: string): string {
  return path.normalize('NFC').toLowerCase()
}

/** PDF 抽取文本按 form feed 分页（pypdf 逐页拼接时用 `\f` 分隔）；没有分隔符就整段一页。 */
export function splitPdfPages(text: string): string[] {
  const pages = text.split('\f').map((p) => p.replace(/^\n+|\n+$/g, ''))
  return pages.length > 1 ? pages : [text]
}
