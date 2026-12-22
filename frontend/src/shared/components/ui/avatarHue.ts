// 头像色相：八档，均匀分开，按 id 固定。忽略大小写和首尾空格，邮箱在各处写法不同也不变色。

const HUES = [16, 48, 96, 150, 190, 222, 268, 326] as const

export function avatarHue(id: string): number {
  let hash = 0
  for (const char of id.trim().toLowerCase()) {
    hash = (hash * 31 + char.codePointAt(0)!) >>> 0
  }
  return HUES[hash % HUES.length]!
}
