const CSS_LENGTH_RE = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*(px|pt|pc|in|cm|mm|q|em|rem)?$/i

const NEGATIVE_LEFT_OFFSET_RE = /(?:text-indent|margin(?:-left)?)\s*:[^;]*-/i

const MAX_HANGING_INDENT_PX = 240

const DEFAULT_PADDING_LEFT_PX: Record<string, number> = {
  ul: 24,
  ol: 28,
  blockquote: 14
}

/**
 * Parse a CSS length into px using standard CSS 96dpi ratios (em/rem assume 16px).
 * Returns null for percentages, calc(), auto, or unsupported values.
 */
export function parseCssLengthPx(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const match = CSS_LENGTH_RE.exec(trimmed)
  if (!match) return null

  const value = Number(match[1])
  if (!Number.isFinite(value)) return null

  const unit = (match[2] ?? '').toLowerCase()
  if (value === 0 && !unit) return 0

  switch (unit) {
    case '':
    case 'px':
      return value
    case 'pt':
      return (value * 96) / 72
    case 'pc':
      return value * 16
    case 'in':
      return value * 96
    case 'cm':
      return (value * 96) / 2.54
    case 'mm':
      return (value * 96) / 25.4
    case 'q':
      return (value * 96) / 101.6
    case 'em':
    case 'rem':
      return value * 16
    default:
      return null
  }
}

function roundPx(value: number): number {
  return Math.round(value * 100) / 100
}

function formatPx(value: number): string {
  const rounded = roundPx(value)
  return rounded === 0 ? '0px' : `${rounded}px`
}

function walkLeftOverflow(element: Element, ancestorLeftPx: number): void {
  const tag = element.tagName.toLowerCase()
  let nextAncestorLeftPx = ancestorLeftPx

  if (element instanceof HTMLElement) {
    const rawMl = element.style.marginLeft
    const rawPl = element.style.paddingLeft
    const rawTi = element.style.textIndent

    let mlPx = rawMl ? (parseCssLengthPx(rawMl) ?? 0) : 0
    const plPx = rawPl ? (parseCssLengthPx(rawPl) ?? 0) : 0
    const tiPx = rawTi ? (parseCssLengthPx(rawTi) ?? 0) : 0

    // Clamp negative margin-left so elements/list markers cannot cross x = 0.
    if (mlPx < 0) {
      if (tag === 'li') {
        element.style.marginLeft = '0px'
        mlPx = 0
      } else if (ancestorLeftPx + mlPx < 0) {
        const clamped = ancestorLeftPx > 0 ? -ancestorLeftPx : 0
        element.style.marginLeft = formatPx(clamped)
        mlPx = clamped
      }
    }

    // Restore left offset when negative text-indent exceeds available left gutter
    // (e.g. Word MsoListParagraph where <style> margin-left was stripped by sanitize).
    // Ignore huge off-screen values like -9999px used for screen-reader/image hacks.
    if (tiPx < 0 && -tiPx <= MAX_HANGING_INDENT_PX) {
      const available =
        tag === 'li'
          ? Math.max(0, mlPx) + Math.max(0, plPx)
          : ancestorLeftPx + Math.max(0, mlPx) + Math.max(0, plPx)

      if (available < -tiPx) {
        const trimmedTi = rawTi.trim()
        if (available === 0 && trimmedTi.startsWith('-')) {
          element.style.marginLeft = trimmedTi.slice(1)
          mlPx = -tiPx
        } else {
          const neededMl = mlPx + (-tiPx - available)
          element.style.marginLeft = formatPx(neededMl)
          mlPx = neededMl
        }
      }
    }

    if (tag === 'td' || tag === 'th') {
      nextAncestorLeftPx = 0
    } else {
      const defaultPl = DEFAULT_PADDING_LEFT_PX[tag] ?? 0
      const effPl = rawPl ? Math.max(0, plPx) : defaultPl
      nextAncestorLeftPx = Math.max(0, ancestorLeftPx + mlPx + effPl)
    }
  }

  for (const child of Array.from(element.children)) {
    walkLeftOverflow(child, nextAncestorLeftPx)
  }
}

/**
 * Normalize negative margin-left and hanging text-indent values in sanitized email HTML
 * so left-side characters/list markers are not clipped by the iframe viewport edge.
 */
export function normalizeEmailLeftOverflow(html: string): string {
  if (!html || !NEGATIVE_LEFT_OFFSET_RE.test(html) || typeof DOMParser === 'undefined') {
    return html
  }

  let doc: Document
  try {
    doc = new DOMParser().parseFromString(html, 'text/html')
  } catch {
    return html
  }

  if (!doc.body) return html
  for (const child of Array.from(doc.body.children)) {
    walkLeftOverflow(child, 0)
  }
  return doc.body.innerHTML
}
