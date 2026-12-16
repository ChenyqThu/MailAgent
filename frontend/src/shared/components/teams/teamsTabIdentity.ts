// Stable bidirectional numeric targetId <-> string conversationId index for Teams tabs.
// Mirrors matterTabIdentity.ts: TabDescriptor.targetId is a number, while Teams uses string
// conversation IDs (`19:...@thread.v2` / `19:...@unq.gbl.spaces`).
// Deterministic 53-bit positive hash + localStorage cache lets restored tabs resolve immediately on boot.

const STORAGE_KEY = 'mailagent.teams.tabIdentities.v1'

const idToConv = new Map<number, string>()
const convToId = new Map<string, number>()

function loadPersisted(): void {
  if (typeof window === 'undefined') return
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
    for (const [k, v] of Object.entries(parsed)) {
      const id = Number(k)
      if (Number.isSafeInteger(id) && id > 0 && typeof v === 'string' && v.length > 0) {
        idToConv.set(id, v)
        convToId.set(v, id)
      }
    }
  } catch {
    /* ignore storage errors */
  }
}

function savePersisted(): void {
  if (typeof window === 'undefined') return
  try {
    const obj: Record<string, string> = {}
    for (const [id, convId] of idToConv) obj[String(id)] = convId
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(obj))
  } catch {
    /* ignore storage errors */
  }
}

loadPersisted()

/** Deterministic positive 53-bit integer hash (FNV-1a dual-lane) for a conversationId. */
export function hashTeamsConversationId(conversationId: string): number {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < conversationId.length; i++) {
    const c = conversationId.charCodeAt(i)
    h1 ^= c
    h1 = Math.imul(h1, 0x01000193) >>> 0
    h2 ^= c + (i & 0xff)
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0
  }
  const combined = ((h1 & 0x1fffff) * 0x100000000 + h2) >>> 0
  // Keep strictly positive safe integer
  return combined > 0 ? combined : 1
}

export function registerTeamsIdentity(conversationId: string): number {
  const existing = convToId.get(conversationId)
  if (existing !== undefined) return existing

  let candidate = hashTeamsConversationId(conversationId)
  while (idToConv.has(candidate) && idToConv.get(candidate) !== conversationId) {
    candidate += 1
  }
  idToConv.set(candidate, conversationId)
  convToId.set(conversationId, candidate)
  savePersisted()
  return candidate
}

export function teamsNumericId(conversationId: string | null): number | null {
  if (!conversationId) return null
  return registerTeamsIdentity(conversationId)
}

export function teamsConversationIdOf(id: number | null): string | null {
  if (id === null) return null
  return idToConv.get(id) ?? null
}

export function _resetTeamsIdentityForTest(): void {
  idToConv.clear()
  convToId.clear()
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(STORAGE_KEY)
    } catch {
      /* ignore */
    }
  }
}
