// 收件人是不是外部的：收件人输入框的标记和发送前的确认用同一个判断。

// Fixed org whitelist for internal/external classification (owner decision,
// 2026-07-15). RecipientField can override it via `internalDomains`.
export const DEFAULT_INTERNAL_DOMAINS = ['tp-link.com', 'tp-link.com.hk', 'omadanetworks.com']

/** 地址的域名不在内部域名里。没写完整、看不出域名的不算外部。 */
export function isExternalAddress(
  email: string,
  internalDomains: ReadonlySet<string> = new Set(DEFAULT_INTERNAL_DOMAINS)
): boolean {
  if (internalDomains.size === 0) return false
  const domain = (email.split('@')[1] ?? '').toLowerCase()
  return domain !== '' && !internalDomains.has(domain)
}
