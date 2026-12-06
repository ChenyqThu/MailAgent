// @vitest-environment happy-dom

import { describe, expect, test } from 'vitest'

import {
  COMPOSE_HIGHLIGHT_ATTR,
  COMPOSE_LINE_HEIGHT_ATTR,
  normalizeEditableEmailHtml,
  serializeEmailComposerHtml,
  stripComposeLineHeightWrapper
} from '../../src/shared/lib/emailComposerHtml'
import { assessDraftHtml } from '../../src/shared/lib/draftHtmlGate'
import { sanitizeEmailHtml } from '../../src/shared/lib/emailSanitize'
import { splitQuoteHtml } from '../../src/shared/lib/quoteSplit'
import { COMPOSE_LINE_HEIGHT_DEFAULT } from '../../src/shared/state/appearance'

describe('normalizeEditableEmailHtml', () => {
  test('preserves table structure while removing Office-only markup', () => {
    const html =
      '<style>.grid{mso-cellspacing:0}</style>' +
      '<table class="MsoTableGrid" style="mso-padding-alt:0; color: red" onclick="x()">' +
      '<tr><td rowspan="2">A</td><td><o:p>B</o:p></td></tr><tr><td>C</td></tr></table>'
    const output = normalizeEditableEmailHtml(html)

    expect(output).toContain('<table')
    expect(output).toContain('rowspan="2"')
    expect(output).toContain('B')
    expect(output).not.toMatch(/Mso|mso-|onclick|<style|<o:p/i)
  })
})

describe('serializeEmailComposerHtml', () => {
  test('adds conservative Outlook-compatible table attributes and inline styles', () => {
    const output = serializeEmailComposerHtml(
      '<table class="compose-email-table"><tbody><tr><th>H</th><td>A</td></tr></tbody></table>'
    )

    expect(output).toContain('border="1"')
    expect(output).toContain('cellpadding="0"')
    expect(output).toContain('cellspacing="0"')
    expect(output).toContain('border-collapse: collapse')
    expect(output).toContain('padding: 6px 8px')
    expect(output).toContain('background-color: #f3f4f6')
    expect(output).not.toContain('compose-email-table')
  })

  test('sanitizes unsafe attributes and elements before export', () => {
    const output = serializeEmailComposerHtml(
      '<table onclick="alert(1)"><tr><td><script>alert(1)</script>safe</td></tr></table>'
    )
    expect(output).toContain('safe')
    expect(output).not.toMatch(/onclick|script|alert/i)
  })
})

// 行距所见即所得: 编辑区行距来自 app CSS (从不随邮件发出), 不内联进出站 HTML 的话
// 收件端只能回落到客户端默认 (≈1.2) —— 这是本批修复的本体。
describe('serializeEmailComposerHtml — 行距注入', () => {
  test('未传 lineHeight 也注入 wrapper (默认值 = COMPOSE_LINE_HEIGHT_DEFAULT)', () => {
    const output = serializeEmailComposerHtml('<p>正文A</p>')
    expect(output).toContain(`${COMPOSE_LINE_HEIGHT_ATTR}="${COMPOSE_LINE_HEIGHT_DEFAULT}"`)
    expect(output).toContain(`line-height:${COMPOSE_LINE_HEIGHT_DEFAULT}`)
    expect(output).toContain('正文A')
  })

  test('显式 lineHeight 数值原样注入 (属性 + 内联样式两处)', () => {
    const output = serializeEmailComposerHtml('<p>正文B</p>', { lineHeight: 1.75 })
    expect(output).toContain(`${COMPOSE_LINE_HEIGHT_ATTR}="1.75"`)
    expect(output).toContain('line-height:1.75')
    expect(output).not.toContain('line-height:1.5')
  })

  test('顶层 <p> 内联块间距 (邮件客户端默认 1em margin 会和编辑区对不上)', () => {
    const output = serializeEmailComposerHtml('<p>段一</p><p>段二</p>')
    // CSSOM 会把 `0` 规范成 `0px`, 两种写法等价 —— 断言容忍两者。
    expect(output.match(/margin:\s*0(?:px)? 0(?:px)? 12px/g)).toHaveLength(2)
  })

  test('段落自带 margin (粘贴进来的外部 HTML) 不被覆盖', () => {
    const output = serializeEmailComposerHtml('<p style="margin: 4px 0">自带间距</p>')
    expect(output).toContain('margin: 4px 0')
    expect(output).not.toMatch(/margin:\s*0(?:px)? 0(?:px)? 12px/)
  })

  test('阅读区 sanitize 不剥行距内联样式 (自家详情 iframe 才能显示同一行距)', () => {
    // EmailBodyFrame 用同一套 EMAIL_PURIFY_OPTS 消毒。iframe 的 BODY_CSS 只在 body
    // 上设 `line-height: var(--ma-body-lh, 1.15)` 且无 !important, 元素自身的内联
    // 声明恒压过继承值 → 收到自己发的信, 阅读区显示的就是撰写时的行距。
    const sent = serializeEmailComposerHtml('<p>自己发给自己</p>', { lineHeight: 1.5 })
    const rendered = sanitizeEmailHtml(sent)
    expect(rendered).toContain('line-height:1.5')
    expect(rendered).toContain(COMPOSE_LINE_HEIGHT_ATTR)
  })

  test('表格样式与行距 wrapper 共存 (wrapper 不吃掉 Outlook 兼容属性)', () => {
    const output = serializeEmailComposerHtml('<table><tr><td>格</td></tr></table>', {
      lineHeight: 1.3
    })
    expect(output).toContain('line-height:1.3')
    expect(output).toContain('border="1"')
    expect(output).toContain('cellpadding="0"')
  })

  test('引用段拼在 wrapper 之后 (兄弟, 非嵌套) → 引用块字节不受行距影响', () => {
    const quote =
      '<div data-ma-quote="1"><hr><div>在 X 写道：</div><p style="color:#123456">原文Q</p></div>'
    // ComposePanel.getSanitizedHtml 的拼装顺序: 序列化新输入段, 再拼 sanitize 后的引用。
    const body = serializeEmailComposerHtml('<p>新写的</p>', { lineHeight: 1.75 })
    const sent = body + sanitizeEmailHtml(quote)
    // 引用段整体落在 wrapper 字节之外 (wrapper 已闭合), 不是被它包住。
    expect(sent.startsWith(body)).toBe(true)
    const quotePart = sent.slice(body.length)
    expect(quotePart).toContain('data-ma-quote="1"')
    // 引用块原文逐字保留 (sanitize 不改写 inline style)。
    expect(quotePart).toContain('color:#123456')
    // 引用段内不含行距标记 (只有新输入段那一层 wrapper 带)。
    expect(quotePart).not.toContain(COMPOSE_LINE_HEIGHT_ATTR)
    expect(quotePart).not.toContain('line-height')
  })
})

describe('stripComposeLineHeightWrapper — 草稿往返防嵌套', () => {
  test('剥掉自己注入的 wrapper 并回读行距值', () => {
    const wrapped = serializeEmailComposerHtml('<p>回填正文</p>', { lineHeight: 1.3 })
    const { html, lineHeight } = stripComposeLineHeightWrapper(wrapped)
    expect(lineHeight).toBe(1.3)
    expect(html).toContain('回填正文')
    expect(html).not.toContain(COMPOSE_LINE_HEIGHT_ATTR)
  })

  test('非本工具产出的 HTML 原样返回 (不做猜测性改写)', () => {
    for (const html of ['<p>外部客户端草稿</p>', '<div>用户自己的 div</div><p>尾随</p>', '']) {
      expect(stripComposeLineHeightWrapper(html)).toEqual({ html, lineHeight: null })
    }
  })

  test('发送→存草稿→再编辑→再发送: 恒只有一层 wrapper, 行距不漂移', () => {
    const first = serializeEmailComposerHtml('<p>初稿</p>', { lineHeight: 1.75 })
    const draft = first + sanitizeEmailHtml('<div data-ma-quote="1"><p>引用段</p></div>')

    // draft-edit 回填: 先按 marker 拆分, 回复段进 TipTap 前剥 wrapper。
    const { reply, quote } = splitQuoteHtml(draft)
    const restored = stripComposeLineHeightWrapper(reply)
    expect(restored.lineHeight).toBe(1.75)
    expect(restored.html).not.toContain(COMPOSE_LINE_HEIGHT_ATTR)

    // 再次发送: 用回填出来的行距重新序列化。
    const second =
      serializeEmailComposerHtml(restored.html, { lineHeight: restored.lineHeight ?? undefined }) +
      sanitizeEmailHtml(quote ?? '')
    expect(second.match(new RegExp(COMPOSE_LINE_HEIGHT_ATTR, 'g'))).toHaveLength(1)
    expect(second).toContain(`${COMPOSE_LINE_HEIGHT_ATTR}="1.75"`)
    expect(second).toContain('初稿')
    expect(second).toContain('引用段')
    expect(second).toContain('data-ma-quote="1"')
  })
})

describe('serializeEmailComposerHtml — 加粗与列表出站内联', () => {
  test('strong/b 内联 font-weight: 700，彩色加粗保留原色并被 sanitize 放行', () => {
    const raw =
      '<p><strong>加粗</strong> 与 <span style="color: #CC2F24;"><strong>红粗</strong></span> 与 <b>旧粗</b></p>'
    const output = serializeEmailComposerHtml(raw)
    const doc = new DOMParser().parseFromString(output, 'text/html')

    const strongs = Array.from(doc.querySelectorAll('strong, b')) as HTMLElement[]
    expect(strongs).toHaveLength(3)
    for (const el of strongs) {
      expect(el.style.fontWeight).toBe('700')
    }
    const redSpan = doc.querySelector('span') as HTMLElement
    expect(redSpan.style.color).toBeTruthy()
    expect(sanitizeEmailHtml(output)).toContain('font-weight: 700')
  })

  test('无序列表与多级嵌套内联 list-style-type / padding / margin', () => {
    const raw =
      '<ul><li><p>一级</p><ul><li><p>二级</p><ul><li><p>三级</p></li></ul></li></ul></li></ul>'
    const output = serializeEmailComposerHtml(raw)
    const doc = new DOMParser().parseFromString(output, 'text/html')
    const uls = Array.from(doc.querySelectorAll('ul')) as HTMLElement[]

    expect(uls).toHaveLength(3)
    expect(uls[0].style.listStyleType).toBe('disc')
    expect(uls[0].style.paddingLeft).toBe('24px')
    expect(uls[0].style.margin).toMatch(/^0(?:px)? 0(?:px)? 12px$/)
    expect(uls[0].style.listStylePosition).toBe('outside')

    expect(uls[1].style.listStyleType).toBe('circle')
    expect(uls[1].style.margin).toMatch(/^4px 0(?:px)? 0(?:px)?$/)

    expect(uls[2].style.listStyleType).toBe('square')
    expect(uls[2].style.margin).toMatch(/^4px 0(?:px)? 0(?:px)?$/)
  })

  test('有序列表与多级嵌套内联 decimal / lower-alpha / lower-roman 且不锁死 type 属性', () => {
    const raw =
      '<ol><li><p>一</p><ol><li><p>a</p><ol><li><p>i</p></li></ol></li></ol></li></ol>'
    const output = serializeEmailComposerHtml(raw)
    const doc = new DOMParser().parseFromString(output, 'text/html')
    const ols = Array.from(doc.querySelectorAll('ol')) as HTMLElement[]

    expect(ols).toHaveLength(3)
    expect(ols[0].style.listStyleType).toBe('decimal')
    expect(ols[0].style.paddingLeft).toBe('28px')
    expect(ols[0].style.margin).toMatch(/^0(?:px)? 0(?:px)? 12px$/)
    expect(ols[1].style.listStyleType).toBe('lower-alpha')
    expect(ols[2].style.listStyleType).toBe('lower-roman')
    for (const ol of ols) {
      expect(ol.hasAttribute('type')).toBe(false)
    }
  })

  test('li 内单无属性 <p> 拆壳，多段或带样式 <p> 保留并收紧间距', () => {
    const raw =
      '<ul><li><p>单项</p></li><li><p>首段</p><p>次段</p></li><li><p style="margin-left: 8px">带样式</p></li></ul>'
    const output = serializeEmailComposerHtml(raw)
    const doc = new DOMParser().parseFromString(output, 'text/html')
    const lis = Array.from(doc.querySelectorAll('li')) as HTMLElement[]

    expect(lis[0].querySelector(':scope > p')).toBeNull()
    expect(lis[0].textContent).toBe('单项')
    expect(lis[0].style.margin).toMatch(/^0(?:px)? 0(?:px)? 4px$/)

    const multiPs = Array.from(lis[1].querySelectorAll(':scope > p')) as HTMLElement[]
    expect(multiPs).toHaveLength(2)
    expect(multiPs[0].style.marginTop).toMatch(/^0(?:px)?$/)
    expect(multiPs[0].style.marginBottom).toBe('6px')
    expect(multiPs[1].style.marginTop).toMatch(/^0(?:px)?$/)
    expect(multiPs[1].style.marginBottom).toMatch(/^0(?:px)?$/)

    const styledP = lis[2].querySelector(':scope > p') as HTMLElement
    expect(styledP).not.toBeNull()
    expect(styledP.style.marginLeft).toBe('8px')
    expect(styledP.style.marginBottom).toMatch(/^0(?:px)?$/)
  })

  test('清掉 TipTap 末尾空 <p></p>，但保留有意输入的空行 <p><br></p>', () => {
    const withTrailingEmpty = serializeEmailComposerHtml('<ol><li><p>项</p></li></ol><p></p>')
    const doc1 = new DOMParser().parseFromString(withTrailingEmpty, 'text/html')
    const wrapper1 = doc1.body.firstElementChild as HTMLElement
    expect(wrapper1.lastElementChild?.tagName.toLowerCase()).toBe('ol')

    const withIntentionalBreak = serializeEmailComposerHtml(
      '<ol><li><p>项</p></li></ol><p><br></p>'
    )
    const doc2 = new DOMParser().parseFromString(withIntentionalBreak, 'text/html')
    const wrapper2 = doc2.body.firstElementChild as HTMLElement
    expect(wrapper2.lastElementChild?.tagName.toLowerCase()).toBe('p')
  })

  test('草稿往返：加粗与嵌套列表经过 stripComposeLineHeightWrapper + assessDraftHtml 仍可编辑且不重复', () => {
    const first = serializeEmailComposerHtml(
      '<p><strong>重点</strong></p><ol><li><p>第一项</p><ul><li><p>子项</p></li></ul></li></ol>'
    )
    const { html } = stripComposeLineHeightWrapper(first)
    const assessment = assessDraftHtml(html)
    expect(assessment.compatibility).toBe('editable')
    expect(assessment.html).toContain('重点')
    expect(assessment.html).toContain('<ol')
    expect(assessment.html).toContain('<ul')
  })
})

describe('serializeEmailComposerHtml — 全格式控件出站一致性', () => {
  test('字体颜色 rgb() 归一为 hex，剥离 var(--...)，并拆掉空无属性 <span>', () => {
    const raw =
      '<p><span style="color: rgb(204, 47, 36);">红字</span>' +
      '<span style="color: var(--c-redTexSec);">死变量</span>' +
      '<span><strong>空壳加粗</strong></span></p>'
    const out = serializeEmailComposerHtml(raw)
    expect(out).toContain('color: #cc2f24')
    expect(out).not.toContain('var(--')
    expect(out).not.toContain('<span>')
    expect(out).toContain('死变量')
    expect(out).toContain('空壳加粗')

    // 粘贴清洗同样剥掉 var(--...)
    const pasted = normalizeEditableEmailHtml('<p><span style="color: var(--x); font-size: 16px;">A</span></p>')
    expect(pasted).not.toContain('var(--')
    expect(pasted).toContain('font-size: 16px')
  })

  test('<mark> 高亮转为 Outlook 兼容 <span data-ma-hl>（含 hex background-color 与 mso-highlight）并通过 sanitize', () => {
    const raw =
      '<p><span style="color: #CC2F24;"><strong><mark data-color="#F5E342" style="background-color: rgb(245, 227, 66); color: inherit;">重点高亮</mark></strong></span></p>'
    const out = serializeEmailComposerHtml(raw)
    const doc = new DOMParser().parseFromString(out, 'text/html')

    expect(doc.querySelector('mark')).toBeNull()
    const hl = doc.querySelector(`span[${COMPOSE_HIGHLIGHT_ATTR}]`) as HTMLElement
    expect(hl).not.toBeNull()
    expect(hl.getAttribute(COMPOSE_HIGHLIGHT_ATTR)).toBe('#f5e342')
    const rawStyle = hl.getAttribute('style') ?? ''
    expect(rawStyle).toContain('background-color: #f5e342')
    expect(rawStyle).toContain('mso-highlight: #f5e342')
    expect(hl.textContent).toBe('重点高亮')

    const sanitized = sanitizeEmailHtml(out)
    expect(sanitized).toContain(COMPOSE_HIGHLIGHT_ATTR)
    expect(sanitized).toContain('mso-highlight: #f5e342')
    expect(sanitized).toContain('color: #cc2f24')
  })

  test('H1/H2/H3、删除线、链接、引用块、代码块、行内代码、分割线、图片、@提及与表格单元段落内联样式', () => {
    const raw =
      '<h1>一级标题</h1><h2>二级标题</h2><h3>三级标题</h3>' +
      '<p><s>删</s> <a href="https://example.com">链</a> ' +
      '<span style="color: #CC2F24;"><a href="https://example.com/c">红链</a></span> ' +
      '<code>inline_code()</code> ' +
      '<span class="compose-mention text-coral font-medium" data-type="mention" data-id="alice@acme.test" data-label="Alice Chen">@Alice Chen</span></p>' +
      '<blockquote><p>引用一</p><p>引用二</p></blockquote>' +
      '<pre><code>const x = 1;</code></pre>' +
      '<hr>' +
      '<p><img src="data:image/png;base64,iVBORw0KGgo="></p>' +
      '<table><tbody><tr><th><p>头</p></th><td><p>一</p><p>二</p></td></tr></tbody></table>'
    const out = serializeEmailComposerHtml(raw)
    const doc = new DOMParser().parseFromString(out, 'text/html')

    const h1 = doc.querySelector('h1') as HTMLElement
    const h2 = doc.querySelector('h2') as HTMLElement
    const h3 = doc.querySelector('h3') as HTMLElement
    expect(h1.style.fontSize).toBe('20px')
    expect(h1.style.fontWeight).toBe('700')
    expect(h2.style.fontSize).toBe('17px')
    expect(h3.style.fontSize).toBe('15px')

    const strike = doc.querySelector('s') as HTMLElement
    expect(strike.style.textDecoration).toContain('line-through')

    const links = Array.from(doc.querySelectorAll('a')) as HTMLElement[]
    expect(links[0].style.color).toBeTruthy()
    expect(links[0].style.textDecoration).toContain('underline')
    expect(links[1].style.color).toBe('') // 红链继承外层 #CC2F24

    const quote = doc.querySelector('blockquote') as HTMLElement
    expect(quote.style.borderLeft).toContain('3px solid')
    expect(quote.style.paddingLeft).toBe('14px')
    const qPs = Array.from(quote.querySelectorAll(':scope > p')) as HTMLElement[]
    expect(qPs[0].style.marginBottom).toBe('8px')
    expect(qPs[1].style.marginBottom).toMatch(/^0(?:px)?$/)

    const pre = doc.querySelector('pre') as HTMLElement
    expect(pre.style.whiteSpace).toBe('pre-wrap')
    expect(pre.style.backgroundColor).toBeTruthy()
    const preCode = pre.querySelector('code') as HTMLElement
    expect(preCode.style.backgroundColor).toBe('transparent')

    const inlineCode = Array.from(doc.querySelectorAll('code')).find(
      (c) => !c.closest('pre')
    ) as HTMLElement
    expect(inlineCode.style.backgroundColor).toBeTruthy()
    expect(inlineCode.style.padding).toBe('1px 5px')

    const hr = doc.querySelector('hr') as HTMLElement
    expect(hr.style.borderTopWidth || hr.style.borderTop).toBeTruthy()

    const img = doc.querySelector('img') as HTMLElement
    expect(img.style.maxWidth).toBe('100%')
    expect(img.style.height).toBe('auto')

    const mention = doc.querySelector('span[data-type="mention"]') as HTMLElement
    expect(mention.hasAttribute('class')).toBe(false)
    expect(mention.style.color).toBeTruthy()
    expect(mention.style.fontWeight).toBe('')

    const tdPs = Array.from(doc.querySelectorAll('td > p')) as HTMLElement[]
    expect(tdPs[0].style.marginBottom).toBe('6px')
    expect(tdPs[1].style.marginBottom).toMatch(/^0(?:px)?$/)
  })

  test('全格式混合文档经过 stripComposeLineHeightWrapper + assessDraftHtml 往返仍可编辑', () => {
    const first = serializeEmailComposerHtml(
      '<h1>标题</h1><p><span style="color: #CC2F24;">红</span> <mark data-color="#FCE7A2" style="background-color: #FCE7A2; color: inherit;">亮</mark> ' +
        '<s>删</s> <code>x</code> <a href="https://example.com">链</a> ' +
        '<span class="compose-mention" data-type="mention" data-id="a@x.com" data-label="Alice">@Alice</span></p>' +
        '<blockquote><p>引</p></blockquote><pre><code>code</code></pre><hr>' +
        '<p><img src="data:image/png;base64,iVBORw0KGgo="></p>'
    )
    const { html } = stripComposeLineHeightWrapper(first)
    const assessment = assessDraftHtml(html)
    // 出站带 mso-highlight 时由 normalizeEditableEmailHtml 剥掉 mso-* 后仍可编辑
    expect(assessment.compatibility).toBe('normalize-editable')
    expect(assessment.html).not.toContain('mso-highlight')
    expect(assessment.html).toContain(COMPOSE_HIGHLIGHT_ATTR)
    expect(assessment.html).toContain('color: #cc2f24')
    expect(assessment.html).toContain('data-type="mention"')
    expect(assessment.html).toContain('<h1')
    expect(assessment.html).toContain('<blockquote')
    expect(assessment.html).toContain('<pre')
  })
})
