/**
 * Safe access to local files for chat attachment uploads (P1 #18).
 * Enforces explicit TEAMS_UPLOAD_ROOTS (<DATA_ROOT>/data/compose_staging/); fails closed if unset.
 */
import { realpathSync, statSync } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { basename, delimiter, isAbsolute, parse, relative, resolve, sep } from 'node:path'

import { getTeamsDataDir } from '../auth/session-store'
import { MAX_ATTACHMENT_SIZE_BYTES, UPLOAD_ROOTS_ENV } from '../constants'
import { createError, type BridgeError } from '../types/errors'
import { err, ok, type Result } from '../types/result'

const INVALID_DRIVE_NAME_CHARS = /["*:<>?/\\|]/g
const FIRST_PRINTABLE_CODE_POINT = 0x20
const PROTECTED_BASENAMES = new Set(['sync_store.db', 'agent_config.db', 'teams_store.db', '.env'])

export interface OpenedLocalUpload {
  path: string
  name: string
  size: number
  read(position: number, length: number): Promise<Buffer>
  close(): Promise<void>
}

export function toDriveFileName(name: string): string {
  const printable = [...name]
    .map((ch) => ((ch.codePointAt(0) ?? 0) < FIRST_PRINTABLE_CODE_POINT ? '_' : ch))
    .join('')
  const cleaned = printable.replace(INVALID_DRIVE_NAME_CHARS, '_').trim().replace(/[. ]+$/, '')
  return cleaned || 'file'
}

export function parseUploadRoots(value: string | undefined): Result<string[], BridgeError> {
  if (value === undefined || value.trim() === '') {
    return err(
      createError(
        'INVALID_INPUT',
        `${UPLOAD_ROOTS_ENV} is not configured; refusing arbitrary local file upload`,
        { retryable: false }
      )
    )
  }
  const roots = value
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean)
  if (roots.length === 0) {
    return err(
      createError('INVALID_INPUT', `${UPLOAD_ROOTS_ENV} contains no valid directories`, {
        retryable: false
      })
    )
  }
  const relativeEntry = roots.find((root) => !isAbsolute(root))
  if (relativeEntry) {
    return err(
      createError(
        'INVALID_INPUT',
        `${UPLOAD_ROOTS_ENV} entries must be absolute paths; "${relativeEntry}" is not`,
        { retryable: false }
      )
    )
  }
  const rootEntry = roots.find((root) => {
    const resolved = resolve(root)
    return parse(resolved).root === resolved
  })
  if (rootEntry) {
    return err(
      createError(
        'INVALID_INPUT',
        `${UPLOAD_ROOTS_ENV} cannot point to filesystem root "${rootEntry}"`,
        { retryable: false }
      )
    )
  }
  return ok(roots)
}

function isInsideStrictRoot(realRoot: string, realTarget: string): boolean {
  const parsedRoot = parse(realRoot).root
  if (realRoot === parsedRoot) return false
  const rootPrefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`
  return realTarget.startsWith(rootPrefix)
}

function isInsideOrEqual(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

function resolveRealRoots(roots: string[]): string[] {
  const resolved: string[] = []
  for (const root of roots) {
    try {
      const realRoot = realpathSync(root)
      if (parse(realRoot).root === realRoot) continue
      if (!statSync(realRoot).isDirectory()) continue
      resolved.push(realRoot)
    } catch {
      continue
    }
  }
  return resolved
}

function hasTraversalSegment(targetPath: string): boolean {
  return targetPath.split(/[/\\]/).includes('..')
}

function isProtectedSensitiveFile(realPath: string): boolean {
  const name = basename(realPath).toLowerCase()
  return PROTECTED_BASENAMES.has(name) || name.startsWith('.env.')
}

export function hasHiddenSegment(targetPath: string): boolean {
  return resolve(targetPath)
    .split(sep)
    .some((segment) => segment.startsWith('.'))
}

export async function openLocalUpload(
  filePath: string,
  options: { maxBytes?: number; roots?: string[] } = {}
): Promise<Result<OpenedLocalUpload, BridgeError>> {
  const maxBytes = options.maxBytes ?? MAX_ATTACHMENT_SIZE_BYTES
  if (!filePath || filePath.includes('\0') || !isAbsolute(filePath) || hasTraversalSegment(filePath)) {
    return err(createError('INVALID_INPUT', `Attachment path is invalid or uses traversal: ${filePath}`))
  }

  let roots = options.roots
  if (!roots) {
    const parsedRoots = parseUploadRoots(process.env[UPLOAD_ROOTS_ENV])
    if (!parsedRoots.ok) return parsedRoots
    roots = parsedRoots.value
  }

  const resolvedRoots = resolveRealRoots(roots)
  if (resolvedRoots.length === 0) {
    return err(
      createError(
        'INVALID_INPUT',
        `No valid ${UPLOAD_ROOTS_ENV} directories exist on disk`,
        { retryable: false }
      )
    )
  }

  let realTarget: string
  try {
    realTarget = realpathSync(filePath)
  } catch (error) {
    return err(
      createError(
        'INVALID_INPUT',
        `Cannot access attachment ${filePath}: ${error instanceof Error ? error.message : String(error)}`
      )
    )
  }

  try {
    const dataDir = realpathSync(getTeamsDataDir())
    if (isInsideOrEqual(dataDir, realTarget)) {
      return err(
        createError('FORBIDDEN', `Attachment ${filePath} is inside Teams bridge data directory`)
      )
    }
  } catch {
    /* TEAMS_DATA_DIR unset or missing in isolated unit tests */
  }

  if (isProtectedSensitiveFile(realTarget)) {
    return err(createError('FORBIDDEN', `Attachment ${filePath} targets a protected file`))
  }

  if (!resolvedRoots.some((realRoot) => isInsideStrictRoot(realRoot, realTarget))) {
    return err(
      createError(
        'FORBIDDEN',
        `Attachment ${filePath} resolves outside allowed ${UPLOAD_ROOTS_ENV} directories`
      )
    )
  }

  let handle: FileHandle
  try {
    handle = await open(realTarget, 'r')
  } catch (error) {
    return err(
      createError(
        'INVALID_INPUT',
        `Cannot open attachment ${filePath}: ${error instanceof Error ? error.message : String(error)}`
      )
    )
  }

  try {
    const info = await handle.stat()
    if (!info.isFile()) {
      await handle.close().catch(() => undefined)
      return err(createError('INVALID_INPUT', `Attachment ${filePath} is not a regular file`))
    }
    if (info.size > maxBytes) {
      await handle.close().catch(() => undefined)
      return err(
        createError(
          'INVALID_INPUT',
          `Attachment ${filePath} is ${formatBytes(info.size)}; limit is ${formatBytes(maxBytes)}`
        )
      )
    }

    return ok({
      path: filePath,
      name: toDriveFileName(basename(filePath)),
      size: info.size,
      async read(position: number, length: number): Promise<Buffer> {
        const buffer = Buffer.alloc(length)
        let filled = 0
        while (filled < length) {
          const { bytesRead } = await handle.read(buffer, filled, length - filled, position + filled)
          if (bytesRead === 0) {
            throw new Error(`${filePath} changed while it was being uploaded`)
          }
          filled += bytesRead
        }
        return buffer
      },
      close: () => handle.close()
    })
  } catch (error) {
    await handle.close().catch(() => undefined)
    return err(
      createError(
        'INVALID_INPUT',
        `Cannot stat attachment ${filePath}: ${error instanceof Error ? error.message : String(error)}`
      )
    )
  }
}

export function formatBytes(bytes: number): string {
  const mib = 1024 * 1024
  return bytes >= mib ? `${(bytes / mib).toFixed(1)} MiB` : `${bytes} bytes`
}
