export async function forEachWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>
): Promise<void> {
  let next = 0
  const count = Math.min(Math.max(1, limit), items.length)
  const runners = Array.from({ length: count }, async () => {
    while (next < items.length) {
      const index = next++
      await worker(items[index], index)
    }
  })
  await Promise.all(runners)
}

const humanReadableDateFormatter = new Intl.DateTimeFormat('en-US', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
  timeZoneName: 'short'
})

export function formatHumanReadableDate(isoTimestamp: string): string {
  try {
    const date = new Date(isoTimestamp)
    if (Number.isNaN(date.getTime())) return ''
    return humanReadableDateFormatter.format(date)
  } catch {
    return ''
  }
}
