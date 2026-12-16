import type { UserProfile } from '../types/teams'
import { extractObjectId } from './parsers-identifiers'

export function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const parts = token.split('.')
    if (parts.length < 2) return null
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>
  } catch {
    return null
  }
}

export function parsePersonSuggestion(item: Record<string, unknown>): {
  id: string
  mri: string
  displayName: string
  email?: string
  givenName?: string
  surname?: string
  jobTitle?: string
  department?: string
  companyName?: string
} | null {
  const rawId = typeof item.Id === 'string' ? item.Id : ''
  if (!rawId) return null
  const idPart = rawId.includes('@') ? rawId.split('@')[0] : rawId
  const objectId = extractObjectId(idPart)
  if (!objectId) return null
  const rawMri = typeof item.MRI === 'string' ? item.MRI : `8:orgid:${objectId}`
  const mri = rawMri.includes('orgid:') && !rawMri.includes('-') ? `8:orgid:${objectId}` : rawMri.toLowerCase()
  const emailAddresses = Array.isArray(item.EmailAddresses) ? item.EmailAddresses : []
  const email = typeof emailAddresses[0] === 'string' ? emailAddresses[0] : undefined
  return {
    id: objectId,
    mri,
    displayName: typeof item.DisplayName === 'string' ? item.DisplayName : '',
    email,
    givenName: typeof item.GivenName === 'string' ? item.GivenName : undefined,
    surname: typeof item.Surname === 'string' ? item.Surname : undefined,
    jobTitle: typeof item.JobTitle === 'string' ? item.JobTitle : undefined,
    department: typeof item.Department === 'string' ? item.Department : undefined,
    companyName: typeof item.CompanyName === 'string' ? item.CompanyName : undefined
  }
}

export function parseJwtProfile(payload: Record<string, unknown>): UserProfile | null {
  const oid = typeof payload.oid === 'string' ? payload.oid : ''
  const name = typeof payload.name === 'string' ? payload.name : ''
  if (!oid || !name) return null
  const profile: UserProfile = {
    id: oid,
    mri: `8:orgid:${oid.toLowerCase()}`,
    email: String(payload.upn || payload.preferred_username || payload.email || ''),
    displayName: name,
    tenantId: typeof payload.tid === 'string' ? payload.tid : undefined
  }
  if (typeof payload.given_name === 'string') profile.givenName = payload.given_name
  if (typeof payload.family_name === 'string') profile.surname = payload.family_name
  if (!profile.givenName && profile.displayName.includes(',')) {
    const parts = profile.displayName.split(',').map((s) => s.trim())
    if (parts.length === 2) {
      profile.surname = parts[0]
      profile.givenName = parts[1]
    }
  } else if (!profile.givenName && profile.displayName.includes(' ')) {
    const parts = profile.displayName.split(' ')
    profile.givenName = parts[0]
    profile.surname = parts.slice(1).join(' ')
  }
  return profile
}

export function calculateTokenStatus(
  expiryMs: number,
  nowMs: number = Date.now()
): { isValid: boolean; expiresAt: string; minutesRemaining: number } {
  return {
    isValid: expiryMs > nowMs,
    expiresAt: new Date(expiryMs).toISOString(),
    minutesRemaining: Math.max(0, Math.round((expiryMs - nowMs) / 1000 / 60))
  }
}
