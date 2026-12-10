// REVIEW-LOG C-03 — attachment list/localPath IPC handler. SQLite direct
// read; binary content stays on disk and is exposed via local_path so the
// renderer can `file://` it directly (Electron `webPreferences.sandbox:false`
// keeps file: legal). V2 Web SPA cannot do that and must route through the
// FastAPI `/api/attachment/{id}/download` StreamingResponse (out of Sprint 1
// scope; see BACKEND-INTERFACES.md §4.4).

import { access, copyFile, lstat, mkdir, readFile, realpath } from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, sep } from 'node:path'

import { shell } from 'electron'

import { getDb, resolveDbPath } from '../db'
import { typedIpcHandle } from '../ipc/typedHandle'
import { isAttachmentOpenBlocked } from '@shared/lib/attachmentOpenPolicy'
import type { AttachmentOpenResult } from '@shared/api/types'
import type { AttachmentList_AttachmentItem } from '@shared/types/cli.gen'

interface AttachmentRow {
  id: number
  internal_id: number
  filename: string
  size_bytes: number | null
  content_type: string | null
  is_inline: number | null
  content_id: string | null
  sha256: string | null
  derived_from: number | null
  derived_format: string | null
  notion_file_id: string | null
  notion_block_id: string | null
  local_path: string | null
}

function shape(row: AttachmentRow): AttachmentList_AttachmentItem {
  return {
    id: row.id,
    internal_id: row.internal_id,
    filename: row.filename,
    size_bytes: row.size_bytes,
    content_type: row.content_type,
    is_inline: row.is_inline === 1,
    content_id: row.content_id,
    sha256: row.sha256,
    derived_from: row.derived_from,
    derived_format: row.derived_format,
    notion_file_id: row.notion_file_id,
    notion_block_id: row.notion_block_id
  }
}

export function listAttachments(internalId: number): AttachmentList_AttachmentItem[] {
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT id, internal_id, filename, size_bytes, content_type, is_inline,
              content_id, sha256, derived_from, derived_format,
              notion_file_id, notion_block_id, local_path
       FROM email_attachment
       WHERE internal_id = ?
       ORDER BY id ASC`
    )
    .all(internalId) as AttachmentRow[]
  return rows.map(shape)
}

export function getAttachmentLocalPath(attachmentId: number): string | null {
  const db = getDb()
  const row = db
    .prepare('SELECT local_path FROM email_attachment WHERE id = ?')
    .get(attachmentId) as { local_path: string | null } | undefined
  const stored = row?.local_path ?? null
  if (stored === null) return null
  // Mirror readAttachmentAsDataUrl's resolution: stored paths are
  // relative to the project root (where the backend writes from),
  // but the renderer needs an absolute file:// URL to open.
  if (isAbsolute(stored)) return stored
  return join(dirname(dirname(resolveDbPath())), stored)
}

// task 09-03 资料库投影：`libpreview://library/mail-attachments/<id>/<filename>` 的末段按
// `email_attachment.filename` 认，磁盘 basename 可能被 sanitize / 去重过，两者都要能对上。
export function getAttachmentFilename(attachmentId: number): string | null {
  const row = getDb()
    .prepare('SELECT filename FROM email_attachment WHERE id = ?')
    .get(attachmentId) as { filename: string } | undefined
  return row?.filename ?? null
}

// Sprint 13 — inline-image data URL. The sandboxed body iframe (srcdoc,
// `sandbox="allow-same-origin"`, no allow-scripts) cannot load `file://`
// URLs even when Electron disables web security for the renderer — the
// iframe inherits a stricter same-origin context where file: is opaque.
// Round-tripping the bytes as `data:<mime>;base64,...` sidesteps the
// barrier; payload size is bounded by typical inline screenshot size
// (≤ 1 MB → base64 ~1.4 MB, well below the IPC message ceiling).
function guessMimeFromName(name: string): string {
  const lower = name.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.svg')) return 'image/svg+xml'
  if (lower.endsWith('.heic')) return 'image/heic'
  return 'application/octet-stream'
}

export async function readAttachmentAsDataUrl(attachmentId: number): Promise<string | null> {
  const db = getDb()
  const row = db
    .prepare('SELECT local_path, content_type, filename FROM email_attachment WHERE id = ?')
    .get(attachmentId) as
    | { local_path: string | null; content_type: string | null; filename: string }
    | undefined
  if (!row || row.local_path === null) return null
  // Sprint 14 round 18 — local_path is stored relative ("data/attach-
  // ments/<id>/<file>") because the backend writes from the project
  // root.  Electron's main process cwd is the .app bundle / dev
  // dir, not the project root, so readFile() with the relative path
  // ENOENTs silently and we fall back to a broken image in the
  // iframe.  Resolve against the db dir's parent (= project root —
  // db itself lives at <root>/data/sync_store.db).
  let absPath = row.local_path
  if (!isAbsolute(absPath)) {
    const root = dirname(dirname(resolveDbPath()))
    absPath = join(root, absPath)
  }
  try {
    const bytes = await readFile(absPath)
    const mime = row.content_type ?? guessMimeFromName(row.filename)
    return `data:${mime};base64,${bytes.toString('base64')}`
  } catch {
    // ENOENT or sandbox denied — silent null so the iframe falls back
    // to the broken-image glyph rather than crashing the panel.
    return null
  }
}

// Copy the attachment into ~/Downloads with collision-safe renaming.
// Chromium refuses `window.open('file://...')` from a `http://localhost:5173`
// origin (dev server) — even in Electron with sandbox:false — so the renderer
// cannot navigate to the on-disk path directly. A real download IPC keeps the
// UX intuitive (matches Mail.app's "Save Attachment…" behaviour) and works
// across dev / packaged builds. Returns the final absolute path, or null if
// the source is missing or the row has no on-disk content.
export async function downloadAttachmentToDownloads(attachmentId: number): Promise<string | null> {
  const db = getDb()
  const row = db
    .prepare('SELECT local_path, filename FROM email_attachment WHERE id = ?')
    .get(attachmentId) as { local_path: string | null; filename: string } | undefined
  if (!row || row.local_path === null) return null

  let src = row.local_path
  if (!isAbsolute(src)) src = join(dirname(dirname(resolveDbPath())), src)
  try {
    await access(src, fsConstants.R_OK)
  } catch {
    return null
  }

  const downloadsDir = join(homedir(), 'Downloads')
  await mkdir(downloadsDir, { recursive: true })

  // 文件名由发件人决定：带路径分隔符时不能让它跑出「下载」文件夹。
  const filename = row.filename.replace(/[/\\\0]/g, '_')
  const ext = extname(filename)
  const stem = ext ? filename.slice(0, -ext.length) : filename
  let target = join(downloadsDir, filename)
  let counter = 1
  // Collision: file already exists → append `_1`, `_2`, … before extension.
  while (true) {
    try {
      await access(target, fsConstants.F_OK)
      target = join(downloadsDir, `${stem}_${counter}${ext}`)
      counter += 1
    } catch {
      break
    }
  }
  await copyFile(src, target)
  savedCopies.set(attachmentId, target)
  return target
}

/** 这次启动后存进「下载」文件夹的附件：再次打开时用同一份，不重复存。 */
const savedCopies = new Map<number, string>()

/** 仍在「下载」文件夹里的普通文件才可以交给系统打开（不跟随符号链接）。 */
async function isInDownloads(absPath: string): Promise<boolean> {
  try {
    if (!(await lstat(absPath)).isFile()) return false
    const root = await realpath(join(homedir(), 'Downloads'))
    return (await realpath(absPath)).startsWith(root + sep)
  } catch {
    return false
  }
}

export async function openAttachmentInDownloads(
  attachmentId: number,
  action: 'open' | 'reveal',
  shellLike: Pick<typeof shell, 'openPath' | 'showItemInFolder'> = shell
): Promise<AttachmentOpenResult> {
  try {
    const filename = getAttachmentFilename(attachmentId)
    if (filename === null) {
      return { ok: false, code: 'E_NOT_FOUND', message: `attachment ${attachmentId} not found` }
    }
    if (action === 'open' && isAttachmentOpenBlocked(filename)) {
      return { ok: false, code: 'E_BLOCKED_TYPE', message: `blocked file type: ${filename}` }
    }
    const previous = savedCopies.get(attachmentId)
    const reusable = previous !== undefined && (await isInDownloads(previous))
    const target = reusable ? previous : await downloadAttachmentToDownloads(attachmentId)
    if (target === null) {
      return { ok: false, code: 'E_NOT_FOUND', message: 'attachment has no file on disk' }
    }
    if (!reusable && !(await isInDownloads(target))) {
      return { ok: false, code: 'E_INTERNAL', message: 'saved copy is outside Downloads' }
    }
    if (action === 'open') {
      const failure = await shellLike.openPath(target)
      if (failure) return { ok: false, code: 'E_INTERNAL', message: failure }
    } else {
      shellLike.showItemInFolder(target)
    }
    return { ok: true, filename: basename(target), newlySaved: !reusable }
  } catch (err) {
    return {
      ok: false,
      code: 'E_INTERNAL',
      message: err instanceof Error ? err.message : String(err)
    }
  }
}

export function registerAttachmentHandlers(): void {
  typedIpcHandle('attachment:list', (_evt, internalId: number) => {
    if (!Number.isInteger(internalId) || internalId < 0) {
      throw new TypeError(
        `attachment:list expected non-negative integer, got ${String(internalId)}`
      )
    }
    return listAttachments(internalId)
  })
  typedIpcHandle('attachment:localPath', (_evt, attachmentId: number) => {
    if (!Number.isInteger(attachmentId) || attachmentId < 0) {
      throw new TypeError(
        `attachment:localPath expected non-negative integer, got ${String(attachmentId)}`
      )
    }
    return getAttachmentLocalPath(attachmentId)
  })
  typedIpcHandle('attachment:readDataUrl', async (_evt, attachmentId: number) => {
    if (!Number.isInteger(attachmentId) || attachmentId < 0) {
      throw new TypeError(
        `attachment:readDataUrl expected non-negative integer, got ${String(attachmentId)}`
      )
    }
    return readAttachmentAsDataUrl(attachmentId)
  })
  typedIpcHandle('attachment:download', async (_evt, attachmentId: number) => {
    if (!Number.isInteger(attachmentId) || attachmentId < 0) {
      throw new TypeError(
        `attachment:download expected non-negative integer, got ${String(attachmentId)}`
      )
    }
    return downloadAttachmentToDownloads(attachmentId)
  })
  typedIpcHandle('attachment:open', async (_evt, attachmentId: number) => {
    if (!Number.isInteger(attachmentId) || attachmentId < 0) {
      throw new TypeError(
        `attachment:open expected non-negative integer, got ${String(attachmentId)}`
      )
    }
    return openAttachmentInDownloads(attachmentId, 'open')
  })
  typedIpcHandle('attachment:reveal', async (_evt, attachmentId: number) => {
    if (!Number.isInteger(attachmentId) || attachmentId < 0) {
      throw new TypeError(
        `attachment:reveal expected non-negative integer, got ${String(attachmentId)}`
      )
    }
    return openAttachmentInDownloads(attachmentId, 'reveal')
  })
}
