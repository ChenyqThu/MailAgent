// 页面里的控件采集器，经 addInitScript 注入，挂在 window.__uib 上。
;(() => {
  const CONTROLS = [
    'button',
    'a[href]',
    'input:not([type=hidden])',
    'textarea',
    'select',
    'summary',
    '[contenteditable="true"]',
    ...[
      'button',
      'link',
      'menuitem',
      'menuitemcheckbox',
      'menuitemradio',
      'option',
      'tab',
      'switch',
      'checkbox',
      'radio',
      'combobox',
      'textbox',
      'searchbox',
      'slider',
      'spinbutton',
      'treeitem',
      'separator'
    ].map((role) => `[role="${role}"]`)
  ].join(',')
  const REGIONS = new Set([
    'navigation',
    'main',
    'complementary',
    'region',
    'dialog',
    'alertdialog',
    'menu',
    'listbox',
    'toolbar',
    'tablist',
    'tree',
    'group',
    'banner',
    'form',
    'search'
  ])
  const TAG_REGION = { NAV: 'navigation', MAIN: 'main', ASIDE: 'complementary', HEADER: 'banner' }
  const TIME = /\d{1,2}:\d{2}|分钟前|小时前|天前|\d{4}\/\d{2}/

  const clean = (text) => (text ?? '').replace(/\s+/g, ' ').trim()

  const textOf = (node) => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent
    if (node.nodeType !== Node.ELEMENT_NODE) return ''
    if (node.getAttribute('aria-hidden') === 'true' || node.tagName === 'KBD') return ''
    if (node.tagName === 'STYLE' || node.tagName === 'SCRIPT') return ''
    if (node.tagName === 'IMG') return ` ${node.getAttribute('alt') ?? ''} `
    if (node.tagName.toLowerCase() === 'svg') return ` ${node.getAttribute('aria-label') ?? ''} `
    return ` ${Array.from(node.childNodes, textOf).join('')} `
  }

  const labelledBy = (el) =>
    clean(
      (el.getAttribute('aria-labelledby') ?? '')
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ')
    )

  const roleOf = (el) => {
    const explicit = el.getAttribute('role')
    if (explicit) return explicit
    if (el.tagName === 'A') return 'link'
    if (el.tagName === 'SELECT') return 'combobox'
    if (el.tagName === 'TEXTAREA' || el.isContentEditable) return 'textbox'
    if (el.tagName === 'INPUT') {
      if (['checkbox', 'radio'].includes(el.type)) return el.type
      if (el.type === 'range') return 'slider'
      if (el.type === 'search') return 'searchbox'
      if (el.type === 'file') return 'file'
      if (['button', 'submit'].includes(el.type)) return 'button'
      return 'textbox'
    }
    return el.tagName.toLowerCase()
  }

  const nameOf = (el) => {
    const direct = labelledBy(el) || clean(el.getAttribute('aria-label'))
    if (direct) return direct
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)) {
      return (
        clean(el.labels?.[0] ? textOf(el.labels[0]) : '') ||
        clean(el.getAttribute('placeholder')) ||
        clean(el.getAttribute('title'))
      )
    }
    if (el.isContentEditable) {
      return clean(el.getAttribute('data-placeholder') ?? el.getAttribute('aria-placeholder'))
    }
    return (
      clean(textOf(el)) ||
      clean(el.querySelector('[aria-label]')?.getAttribute('aria-label')) ||
      clean(el.labels?.[0] ? textOf(el.labels[0]) : '') ||
      clean(el.getAttribute('title'))
    )
  }

  const shortcutOf = (el) => {
    const keys = Array.from(el.querySelectorAll('kbd'), (k) => clean(k.textContent)).join(' ')
    const fromTitle = el.getAttribute('title')?.match(/[⌘⌥⌃⇧][^\s)）]*/)?.[0]
    return el.getAttribute('aria-keyshortcuts') || keys || fromTitle || ''
  }

  const shown = (el) => {
    if (el.closest('[aria-hidden="true"],[inert]')) return false
    if (!el.checkVisibility({ visibilityProperty: true })) return false
    const box = el.getBoundingClientRect()
    return box.width > 0 && box.height > 0
  }

  /** 控件所在的区域，取最近的两层。 */
  const regionOf = (el, mask) => {
    const path = []
    for (let node = el.parentElement; node && path.length < 2; node = node.parentElement) {
      const role = node.getAttribute('role') ?? TAG_REGION[node.tagName]
      if (!role || !REGIONS.has(role)) continue
      const label = labelledBy(node) || clean(node.getAttribute('aria-label'))
      const part = label ? mask(label) : role
      if (path[0] !== part) path.unshift(part)
    }
    return path.join(' / ') || '页面'
  }

  const visibleControls = (root) => Array.from(root.querySelectorAll(CONTROLS)).filter(shown)

  window.__uib = {
    /** 给当前看得见的控件做记号；之后 collect({ onlyNew: true }) 只收新出现的。 */
    mark() {
      for (const el of visibleControls(document)) el.dataset.uibSeen = '1'
    },

    collect({ tokens, onlyNew, skip }) {
      /** 名称里最先出现的造数内容决定这一行算哪类。 */
      const kindOf = (text) => {
        let best = null
        for (const [token, kind] of tokens) {
          const at = text.indexOf(token)
          if (at >= 0 && (!best || at < best.at)) best = { at, kind }
        }
        return best?.kind
      }
      /** 短名称里的造数内容换成类别名。 */
      const mask = (text) =>
        tokens
          .reduce((out, [token, kind]) => out.split(token).join(`〈${kind}〉`), text)
          .replace(/\d{4}年\d{1,2}月\d{1,2}日/g, '〈日期〉')
      const rowKind = (el, name) => {
        const kind = kindOf(name)
        if (!kind) return null
        return name.length > 30 || TIME.test(name) || el.querySelector(CONTROLS) ? kind : null
      }

      const groups = new Map()
      for (const el of visibleControls(document)) {
        if (onlyNew && el.dataset.uibSeen) continue
        if (skip && el.closest(skip)) continue
        const role = roleOf(el)
        const raw = nameOf(el)
        // 不带名称的分隔线只是装饰。
        if (role === 'separator' && !raw) continue
        let row = null
        for (
          let node = el.parentElement?.closest(CONTROLS);
          node && !row;
          node = node.parentElement?.closest(CONTROLS)
        ) {
          row = rowKind(node, nameOf(node))
        }
        const own = rowKind(el, raw)
        const name = own ? `〈${own}行〉` : mask(raw)
        let line = `${role}「${name || '（无名称）'}」`
        if (el.disabled || el.getAttribute('aria-disabled') === 'true') line += ' [不可用]'
        if (['switch', 'checkbox', 'radio', 'menuitemcheckbox', 'menuitemradio'].includes(role)) {
          if ((el.getAttribute('aria-checked') ?? String(el.checked)) === 'true') line += ' [已选]'
        }
        const shortcut = shortcutOf(el)
        if (shortcut) line += ` 快捷键 ${shortcut}`
        if (el.tagName === 'SELECT') {
          line += ` 选项 ${Array.from(el.options, (o) => mask(clean(o.textContent))).join(' | ')}`
        }
        const region = (row ? `〈${row}行〉内` : '') || regionOf(el, mask)
        if (!groups.has(region)) groups.set(region, new Set())
        groups.get(region).add(line)
      }
      return Object.fromEntries(
        Array.from(groups.entries())
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([region, lines]) => [region, Array.from(lines)])
      )
    },

    /** 页面里最宽的那个滚动区（正文区，不是侧边列表）还有多少像素没露出来。 */
    overflow() {
      const widest = (list) =>
        list.reduce((best, el) => (!best || el.clientWidth > best.clientWidth ? el : best), null)
      const areas = [...document.querySelectorAll('*')].filter(
        (el) => el.clientHeight > 300 && /auto|scroll/.test(getComputedStyle(el).overflowY)
      )
      // 正文区不用滚动时，不能退而去撑开旁边的列表。
      const main = widest(areas)
      const best = widest(
        areas.filter(
          (el) => el.scrollHeight > el.clientHeight && (main.contains(el) || el.contains(main))
        )
      )
      return best ? best.scrollHeight - best.clientHeight : 0
    },

    /** 连续 quiet 毫秒没有 DOM 变化后返回。 */
    settle(quiet, limit) {
      return new Promise((resolve) => {
        let timer = null
        const done = () => {
          observer.disconnect()
          clearTimeout(timer)
          clearTimeout(cap)
          document.fonts.ready.then(() => requestAnimationFrame(() => resolve()))
        }
        const observer = new MutationObserver(() => {
          clearTimeout(timer)
          timer = setTimeout(done, quiet)
        })
        observer.observe(document.documentElement, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true
        })
        timer = setTimeout(done, quiet)
        const cap = setTimeout(done, limit)
      })
    }
  }
})()
