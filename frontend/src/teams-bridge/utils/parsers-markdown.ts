/**
 * Zero-dependency Markdown -> Teams-compatible HTML renderer (kept aligned with
 * upstream `parsers-markdown.js` semantics; raw HTML is always escaped/stripped).
 */
import { escapeHtmlChars, sanitizeLinkUrl } from './parsers-html'

function renderInline(text: string): string {
  // Process code spans first using placeholders so bold/italic/links inside `...` stay literal.
  const codeSpans: string[] = []
  let work = text.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    const idx = codeSpans.length
    codeSpans.push(`<code>${escapeHtmlChars(code)}</code>`)
    return `\uE002CODE_${idx}\uE003`
  })

  // Escape HTML special chars before introducing markup.
  work = escapeHtmlChars(work)

  // Preserve safe inline <u>underline</u> and <mark>highlight</mark> tags produced by the composer toolbar.
  work = work.replace(/&lt;u&gt;([\s\S]+?)&lt;\/u&gt;/gi, '<u>$1</u>')
  work = work.replace(/&lt;mark&gt;([\s\S]+?)&lt;\/mark&gt;/gi, '<mark>$1</mark>')

  // Links: [label](url)
  work = work.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, rawHref: string) => {
    const safeUrl = sanitizeLinkUrl(rawHref).replace(/"/g, '&quot;')
    return `<a href="${safeUrl}">${label}</a>`
  })

  // Bold: **text** or __text__
  work = work.replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_m, a?: string, b?: string) => `<b>${a ?? b ?? ''}</b>`)
  // Strikethrough: ~~text~~
  work = work.replace(/~~(.+?)~~/g, '<s>$1</s>')
  // Italic: *text* or _text_
  work = work.replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, '<i>$1</i>')
  work = work.replace(/(?<![\w])_([^_\n]+)_(?![\w])/g, '<i>$1</i>')

  // Line breaks inside paragraphs
  work = work.replace(/\n/g, '<br>')

  // Restore code spans
  work = work.replace(/\uE002CODE_(\d+)\uE003/g, (_m, i: string) => codeSpans[Number(i)] ?? '')
  return work
}

function isTableRow(line: string): boolean {
  const t = line.trim()
  return /^\|.*\|$/.test(t) && t.includes('|', 1)
}

function isTableSep(line: string): boolean {
  const t = line.trim()
  return /^\|[\s:|-]+\|$/.test(t) && t.includes('-', 1)
}

function splitTableCells(line: string): string[] {
  const t = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return t.split('|').map((c) => c.trim())
}

export function markdownToTeamsHtml(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const blocks: Array<{ kind: 'text' | 'other'; html: string }> = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    // Blank line(s)
    if (line.trim() === '') {
      let blankCount = 0
      while (i < lines.length && lines[i].trim() === '') {
        blankCount++
        i++
      }
      // Blank lines between two text blocks become <p>&nbsp;</p> per extra blank line
      if (blankCount > 1 && blocks.length > 0 && blocks[blocks.length - 1].kind === 'text') {
        blocks.push({ kind: 'other', html: '<p>&nbsp;</p>'.repeat(blankCount - 1) })
      }
      continue
    }

    // Fenced code block
    const fence = /^```/.exec(line.trim())
    if (fence) {
      i++
      const codeLines: string[] = []
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      blocks.push({
        kind: 'other',
        html: `<pre><code>${escapeHtmlChars(codeLines.join('\n'))}</code></pre>`
      })
      continue
    }

    // Horizontal rule
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      blocks.push({ kind: 'other', html: '<hr>' })
      i++
      continue
    }

    // Heading -> bold paragraph
    const heading = /^\s*#{1,6}\s+(.+)$/.exec(line)
    if (heading) {
      blocks.push({ kind: 'text', html: `<p><b>${renderInline(heading[1])}</b></p>` })
      i++
      continue
    }

    // Blockquote
    if (/^\s*>/.test(line)) {
      const qLines: string[] = []
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        qLines.push(lines[i].replace(/^\s*>\s?/, ''))
        i++
      }
      blocks.push({
        kind: 'other',
        html: `<blockquote>${markdownToTeamsHtml(qLines.join('\n'))}</blockquote>`
      })
      continue
    }

    // Table
    if (i + 1 < lines.length && isTableRow(line) && isTableSep(lines[i + 1])) {
      const rows: string[][] = [splitTableCells(line)]
      i += 2
      while (i < lines.length && isTableRow(lines[i])) {
        rows.push(splitTableCells(lines[i]))
        i++
      }
      const trs = rows
        .map((cells) => `<tr>${cells.map((c) => `<td><p>${renderInline(c)}</p></td>`).join('')}</tr>`)
        .join('')
      blocks.push({ kind: 'other', html: `<table><tbody>${trs}</tbody></table>` })
      continue
    }

    // Unordered or ordered list
    const ulMatch = /^\s*[-*]\s+(.+)$/.exec(line)
    const olMatch = /^\s*\d+[.)]\s+(.+)$/.exec(line)
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch)
      const tag = ordered ? 'ol' : 'ul'
      const itemRe = ordered ? /^\s*\d+[.)]\s+(.+)$/ : /^\s*[-*]\s+(.+)$/
      const items: string[] = []
      while (i < lines.length) {
        const m = itemRe.exec(lines[i])
        if (!m) break
        items.push(`<li><p>${renderInline(m[1])}</p></li>`)
        i++
      }
      blocks.push({ kind: 'other', html: `<${tag}>${items.join('')}</${tag}>` })
      continue
    }

    // Paragraph (consecutive non-blank, non-block lines)
    const pLines: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^```/.test(lines[i].trim()) &&
      !/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(lines[i]) &&
      !/^\s*#{1,6}\s+/.test(lines[i]) &&
      !/^\s*>/.test(lines[i]) &&
      !/^\s*(?:[-*]|\d+[.)])\s+/.test(lines[i]) &&
      !(i + 1 < lines.length && isTableRow(lines[i]) && isTableSep(lines[i + 1]))
    ) {
      pLines.push(lines[i])
      i++
    }
    blocks.push({ kind: 'text', html: `<p>${renderInline(pLines.join('\n'))}</p>` })
  }

  return blocks.map((b) => b.html).join('') || '<p></p>'
}

export function hasMarkdownFormatting(text: string): boolean {
  if (/```[\s\S]*```/.test(text)) return true
  if (/`[^`]+`/.test(text)) return true
  if (/\*\*.+?\*\*/.test(text) || /__.+?__/.test(text)) return true
  if (/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/.test(text)) return true
  if (/~~.+?~~/.test(text)) return true
  if (/<(?:u|mark)>[\s\S]+?<\/(?:u|mark)>/i.test(text)) return true
  if (/\[[^\]]+\]\([^)\s]+\)/.test(text)) return true
  if (/^\s*[-*]\s+/m.test(text)) return true
  if (/^\s*\d+[.)]\s+/m.test(text)) return true
  if (/^\s*>|^\s*#{1,6}\s|!\[[^\]]*\]\(/m.test(text)) return true
  const lines = text.split('\n').map((l) => l.trim())
  for (let i = 0; i < lines.length - 1; i++) {
    if (isTableRow(lines[i]) && isTableSep(lines[i + 1])) return true
  }
  if (/\n/.test(text)) return true
  return false
}

export interface QuotedReplyHtmlInput {
  messageId: string
  senderMri?: string
  senderName?: string
  previewText?: string
  timestampLabel?: string
  sentAtMs?: number
}

function formatQuoteTimestampUtc(sentAtMs: number): string {
  const date = new Date(sentAtMs)
  if (Number.isNaN(date.getTime())) return ''
  const yyyy = date.getUTCFullYear()
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(date.getUTCDate()).padStart(2, '0')
  const hh = String(date.getUTCHours()).padStart(2, '0')
  const min = String(date.getUTCMinutes()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`
}

/** P1 #17 helper: wraps a quoted reply `<blockquote>` ahead of reply HTML. */
export function buildQuotedReplyHtml(quote: QuotedReplyHtmlInput): string {
  const safeId = escapeHtmlChars(quote.messageId.trim())
  const safeMri = quote.senderMri ? escapeHtmlChars(quote.senderMri.trim()) : ''
  const safeName = quote.senderName ? escapeHtmlChars(quote.senderName.trim()) : ''
  const safePreview = quote.previewText ? escapeHtmlChars(quote.previewText) : ''
  const resolvedTimeLabel =
    quote.timestampLabel?.trim() ||
    (typeof quote.sentAtMs === 'number' && Number.isFinite(quote.sentAtMs) && quote.sentAtMs > 0
      ? formatQuoteTimestampUtc(quote.sentAtMs)
      : '')

  const innerParts: string[] = []
  if (safeName || safeMri) {
    innerParts.push(
      `<strong itemprop="mri"${safeMri ? ` itemid="${safeMri}"` : ''}>${safeName || safeMri}</strong>`
    )
  }
  if (resolvedTimeLabel) {
    innerParts.push(`<span itemprop="time" itemid="${safeId}">${escapeHtmlChars(resolvedTimeLabel)}</span>`)
  }
  if (safePreview || innerParts.length === 0) {
    innerParts.push(`<p itemprop="preview">${safePreview}</p>`)
  }
  return `<blockquote itemscope itemtype="http://schema.skype.com/Reply" itemid="${safeId}">${innerParts.join('')}</blockquote>`
}
