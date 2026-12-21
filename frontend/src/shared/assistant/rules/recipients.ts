// 从审批的结构化参数里取出实际要发的收件人（编辑后的）。只取地址字符串，主题和正文不碰。

function strings(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
}

/** to、cc、bcc 合并去重，保持出现顺序。 */
export function mergeRecipients(...lists: ReadonlyArray<readonly string[]>): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const list of lists) {
    for (const raw of list) {
      const address = raw.trim()
      if (address && !seen.has(address)) {
        seen.add(address)
        out.push(address)
      }
    }
  }
  return out
}

/** 通用待审批面板用：从工具输入（已叠加编辑）里取收件人。 */
export function recipientsFromInput(input: unknown): string[] {
  if (input == null || typeof input !== 'object' || Array.isArray(input)) return []
  const obj = input as Record<string, unknown>
  return mergeRecipients(strings(obj.to), strings(obj.cc), strings(obj.bcc))
}
