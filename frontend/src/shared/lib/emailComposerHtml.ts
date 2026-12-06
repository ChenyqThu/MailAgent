import DOMPurify from 'dompurify'

import { COMPOSE_LINE_HEIGHT_DEFAULT } from '../state/appearance'
import { EMAIL_PURIFY_OPTS } from './emailSanitize'

/* eslint-disable mailagent/no-raw-hex -- these colors are serialized into portable email content, not app chrome. */

const OFFICE_STYLE_PREFIX = /^(?:mso-|tab-stops?$)/i
const VAR_CSS_VALUE_RE = /\bvar\(/i
const DROP_ELEMENTS = 'style, meta, link, title, xml, script, iframe, object, embed, form'

/** 解析 CSS style 串为有序 [prop, value] 列表（避开引号与 url(...) 内的分号）。 */
function parseStyleDeclarations(raw: string): Array<[string, string]> {
  const result: Array<[string, string]> = []
  let cur = ''
  let quote: '"' | "'" | null = null
  let parenDepth = 0
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!
    if (quote) {
      if (ch === quote && raw[i - 1] !== '\\') quote = null
      cur += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      cur += ch
    } else if (ch === '(') {
      parenDepth++
      cur += ch
    } else if (ch === ')') {
      if (parenDepth > 0) parenDepth--
      cur += ch
    } else if (ch === ';' && parenDepth === 0) {
      const colon = cur.indexOf(':')
      if (colon > 0) {
        const prop = cur.slice(0, colon).trim()
        const val = cur.slice(colon + 1).trim()
        if (prop && val) result.push([prop, val])
      }
      cur = ''
    } else {
      cur += ch
    }
  }
  const colon = cur.indexOf(':')
  if (colon > 0) {
    const prop = cur.slice(0, colon).trim()
    const val = cur.slice(colon + 1).trim()
    if (prop && val) result.push([prop, val])
  }
  return result
}

function getStyleProp(element: Element, propName: string): string | null {
  const raw = element.getAttribute('style')
  if (!raw) return null
  const target = propName.toLowerCase()
  const decls = parseStyleDeclarations(raw)
  for (let i = decls.length - 1; i >= 0; i--) {
    if (decls[i]![0].toLowerCase() === target) return decls[i]![1]
  }
  return null
}

function normalizeCssColorToHex(raw: string): string | null {
  const s = raw.trim().toLowerCase()
  if (!s) return null
  if (s.startsWith('#')) {
    const hex = s.slice(1)
    if (/^[0-9a-f]{3}$/.test(hex)) {
      return `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`
    }
    if (/^[0-9a-f]{6}$/.test(hex)) return `#${hex}`
    return null
  }
  const m =
    /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/.exec(s)
  if (!m) return null
  const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (r > 255 || g > 255 || b > 255) return null
  if (m[4] !== undefined) {
    const rawA = m[4]
    const alpha = rawA.endsWith('%') ? Number(rawA.slice(0, -1)) / 100 : Number(rawA)
    if (!Number.isFinite(alpha) || alpha < 1) return null
  }
  const toHex = (n: number): string => n.toString(16).padStart(2, '0')
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`
}

function cleanInlineStyle(element: HTMLElement): void {
  const raw = element.getAttribute('style')
  if (!raw) return
  const declarations = parseStyleDeclarations(raw)
    .filter(([prop, val]) => !OFFICE_STYLE_PREFIX.test(prop) && !VAR_CSS_VALUE_RE.test(val))
    .map(([prop, val]) => `${prop}: ${val}`)
  if (declarations.length === 0) element.removeAttribute('style')
  else element.setAttribute('style', declarations.join('; '))
}

function cleanOutboundStyleAttr(element: HTMLElement): void {
  const raw = element.getAttribute('style')
  if (!raw) return
  const cleaned: string[] = []
  for (const [prop, val] of parseStyleDeclarations(raw)) {
    if (VAR_CSS_VALUE_RE.test(val)) continue
    const lowerProp = prop.toLowerCase()
    if (lowerProp === 'color' || lowerProp === 'background-color') {
      const hex = normalizeCssColorToHex(val)
      cleaned.push(`${lowerProp}: ${hex ?? val}`)
    } else {
      cleaned.push(`${prop}: ${val}`)
    }
  }
  if (cleaned.length === 0) element.removeAttribute('style')
  else element.setAttribute('style', cleaned.join('; '))
}

function hasColoredAncestor(element: Element, boundary: Element): boolean {
  let cur = element.parentElement
  while (cur && cur !== boundary) {
    if (cur.tagName.toLowerCase() === 'font' && cur.hasAttribute('color')) return true
    const color = getStyleProp(cur, 'color')
    if (color && !/^inherit$/i.test(color)) return true
    cur = cur.parentElement
  }
  return false
}

function appendStyleDeclarations(
  element: HTMLElement,
  pairs: ReadonlyArray<readonly [string, string]>
): void {
  const raw = element.getAttribute('style') ?? ''
  const decls = parseStyleDeclarations(raw)
  const declared = new Set(decls.map(([prop]) => prop.toLowerCase()))
  let changed = false
  for (const [prop, val] of pairs) {
    const key = prop.toLowerCase()
    if (declared.has(key)) continue
    decls.push([prop, val])
    declared.add(key)
    changed = true
  }
  if (changed) {
    element.setAttribute('style', decls.map(([p, v]) => `${p}: ${v}`).join('; '))
  }
}


function unwrapElement(element: Element): void {
  const parent = element.parentNode
  if (!parent) return
  while (element.firstChild) parent.insertBefore(element.firstChild, element)
  element.remove()
}

/**
 * Reduce Office/Outlook clipboard HTML to the subset TipTap can edit safely.
 * Structural table attributes (rowspan/colspan) and normal inline formatting
 * survive; proprietary namespaces, classes, event attributes, and mso styles do not.
 */
export function normalizeEditableEmailHtml(html: string): string {
  const sanitized = DOMPurify.sanitize(html, EMAIL_PURIFY_OPTS)
  if (typeof DOMParser === 'undefined') {
    return sanitized.replace(/\bmso-[\w-]+\s*:[^;"']*;?/gi, '')
  }

  const doc = new DOMParser().parseFromString(sanitized, 'text/html')
  for (const element of Array.from(doc.body.querySelectorAll(DROP_ELEMENTS))) element.remove()

  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_COMMENT)
  const comments: Comment[] = []
  let node = walker.nextNode()
  while (node) {
    comments.push(node as Comment)
    node = walker.nextNode()
  }
  for (const comment of comments) comment.remove()

  for (const element of Array.from(doc.body.querySelectorAll('*'))) {
    const tagName = element.tagName.toLowerCase()
    if (tagName.includes(':')) {
      unwrapElement(element)
      continue
    }
    element.removeAttribute('class')
    element.removeAttribute('id')
    element.removeAttribute('lang')
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase()
      if (name.startsWith('on') || name.startsWith('xmlns:'))
        element.removeAttribute(attribute.name)
    }
    cleanInlineStyle(element as HTMLElement)
  }

  return DOMPurify.sanitize(doc.body.innerHTML, EMAIL_PURIFY_OPTS)
}

/** 出站行距 wrapper 的标记属性。草稿往返回填 (draft-edit) 靠它识别并剥掉上一轮
 *  自己注入的 wrapper —— 既恢复本封的行距选择, 也保证再次发送只有一层 wrapper。 */
export const COMPOSE_LINE_HEIGHT_ATTR = 'data-ma-lh'

/** 出站高亮 span 的标记属性（Outlook 不认 <mark>, 转为带 background-color +
 *  mso-highlight 的 span；草稿回填据此识别并恢复 Highlight mark）。 */
export const COMPOSE_HIGHLIGHT_ATTR = 'data-ma-hl'

/** 顶层 `<p>` 的块间距 —— 与 index.css `.folder-draft-editor .ProseMirror p` 逐字
 *  对齐。编辑区靠 app CSS 拿到这个间距, 而 CSS 从不随邮件发出; 不内联的话收件端
 *  会回落到客户端默认的 1em 上下 margin, 段落间距立刻和撰写时对不上。 */
const COMPOSE_PARAGRAPH_MARGIN = '0 0 12px'

const HEADING_INLINE_STYLES: Record<
  'h1' | 'h2' | 'h3',
  { fontSize: string; fontWeight: string; lineHeight: string; margin: string }
> = {
  h1: { fontSize: '20px', fontWeight: '700', lineHeight: '1.3', margin: '18px 0 8px' },
  h2: { fontSize: '17px', fontWeight: '600', lineHeight: '1.35', margin: '16px 0 8px' },
  h3: { fontSize: '15px', fontWeight: '600', lineHeight: '1.4', margin: '14px 0 6px' }
}

const CODE_FONT_FAMILY = "ui-monospace, 'SF Mono', Menlo, Consolas, 'Courier New', monospace"

function tightenContainerParagraphs(container: Element, gapBetween: string): void {
  const ps = Array.from(container.children).filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement && child.tagName.toLowerCase() === 'p'
  )
  ps.forEach((p, idx) => {
    if (!p.style.margin && !p.style.marginTop) p.style.marginTop = '0'
    if (!p.style.margin && !p.style.marginBottom) {
      p.style.marginBottom = idx === ps.length - 1 ? '0' : gapBetween
    }
  })
}

function resolveComposeLineHeight(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : COMPOSE_LINE_HEIGHT_DEFAULT
}

/** 新输入段整体包一层带 line-height 的 div。引用段在调用侧拼在其**后**(兄弟, 非
 *  嵌套), 故不受影响 —— 引用块出站样式契约 (hr + 引用头 + 原文逐字) 保持不变。 */
function wrapComposeLineHeight(inner: string, lineHeight: number): string {
  return (
    `<div ${COMPOSE_LINE_HEIGHT_ATTR}="${lineHeight}" style="line-height:${lineHeight}">` +
    inner +
    '</div>'
  )
}

export interface ComposeLineHeightStrip {
  /** 剥掉 wrapper 后的内容 (非本工具产出的 HTML 原样返回)。 */
  html: string
  /** wrapper 上记录的行距; 无 wrapper / 值非法时为 null。 */
  lineHeight: number | null
}

/**
 * 剥掉 `serializeEmailComposerHtml` 注入的行距 wrapper。
 *
 * 只认「整段正好是一个顶层 `<div data-ma-lh>`」这一形状 —— 那是我们自己发出的字节;
 * 其他形状 (外部客户端草稿 / 用户粘贴的 div) 一律原样返回, 不做任何猜测性改写。
 */
export function stripComposeLineHeightWrapper(html: string): ComposeLineHeightStrip {
  if (!html || !html.includes(COMPOSE_LINE_HEIGHT_ATTR) || typeof DOMParser === 'undefined') {
    return { html, lineHeight: null }
  }
  let doc: Document
  try {
    doc = new DOMParser().parseFromString(html, 'text/html')
  } catch {
    return { html, lineHeight: null }
  }
  // 忽略纯空白文本节点 (序列化/存盘往返常见), 其余节点多于一个即不是我们的形状。
  const nodes = Array.from(doc.body.childNodes).filter(
    (n) => n.nodeType !== 3 || (n.textContent ?? '').trim().length > 0
  )
  if (nodes.length !== 1 || nodes[0].nodeType !== 1) return { html, lineHeight: null }
  const root = nodes[0] as Element
  if (root.tagName.toLowerCase() !== 'div') return { html, lineHeight: null }
  const raw = root.getAttribute(COMPOSE_LINE_HEIGHT_ATTR)
  if (raw === null) return { html, lineHeight: null }
  const parsed = Number(raw)
  return {
    html: root.innerHTML,
    lineHeight: Number.isFinite(parsed) && parsed > 0 ? parsed : null
  }
}

function countSameTagAncestors(element: Element, tag: 'ul' | 'ol', boundary: Element): number {
  let count = 0
  let cur = element.parentElement
  while (cur && cur !== boundary) {
    if (cur.tagName.toLowerCase() === tag) count++
    cur = cur.parentElement
  }
  return count
}

/**
 * Convert TipTap output into conservative email HTML. The attributes are
 * intentionally traditional because Outlook desktop still relies on them.
 *
 * 行距 (`options.lineHeight`) **始终注入** —— 编辑区的行距来自 app CSS, 从不随邮件
 * 发出, 收件端只能回落到客户端默认 (≈1.2); 内联进出站 HTML 才是「所见即所得」。
 */
export function serializeEmailComposerHtml(
  html: string,
  options: { lineHeight?: number } = {}
): string {
  const lineHeight = resolveComposeLineHeight(options.lineHeight)
  const sanitized = DOMPurify.sanitize(html, EMAIL_PURIFY_OPTS)
  if (typeof DOMParser === 'undefined') return wrapComposeLineHeight(sanitized, lineHeight)

  const doc = new DOMParser().parseFromString(sanitized, 'text/html')

  // TipTap TrailingNode 会在列表/块节点末尾附一个空 <p></p>; 发出去会多出一段空白。
  // <p><br></p> 含子节点保留, 只清纯空尾段。
  if (doc.body.children.length > 1) {
    const last = doc.body.lastElementChild
    if (
      last instanceof HTMLElement &&
      last.tagName.toLowerCase() === 'p' &&
      last.attributes.length === 0 &&
      last.innerHTML.trim() === ''
    ) {
      last.remove()
    }
  }

  for (const mark of Array.from(doc.body.querySelectorAll('mark'))) {
    if (!(mark instanceof HTMLElement)) continue
    const rawBg =
      mark.getAttribute('data-color') ||
      getStyleProp(mark, 'background-color') ||
      mark.style.backgroundColor ||
      ''
    const hexBg = normalizeCssColorToHex(rawBg)
    const hlAttr = hexBg ?? (rawBg.trim() || '#fce7a2')
    const stylePairs: Array<[string, string]> = [
      ['background-color', hlAttr],
      ...(hexBg ? [['mso-highlight', hexBg] as [string, string]] : []),
      ['padding', '0 2px'],
      ['border-radius', '2px']
    ]
    const rawColor = getStyleProp(mark, 'color') || mark.style.color
    if (rawColor && !/^inherit$/i.test(rawColor)) {
      const hexColor = normalizeCssColorToHex(rawColor)
      stylePairs.push(['color', hexColor ?? rawColor])
    }
    const span = doc.createElement('span')
    span.setAttribute(COMPOSE_HIGHLIGHT_ATTR, hlAttr)
    span.setAttribute('style', stylePairs.map(([p, v]) => `${p}: ${v}`).join('; '))
    while (mark.firstChild) span.appendChild(mark.firstChild)
    mark.replaceWith(span)
  }

  for (const mention of Array.from(doc.body.querySelectorAll('span[data-type="mention"]'))) {
    if (!(mention instanceof HTMLElement)) continue
    mention.removeAttribute('class')
    if (!getStyleProp(mention, 'color') && !hasColoredAncestor(mention, doc.body)) {
      appendStyleDeclarations(mention, [['color', '#d9583e']])
    }
  }

  for (const span of Array.from(doc.body.querySelectorAll('span'))) {
    if (!(span instanceof HTMLElement)) continue
    if (span.hasAttribute('style')) cleanOutboundStyleAttr(span)
    if (span.attributes.length === 0) unwrapElement(span)
  }

  for (const heading of Array.from(doc.body.querySelectorAll('h1, h2, h3'))) {
    if (!(heading instanceof HTMLElement)) continue
    const spec = HEADING_INLINE_STYLES[heading.tagName.toLowerCase() as 'h1' | 'h2' | 'h3']
    if (!heading.style.fontSize) heading.style.fontSize = spec.fontSize
    if (!heading.style.fontWeight) heading.style.fontWeight = spec.fontWeight
    if (!heading.style.lineHeight) heading.style.lineHeight = spec.lineHeight
    if (!heading.style.margin && !heading.style.marginTop && !heading.style.marginBottom) {
      heading.style.margin = spec.margin
    }
  }

  for (const bold of Array.from(doc.body.querySelectorAll('strong, b'))) {
    if (!(bold instanceof HTMLElement) || bold.style.fontWeight) continue
    bold.style.fontWeight = '700'
  }

  for (const strike of Array.from(doc.body.querySelectorAll('s, del'))) {
    if (!(strike instanceof HTMLElement) || strike.style.textDecoration) continue
    strike.style.textDecoration = 'line-through'
  }

  for (const link of Array.from(doc.body.querySelectorAll('a[href]'))) {
    if (!(link instanceof HTMLElement)) continue
    if (!link.style.color && !hasColoredAncestor(link, doc.body)) link.style.color = '#1667c2'
    if (!link.style.textDecoration) link.style.textDecoration = 'underline'
  }

  for (const quote of Array.from(doc.body.querySelectorAll('blockquote'))) {
    if (!(quote instanceof HTMLElement)) continue
    if (!quote.style.borderLeft && !quote.style.border) {
      quote.style.borderLeft = '3px solid #d1d5db'
    }
    if (!quote.style.margin && !quote.style.marginTop && !quote.style.marginBottom) {
      quote.style.margin = '12px 0'
    }
    if (!quote.style.padding && !quote.style.paddingLeft) {
      quote.style.padding = '2px 0 2px 14px'
    }
    if (!quote.style.color) quote.style.color = '#5b616b'
    tightenContainerParagraphs(quote, '8px')
  }

  for (const pre of Array.from(doc.body.querySelectorAll('pre'))) {
    if (!(pre instanceof HTMLElement)) continue
    if (!pre.style.fontFamily) pre.style.fontFamily = CODE_FONT_FAMILY
    if (!pre.style.fontSize) pre.style.fontSize = '13px'
    if (!pre.style.lineHeight) pre.style.lineHeight = '1.5'
    if (!pre.style.backgroundColor && !pre.style.background) {
      pre.style.backgroundColor = '#f4f5f7'
    }
    if (!pre.style.color) pre.style.color = '#1f2328'
    if (!pre.style.border && !pre.style.borderTop) pre.style.border = '1px solid #d9dce1'
    if (!pre.style.borderRadius) pre.style.borderRadius = '6px'
    if (!pre.style.padding) pre.style.padding = '12px 14px'
    if (!pre.style.margin && !pre.style.marginTop && !pre.style.marginBottom) {
      pre.style.margin = '12px 0'
    }
    if (!pre.style.overflowX) pre.style.overflowX = 'auto'
    if (!pre.style.whiteSpace) pre.style.whiteSpace = 'pre-wrap'
  }

  for (const code of Array.from(doc.body.querySelectorAll('code'))) {
    if (!(code instanceof HTMLElement)) continue
    if (code.closest('pre')) {
      if (!code.style.fontFamily) code.style.fontFamily = 'inherit'
      if (!code.style.fontSize) code.style.fontSize = 'inherit'
      if (!code.style.backgroundColor && !code.style.background) {
        code.style.backgroundColor = 'transparent'
      }
      if (!code.style.padding) code.style.padding = '0'
      if (!code.style.borderRadius) code.style.borderRadius = '0'
      if (!code.style.color) code.style.color = 'inherit'
    } else {
      if (!code.style.fontFamily) code.style.fontFamily = CODE_FONT_FAMILY
      if (!code.style.fontSize) code.style.fontSize = '13px'
      if (!code.style.backgroundColor && !code.style.background) {
        code.style.backgroundColor = '#f1f3f5'
      }
      if (!code.style.padding) code.style.padding = '1px 5px'
      if (!code.style.borderRadius) code.style.borderRadius = '4px'
    }
  }

  for (const hr of Array.from(doc.body.querySelectorAll('hr'))) {
    if (!(hr instanceof HTMLElement)) continue
    if (!hr.style.border && !hr.style.borderTop) {
      hr.style.border = '0'
      hr.style.borderTop = '1px solid #d9d9d9'
    }
    if (!hr.style.margin && !hr.style.marginTop && !hr.style.marginBottom) {
      hr.style.margin = '16px 0'
    }
  }

  for (const img of Array.from(doc.body.querySelectorAll('img'))) {
    if (!(img instanceof HTMLElement)) continue
    if (!img.style.maxWidth) img.style.maxWidth = '100%'
    if (!img.style.height) img.style.height = 'auto'
  }

  for (const list of Array.from(doc.body.querySelectorAll('ul, ol'))) {
    if (!(list instanceof HTMLElement)) continue
    const tag = list.tagName.toLowerCase() as 'ul' | 'ol'
    const isNested = list.parentElement?.tagName.toLowerCase() === 'li'
    const depth = countSameTagAncestors(list, tag, doc.body)
    const listType =
      tag === 'ul'
        ? depth === 0
          ? 'disc'
          : depth === 1
            ? 'circle'
            : 'square'
        : depth === 0
          ? 'decimal'
          : depth === 1
            ? 'lower-alpha'
            : 'lower-roman'
    if (!list.style.margin && !list.style.marginTop && !list.style.marginBottom) {
      list.style.margin = isNested ? '4px 0 0' : '0 0 12px'
    }
    if (!list.style.paddingLeft && !list.style.padding) {
      list.style.paddingLeft = tag === 'ol' ? '28px' : '24px'
    }
    if (!list.style.listStyleType && !list.style.listStyle) {
      list.style.listStyleType = listType
    }
    if (!list.style.listStylePosition && !list.style.listStyle) {
      list.style.listStylePosition = 'outside'
    }
  }

  for (const li of Array.from(doc.body.querySelectorAll('li'))) {
    if (!(li instanceof HTMLElement)) continue
    if (!li.style.margin && !li.style.marginBottom) {
      li.style.margin = '0 0 4px'
    }
    const directPs = Array.from(li.children).filter(
      (child): child is HTMLElement =>
        child instanceof HTMLElement && child.tagName.toLowerCase() === 'p'
    )
    if (directPs.length === 1 && directPs[0].attributes.length === 0) {
      unwrapElement(directPs[0])
    } else {
      directPs.forEach((p, idx) => {
        if (!p.style.marginTop) p.style.marginTop = '0'
        if (!p.style.marginBottom) {
          p.style.marginBottom = idx === directPs.length - 1 ? '0' : '6px'
        }
      })
    }
  }

  for (const table of Array.from(doc.body.querySelectorAll('table'))) {
    if (!(table instanceof HTMLElement)) continue
    table.removeAttribute('class')
    table.setAttribute('border', '1')
    table.setAttribute('cellpadding', '0')
    table.setAttribute('cellspacing', '0')
    table.setAttribute('role', 'table')
    table.style.borderCollapse = 'collapse'
    table.style.borderSpacing = '0'
    table.style.maxWidth = '100%'
    table.style.border = '1px solid #d9d9d9'
  }
  for (const cell of Array.from(doc.body.querySelectorAll('td, th'))) {
    if (!(cell instanceof HTMLElement)) continue
    cell.setAttribute('valign', 'top')
    cell.style.border = '1px solid #d9d9d9'
    cell.style.padding = '6px 8px'
    cell.style.verticalAlign = 'top'
    tightenContainerParagraphs(cell, '6px')
  }
  for (const header of Array.from(doc.body.querySelectorAll('th'))) {
    header.style.backgroundColor = '#f3f4f6'
    header.style.fontWeight = '600'
  }
  // 顶层段落的块间距。已带自己 margin 的段落 (粘贴进来的外部 HTML) 不动 —— 编辑区
  // 里 inline style 本来就压过 .ProseMirror p 规则, 保留它才是所见即所得。
  for (const child of Array.from(doc.body.children)) {
    if (!(child instanceof HTMLElement) || child.tagName.toLowerCase() !== 'p') continue
    if (child.style.margin || child.style.marginBottom) continue
    child.style.margin = COMPOSE_PARAGRAPH_MARGIN
  }

  return wrapComposeLineHeight(
    DOMPurify.sanitize(doc.body.innerHTML, EMAIL_PURIFY_OPTS),
    lineHeight
  )
}
/* eslint-enable mailagent/no-raw-hex */
