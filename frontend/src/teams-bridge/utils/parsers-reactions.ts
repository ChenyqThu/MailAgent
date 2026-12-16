export interface ParsedReaction {
  key: string
  user: {
    mri: string
    displayName?: string
  }
  time?: number
}

function parseEmotionsArray(raw: unknown): ParsedReaction[] {
  let items: unknown[]
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) return []
      items = parsed
    } catch {
      return []
    }
  } else if (Array.isArray(raw)) {
    items = raw
  } else {
    return []
  }

  const reactions: ParsedReaction[] = []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const key = typeof entry.key === 'string' ? entry.key : ''
    if (!key) continue

    const users = entry.users
    if (Array.isArray(users)) {
      for (const u of users) {
        if (!u || typeof u !== 'object') continue
        const user = u as Record<string, unknown>
        reactions.push({
          key,
          user: {
            mri: String(user.mri || ''),
            displayName: typeof user.displayName === 'string' ? user.displayName : undefined
          },
          time:
            typeof user.time === 'number'
              ? user.time
              : typeof user.value === 'number'
                ? user.value
                : undefined
        })
      }
      continue
    }

    if (entry.mri) {
      reactions.push({
        key,
        user: {
          mri: String(entry.mri),
          displayName: typeof entry.displayName === 'string' ? entry.displayName : undefined
        },
        time:
          typeof entry.time === 'number'
            ? entry.time
            : typeof entry.value === 'number'
              ? entry.value
              : undefined
      })
    }
  }
  return reactions
}

export function parseReactions(msg: {
  properties?: Record<string, unknown>
  annotationsSummary?: Record<string, unknown>
}): { reactions?: ParsedReaction[]; reactionSummary?: Record<string, number> } {
  const result: { reactions?: ParsedReaction[]; reactionSummary?: Record<string, number> } = {}
  const rawEmotions = msg.properties?.emotions
  if (rawEmotions) {
    const reactions = parseEmotionsArray(rawEmotions)
    if (reactions.length > 0) result.reactions = reactions
  }
  const summary = msg.annotationsSummary
  if (summary && typeof summary === 'object') {
    const emotions = summary.emotions as Record<string, unknown> | undefined
    if (emotions && typeof emotions === 'object') {
      const summaryMap: Record<string, number> = {}
      let hasSummary = false
      for (const [key, count] of Object.entries(emotions)) {
        if (typeof count === 'number' && count > 0) {
          summaryMap[key] = count
          hasSummary = true
        }
      }
      if (hasSummary) result.reactionSummary = summaryMap
    }
  }
  return result
}
