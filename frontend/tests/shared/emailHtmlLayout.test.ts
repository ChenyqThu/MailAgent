// @vitest-environment happy-dom

import { describe, expect, test } from 'vitest'

import {
  normalizeEmailLeftOverflow,
  parseCssLengthPx
} from '../../src/shared/lib/emailHtmlLayout'

describe('parseCssLengthPx', () => {
  test('parses standard CSS units and rejects relative/auto values', () => {
    expect(parseCssLengthPx('0')).toBe(0)
    expect(parseCssLengthPx('24px')).toBe(24)
    expect(parseCssLengthPx('-36.0pt')).toBeCloseTo(-48, 5)
    expect(parseCssLengthPx('1in')).toBe(96)
    expect(parseCssLengthPx('2.54cm')).toBeCloseTo(96, 5)
    expect(parseCssLengthPx('25.4mm')).toBeCloseTo(96, 5)
    expect(parseCssLengthPx('1.5em')).toBe(24)
    expect(parseCssLengthPx('10%')).toBeNull()
    expect(parseCssLengthPx('auto')).toBeNull()
    expect(parseCssLengthPx('calc(10px)')).toBeNull()
  })
})

describe('normalizeEmailLeftOverflow', () => {
  test('restores margin-left for email 1000030525 MsoListParagraph hanging indent', () => {
    const html =
      '<div class="WordSection1">' +
      '<p class="MsoNormal">大家好</p>' +
      '<p class="MsoListParagraph" style="text-indent:-36.0pt;mso-list:l1 level1 lfo7">' +
      '<span>1．&nbsp;&nbsp;</span>收集到的Controller Release Note发布流程和各阶段负责人见附件。</p>' +
      '</div>'

    const output = normalizeEmailLeftOverflow(html)
    const doc = new DOMParser().parseFromString(output, 'text/html')
    const listPara = doc.querySelector('p.MsoListParagraph') as HTMLElement

    expect(listPara.style.marginLeft).toBe('36pt')
    expect(listPara.style.textIndent).toBe('-36pt')
  })

  test('leaves MsoListParagraph untouched when margin-left already covers text-indent', () => {
    const html =
      '<p class="MsoListParagraph" style="margin-left:72.0pt;text-indent:-36.0pt">nested item</p>'
    const output = normalizeEmailLeftOverflow(html)
    const doc = new DOMParser().parseFromString(output, 'text/html')
    const p = doc.querySelector('p') as HTMLElement

    expect(p.style.marginLeft).toBe('72pt')
    expect(p.style.textIndent).toBe('-36pt')
  })

  test('bumps partial margin-left (1000030398 pattern: margin-left:21pt, text-indent:-22pt)', () => {
    const html =
      '<p class="xmsolistparagraph" style="margin-left:21.0pt;text-indent:-22.0pt">1. 优化</p>'
    const output = normalizeEmailLeftOverflow(html)
    const doc = new DOMParser().parseFromString(output, 'text/html')
    const p = doc.querySelector('p') as HTMLElement

    expect(parseCssLengthPx(p.style.marginLeft)!).toBeCloseTo((22 * 96) / 72, 2)
    expect(p.style.textIndent).toBe('-22pt')
  })

  test('restores margin-left when margin shorthand resets left margin to 0cm (1000030527 pattern)', () => {
    const html =
      '<p style="margin:0cm;margin-bottom:.0001pt;text-indent:-18.0pt">1. 问题一</p>'
    const output = normalizeEmailLeftOverflow(html)
    const doc = new DOMParser().parseFromString(output, 'text/html')
    const p = doc.querySelector('p') as HTMLElement

    expect(p.style.marginLeft).toBe('18pt')
    expect(p.style.textIndent).toBe('-18pt')
  })

  test('clamps negative margin-left on li inside ol/ul to 0px (1000030556/1000030551 pattern)', () => {
    const html =
      '<ol start="1" type="1"><li class="MsoListParagraph" style="margin-left:-18.0pt">CRM侧方案</li></ol>'
    const output = normalizeEmailLeftOverflow(html)
    const doc = new DOMParser().parseFromString(output, 'text/html')
    const li = doc.querySelector('li') as HTMLElement

    expect(li.style.marginLeft).toBe('0px')
  })

  test('clamps negative margin-left on root block to 0px while preserving pull within padded parent', () => {
    const html =
      '<p id="root-neg" style="margin-left:-20px">root</p>' +
      '<div style="padding-left:30px"><p id="child-ok" style="margin-left:-12px">ok</p>' +
      '<p id="child-too-far" style="margin-left:-50px">clamped</p></div>'
    const output = normalizeEmailLeftOverflow(html)
    const doc = new DOMParser().parseFromString(output, 'text/html')

    expect((doc.getElementById('root-neg') as HTMLElement).style.marginLeft).toBe('0px')
    expect((doc.getElementById('child-ok') as HTMLElement).style.marginLeft).toBe('-12px')
    expect((doc.getElementById('child-too-far') as HTMLElement).style.marginLeft).toBe('-30px')
  })

  test('restores self-contained margin-left for hanging indent inside table cell', () => {
    const html =
      '<div style="padding-left:60px"><table><tbody><tr><td>' +
      '<p style="text-indent:-24pt">1. cell item</p>' +
      '</td></tr></tbody></table></div>'
    const output = normalizeEmailLeftOverflow(html)
    const doc = new DOMParser().parseFromString(output, 'text/html')
    const p = doc.querySelector('p') as HTMLElement

    expect(p.style.marginLeft).toBe('24pt')
  })

  test('ignores large off-screen screen-reader text-indent hacks like -9999px', () => {
    const html = '<span style="text-indent:-9999px">hidden label</span>'
    const output = normalizeEmailLeftOverflow(html)
    const doc = new DOMParser().parseFromString(output, 'text/html')
    const span = doc.querySelector('span') as HTMLElement

    expect(span.style.marginLeft).toBe('')
    expect(span.style.textIndent).toBe('-9999px')
  })

  test('returns normal HTML without negative offsets unchanged', () => {
    const html = '<p style="margin-left:16px">normal paragraph</p>'
    expect(normalizeEmailLeftOverflow(html)).toBe(html)
  })
})
