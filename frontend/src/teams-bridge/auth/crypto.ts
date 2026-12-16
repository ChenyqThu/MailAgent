/**
 * Session encryption at rest (P0 #1).
 *
 * Uses a 32-byte random AES-256-GCM master key held ONLY in bridge memory
 * (unwrapped by Electron safeStorage in main and transferred via utilityProcess.postMessage).
 * Never derives keys from os.hostname()/username or scryptSync.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { createError } from '../types/errors'

const SESSION_AAD = Buffer.from('mailagent-teams-session-v2', 'utf8')
const KEY_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16

export interface EncryptedSessionEnvelope {
  version: 2
  iv: string
  tag: string
  content: string
}

let masterKeyBuffer: Buffer | null = null

export function setMasterKeyHex(hex: string): void {
  const cleaned = hex.trim()
  if (!/^[0-9a-fA-F]{64}$/.test(cleaned)) {
    throw new Error('Master key must be a 64-character hex string (32 bytes)')
  }
  const buf = Buffer.from(cleaned, 'hex')
  if (buf.length !== KEY_BYTES) {
    throw new Error(`Master key must decode to ${KEY_BYTES} bytes`)
  }
  masterKeyBuffer = buf
}

export function hasMasterKey(): boolean {
  return masterKeyBuffer !== null && masterKeyBuffer.length === KEY_BYTES
}

export function clearMasterKey(): void {
  if (masterKeyBuffer) {
    masterKeyBuffer.fill(0)
    masterKeyBuffer = null
  }
}

export function encryptSessionJson(plaintext: string): EncryptedSessionEnvelope {
  if (!masterKeyBuffer) {
    const err = createError('KEY_UNAVAILABLE', 'Master key is not initialized in bridge memory')
    throw Object.assign(new Error(err.message), { bridgeError: err })
  }
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', masterKeyBuffer, iv)
  cipher.setAAD(SESSION_AAD)
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return {
    version: 2,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    content: encrypted.toString('base64')
  }
}

export function decryptSessionJson(envelope: unknown): string {
  if (!masterKeyBuffer) {
    const err = createError('KEY_UNAVAILABLE', 'Master key is not initialized in bridge memory')
    throw Object.assign(new Error(err.message), { bridgeError: err })
  }
  if (!envelope || typeof envelope !== 'object') {
    throw new Error('Invalid encrypted session envelope')
  }
  const env = envelope as Partial<EncryptedSessionEnvelope>
  if (
    env.version !== 2 ||
    typeof env.iv !== 'string' ||
    typeof env.tag !== 'string' ||
    typeof env.content !== 'string'
  ) {
    throw new Error('Unsupported or malformed session envelope')
  }
  const iv = Buffer.from(env.iv, 'base64')
  const tag = Buffer.from(env.tag, 'base64')
  const content = Buffer.from(env.content, 'base64')
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error('Malformed IV or auth tag length in session envelope')
  }
  const decipher = createDecipheriv('aes-256-gcm', masterKeyBuffer, iv)
  decipher.setAAD(SESSION_AAD)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(content), decipher.final()]).toString('utf8')
}
