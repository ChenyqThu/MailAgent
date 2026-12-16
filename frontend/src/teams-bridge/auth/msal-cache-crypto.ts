/**
 * Decryption of MSAL.js v4+ encrypted localStorage cache entries.
 * Ported from upstream msteams-mcp@0.33.2/dist/auth/msal-cache-crypto.js (KEEP).
 */
import { createDecipheriv, hkdfSync } from 'node:crypto'
import type { SerializedCookie, TeamsStorageOrigin } from '@shared/teamsBridgeContract'

export const MSAL_ENCRYPTION_COOKIE = 'msal.cache.encryption'
const GUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

export interface MsalEncryptionKey {
  id: string
  key: Buffer
}

export interface MsalEncryptedEnvelope {
  id: string
  nonce: string
  data: string
}

function decodeBase64(value: string): Buffer {
  return Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
}

function safeDecodeUri(value: string): string | null {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

export function parseEncryptionCookie(value: string): MsalEncryptionKey | null {
  for (const candidate of [value, safeDecodeUri(value)]) {
    if (!candidate) continue
    try {
      const parsed = JSON.parse(candidate) as { id?: unknown; key?: unknown }
      if (typeof parsed.id === 'string' && typeof parsed.key === 'string' && parsed.key) {
        const key = decodeBase64(parsed.key)
        if (key.length > 0) return { id: parsed.id, key }
      }
    } catch {
      // try next candidate
    }
  }
  return null
}

export function findEncryptionKeys(cookies?: SerializedCookie[]): MsalEncryptionKey[] {
  const keys: MsalEncryptionKey[] = []
  for (const cookie of cookies ?? []) {
    if (cookie.name !== MSAL_ENCRYPTION_COOKIE) continue
    const parsed = parseEncryptionCookie(cookie.value)
    if (parsed && !keys.some((k) => k.id === parsed.id && k.key.equals(parsed.key))) {
      keys.push(parsed)
    }
  }
  return keys
}

export function parseEncryptedEnvelope(value: string): MsalEncryptedEnvelope | null {
  if (!value || value[0] !== '{') return null
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>
    if (
      typeof parsed.id === 'string' &&
      typeof parsed.nonce === 'string' &&
      typeof parsed.data === 'string' &&
      parsed.secret === undefined &&
      parsed.credentialType === undefined
    ) {
      return { id: parsed.id, nonce: parsed.nonce, data: parsed.data }
    }
  } catch {
    // not JSON
  }
  return null
}

function tryDecrypt(baseKey: Buffer, envelope: MsalEncryptedEnvelope, context: string): string | null {
  try {
    const salt = decodeBase64(envelope.nonce)
    const raw = decodeBase64(envelope.data)
    if (raw.length <= 16) return null
    const derived = Buffer.from(
      hkdfSync('sha256', baseKey, salt, Buffer.from(context, 'utf8'), 32)
    )
    const decipher = createDecipheriv('aes-256-gcm', derived, Buffer.alloc(12))
    decipher.setAuthTag(raw.subarray(raw.length - 16))
    return Buffer.concat([
      decipher.update(raw.subarray(0, raw.length - 16)),
      decipher.final()
    ]).toString('utf8')
  } catch {
    return null
  }
}

export function decryptMsalValue(
  cacheKey: string,
  value: string,
  keys: MsalEncryptionKey[]
): string | null {
  const envelope = parseEncryptedEnvelope(value)
  if (!envelope || keys.length === 0) return null
  const contexts = [...new Set([...(cacheKey.match(GUID_PATTERN) ?? []), ''])]
  const ordered = [
    ...keys.filter((k) => k.id === envelope.id),
    ...keys.filter((k) => k.id !== envelope.id)
  ]
  for (const key of ordered) {
    for (const context of contexts) {
      const plain = tryDecrypt(key.key, envelope, context)
      if (plain !== null) return plain
    }
  }
  return null
}

export function decryptStorageState(state: {
  cookies?: SerializedCookie[]
  origins?: TeamsStorageOrigin[]
}): { encrypted: number; decrypted: number } {
  const stats = { encrypted: 0, decrypted: 0 }
  const keys = findEncryptionKeys(state.cookies)
  for (const origin of state.origins ?? []) {
    for (const item of origin.localStorage ?? []) {
      if (!parseEncryptedEnvelope(item.value)) continue
      stats.encrypted++
      const plain = decryptMsalValue(item.name, item.value, keys)
      if (plain !== null) {
        item.value = plain
        stats.decrypted++
      }
    }
  }
  return stats
}
