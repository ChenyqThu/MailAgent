/** 死信的 sync_error 是写 Notion 时的异常原文，归成几类人话；原文只进「复制详情」。 */
export function deadLetterReasonKey(
  raw: string
): 'unreachable' | 'schema' | 'rejected' | 'other' {
  if (
    /timed? ?out|timeout|ConnectError|NetworkError|connection (?:refused|reset|failed)|getaddrinfo|ProxyError/i.test(
      raw
    )
  )
    return 'unreachable'
  if (/validation_error|body failed validation|is not a property|is expected to be|Could not find property/i.test(raw)) return 'schema'
  if (
    /unauthorized|restricted_resource|object_not_found|rate_limited|forbidden|\b(?:401|403|404|429)\b/i.test(
      raw
    )
  )
    return 'rejected'
  return 'other'
}
