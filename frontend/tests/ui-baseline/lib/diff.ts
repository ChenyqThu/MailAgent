export type Controls = Record<string, string[]>

/** 控件的身份：角色加名称；状态和快捷键算作「改了」。 */
const identity = (line: string): string => line.slice(0, line.indexOf('」') + 1)

function regionsByLine(controls: Controls): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const [region, lines] of Object.entries(controls)) {
    for (const line of lines) map.set(line, [...(map.get(line) ?? []), region])
  }
  return map
}

export function diffControls(before: Controls, after: Controls): string[] {
  const a = regionsByLine(before)
  const b = regionsByLine(after)
  const gone = [...a.keys()].filter((line) => !b.has(line))
  const fresh = [...b.keys()].filter((line) => !a.has(line))
  const out: string[] = []
  for (const line of gone) {
    const next = fresh.find((other) => identity(other) === identity(line))
    if (next === undefined) {
      out.push(`少了 ${line}（原在 ${a.get(line)!.join('、')}）`)
    } else {
      fresh.splice(fresh.indexOf(next), 1)
      out.push(`改了 ${line} → ${next}（${b.get(next)!.join('、')}）`)
    }
  }
  for (const line of fresh) out.push(`多了 ${line}（在 ${b.get(line)!.join('、')}）`)
  for (const [line, regions] of a) {
    const next = b.get(line)
    if (!next) continue
    const lost = regions.filter((r) => !next.includes(r))
    const gained = next.filter((r) => !regions.includes(r))
    if (lost.length && !gained.length) out.push(`少了一处 ${line}（${lost.join('、')}）`)
    else if (gained.length && !lost.length) out.push(`多了一处 ${line}（${gained.join('、')}）`)
    else if (lost.length) out.push(`挪了 ${line}（${lost.join('、')} → ${gained.join('、')}）`)
  }
  return out
}
