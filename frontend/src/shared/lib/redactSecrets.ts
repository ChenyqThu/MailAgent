// 报错原文给用户看或复制之前，先去掉里面可能带着的密钥和请求头的值。

const MASK = '***'

/** 常见服务商密钥的样子，和出站脱敏的「密钥」一类同一套规则。 */
const KEY_SHAPE_RE =
  /\b(?:sk-(?:ant-|proj-|svcacct-)?[A-Za-z0-9_-]{16,}|mak_[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16})\b/g
/** Cookie 一行里有多个「名字=值」，整行去掉。 */
const COOKIE_RE = /((?:set-)?cookie)([\\"']*\s*[:=]\s*[\\"']*)[^\\"'\r\n]+/gi
/** 认证头的值前面可能有一个方案名（Bearer、Token 等），连同方案名一起去掉。 */
const AUTHORIZATION_RE =
  /(authorization)([\\"']*\s*[:=]\s*[\\"']*)(?:[A-Za-z][\w-]*[ \t]+)?[^\s\\"',;&]+/gi
/** `"x-api-key": "xxx"`、`API key provided: xxx` 这类「名字 + 值」。 */
const NAMED_VALUE_RE =
  /([\w-]*api[-_ ]?key(?: provided)?|[\w-]*auth[-_]?token|(?:access|refresh)[-_]?token|(?:app|client)[-_]?secret|password)([\\"']*\s*[:=]\s*[\\"']*)[^\s\\"',;&]+/gi
const QUERY_KEY_RE = /([?&](?:key|token)=)[^\s"'&]+/gi
const BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g
const URL_USERINFO_RE = /(:\/\/)[^/\s@]+@/g

/** `known`：这次请求用到的密钥原文，形状不认识也要去掉。 */
export function redactSecrets(text: string, known: readonly string[] = []): string {
  let out = text
  for (const secret of known) {
    if (secret.trim() !== '') out = out.split(secret.trim()).join(MASK)
  }
  return out
    .replace(COOKIE_RE, `$1$2${MASK}`)
    .replace(AUTHORIZATION_RE, `$1$2${MASK}`)
    .replace(NAMED_VALUE_RE, `$1$2${MASK}`)
    .replace(QUERY_KEY_RE, `$1${MASK}`)
    .replace(BEARER_RE, `$1 ${MASK}`)
    .replace(KEY_SHAPE_RE, MASK)
    .replace(URL_USERINFO_RE, `$1${MASK}@`)
}
