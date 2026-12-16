/**
 * HTML escaping, link sanitization, and link extraction utilities.
 * Note: stripHtml is retained ONLY for outbound/helper use — read paths NEVER strip HTML (P0 #6).
 */

export interface ExtractedLink {
  url: string
  text: string
  contentType?: string
}

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'"
}

export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] !== '#') return NAMED_ENTITIES[entity.toLowerCase()] ?? match
    const codePoint =
      entity[1] === 'x' || entity[1] === 'X'
        ? Number.parseInt(entity.slice(2), 16)
        : Number.parseInt(entity.slice(1), 10)
    return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : match
  })
}

export function stripHtml(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

export function escapeHtmlChars(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function urlScheme(url: string): string | undefined {
  const colon = url.indexOf(':')
  if (colon <= 0) return undefined
  const scheme = url.slice(0, colon)
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*$/.test(scheme)) return undefined
  if (/[/?#]/.test(url.slice(0, colon))) return undefined
  return scheme.toLowerCase()
}

export function sanitizeLinkUrl(url: string): string {
  const scheme = urlScheme(url)
  if (scheme !== undefined && !['http', 'https', 'mailto'].includes(scheme)) {
    return '#'
  }
  return url
}

export function extractLinks(html: string): ExtractedLink[] {
  const links: ExtractedLink[] = []
  for (const m of html.matchAll(
    /<a\s+[^>]*href=["'](?<url>[^"']+)["'][^>]*>(?<text>[\s\S]*?)<\/a>/gi
  )) {
    const url = m.groups?.url ?? ''
    const text = m.groups?.text ?? ''
    if (url && !url.toLowerCase().startsWith('javascript:')) {
      links.push({ url, text: stripHtml(text) || url })
    }
  }

  const itemTypeFirst =
    /<item\s+[^>]*type=["'](?<type>[^"']+)["'][^>]*uri=["'](?<uri>[^"']+)["'][^>]*>/gi
  const itemUriFirst =
    /<item\s+[^>]*uri=["'](?<uri>[^"']+)["'][^>]*type=["'](?<type>[^"']+)["'][^>]*>/gi
  const seen = new Set<string>()
  for (const re of [itemTypeFirst, itemUriFirst]) {
    for (const m of html.matchAll(re)) {
      const type = m.groups?.type ?? ''
      const uri = m.groups?.uri ?? ''
      if (uri && !seen.has(uri)) {
        seen.add(uri)
        links.push({ url: uri, text: type, contentType: type })
      }
    }
  }
  return links
}
