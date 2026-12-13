// @vitest-environment happy-dom
//
// Sprint 7 D2 — SHORTCUTS SSoT shape contract. Locks the keys the help
// modal renders so a rename / removal of any binding doesn't break the
// modal silently.

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, describe, expect, test, vi } from 'vitest'

import { BROWSER_RESERVED_COMBOS } from '../../src/shared/lib/caps'
import { scanKeymapSites } from '../helpers/keymapSites'

import {
  SCOPE_ORDER,
  SHORTCUTS,
  getShortcutById,
  groupByScope,
  shortcutsFor,
  type ShortcutScope
} from '../../src/shared/keymap'
import i18n from '../../src/shared/i18n'
import {
  ariaKeyShortcuts,
  formatShortcut,
  shortcutDisplay,
  shortcutHint
} from '../../src/shared/lib/formatShortcut'

describe('SHORTCUTS catalog', () => {
  test('every binding has a unique id', () => {
    const ids = SHORTCUTS.map((s) => s.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  test('every binding has the required fields', () => {
    for (const def of SHORTCUTS) {
      expect(def.id).toBeTruthy()
      expect(def.spec).toBeTruthy()
      expect(def.display).toBeTruthy()
      expect(SCOPE_ORDER).toContain(def.scope)
      expect(def.labelKey).toBe(`shortcutHelp.binding.${def.id}`)
      expect(typeof def.wired).toBe('boolean')
      expect(def.surface.palette, def.id).toBeTruthy()
    }
  })

  test('contains the DESIGN §9.5 headliners', () => {
    const ids = SHORTCUTS.map((s) => s.id)
    expect(ids).toContain('commandPalette')
    expect(ids).toContain('shortcutHelp')
    expect(ids).toContain('settings')
    expect(ids).toContain('nextEmail')
    expect(ids).toContain('prevEmail')
    expect(ids).toContain('translate')
    expect(ids).toContain('sendChat')
  })

  test('getShortcutById returns a typed match', () => {
    const cmdK = getShortcutById('commandPalette')
    expect(cmdK?.spec).toBe('cmd+k')
    expect(cmdK?.display).toBe('⌘K')
    expect(getShortcutById('missing-id')).toBeUndefined()
  })

  test('groupByScope splits by ShortcutScope without losing entries', () => {
    const grouped = groupByScope()
    const total = SCOPE_ORDER.reduce((sum, scope: ShortcutScope) => sum + grouped[scope].length, 0)
    expect(total).toBe(SHORTCUTS.length)
  })

  test('SCOPE_ORDER is exhaustive', () => {
    expect([...SCOPE_ORDER].sort()).toEqual(Object.keys(groupByScope()).sort())
  })
})

/** 把 spec 拆成可比较的键位：同一组合不论修饰键写在前后都相等。 */
function combos(spec: string): string[] {
  return spec.split(' ').map((part) => part.split('+').sort().join('+'))
}

describe('key conflicts', () => {
  test('no two bindings of one scope claim the same key', () => {
    for (const [scope, defs] of Object.entries(groupByScope())) {
      const owner = new Map<string, string>()
      for (const def of defs) {
        for (const combo of combos(def.spec)) {
          expect(owner.get(combo), `${scope}: ${def.id} 与它抢 ${combo}`).toBeUndefined()
          owner.set(combo, def.id)
        }
      }
    }
  })

  test('page scopes never shadow a global key', () => {
    const global = new Set(groupByScope().global.flatMap((def) => combos(def.spec)))
    const shadowing = SHORTCUTS.filter(
      (def) => def.scope !== 'global' && combos(def.spec).some((combo) => global.has(combo))
    ).map((def) => def.id)
    expect(shadowing).toEqual([])
  })

  test('对话窗浮在邮件列表上：对话里的组合键不和收件箱的重叠', () => {
    for (const defs of [SHORTCUTS, shortcutsFor(true)]) {
      const chord = (combo: string): boolean => /(^|\+)(cmd|alt)(\+|$)/.test(combo)
      const inbox = new Set(
        defs.filter((d) => d.scope === 'inbox').flatMap((d) => combos(d.spec).filter(chord))
      )
      expect(
        defs
          .filter((d) => d.scope === 'chat' && combos(d.spec).some((c) => inbox.has(c)))
          .map((d) => d.id)
      ).toEqual([])
    }
  })
})

describe('删除动作表', () => {
  const hasCombo = (spec: string, combo: string): boolean => combos(spec).includes(combo)
  const CMD_BACKSPACE = combos('cmd+backspace')[0]!

  test('事项、资料库、对话列表、群聊列表的删除 / 移入废纸篓都认 ⌘⌫', () => {
    const scopes = new Set(['matters', 'library', 'sessions', 'groups'])
    const deletes = SHORTCUTS.filter(
      (def) => scopes.has(def.scope) && /(Delete|Trash)$/.test(def.id)
    )
    expect(deletes.map((def) => def.id).sort()).toEqual([
      'groupsDelete',
      'libraryTrash',
      'mattersTrash',
      'sessionsDelete'
    ])
    for (const def of deletes) {
      expect(hasCombo(def.spec, CMD_BACKSPACE), def.id).toBe(true)
      expect(def.display, def.id).toBe('⌘⌫')
    }
    // 列表里原有的单键 ⌫ 保留为同义键。
    for (const id of ['sessionsDelete', 'groupsDelete']) {
      expect(hasCombo(getShortcutById(id)!.spec, 'backspace'), id).toBe(true)
    }
  })

  test('⌘⌫ 只在有这个动作的对象上接线；邮件没有删除，不接线', () => {
    const wiredOwners = SHORTCUTS.filter(
      (def) => def.wired && hasCombo(def.spec, CMD_BACKSPACE)
    ).map((def) => def.id)
    expect(wiredOwners.sort()).toEqual([
      // 审批卡的「拒绝」和 ⌘K 的「移除最近搜索」是各自面板里的同一个手势，不是删除对象。
      'approvalReject',
      'groupsDelete',
      'libraryTrash',
      'mattersTrash',
      'paletteRemoveRecent',
      'sessionsDelete'
    ])
    expect(
      SHORTCUTS.filter(
        (def) =>
          (def.scope === 'inbox' || def.scope === 'row') &&
          def.wired &&
          combos(def.spec).some((combo) => /backspace|delete/.test(combo))
      ).map((def) => def.id)
    ).toEqual([])
  })
})

describe('第三轮新增的键位', () => {
  test.each([
    ['threadToggle', 'inbox', 'right left'],
    ['togglePin', 'inbox', 'p'],
    ['batchTogglePin', 'row', 'p'],
    ['tabMove', 'tabs', 'shift+left shift+right'],
    ['tabCloseFocused', 'tabs', 'backspace delete'],
    ['viewerZoomIn', 'viewer', '+ ='],
    ['viewerZoomOut', 'viewer', '- _'],
    ['viewerReset', 'viewer', '0'],
    ['viewerRotate', 'viewer', 'r'],
    ['paletteRemoveRecent', 'palette', 'cmd+backspace']
  ])('%s 在 %s 作用域，键是 %s', (id, scope, spec) => {
    // 同作用域不重复、不遮全局键、桌面和 web 两张表都查：由上面「key conflicts」和「远程 web 版」覆盖。
    expect(getShortcutById(id)).toMatchObject({ scope, spec })
  })

  test('资料库文件行的裸 Delete 并进 libraryTrash', () => {
    expect(combos(getShortcutById('libraryTrash')!.spec)).toContain('delete')
  })
})

describe('ariaKeyShortcuts', () => {
  test('显示文字换成 ARIA 的键名；连按两键和范围不写', () => {
    expect(ariaKeyShortcuts('⌘⌫')).toBe('Meta+Backspace')
    expect(ariaKeyShortcuts('⇧⌥T')).toBe('Shift+Alt+T')
    expect(ariaKeyShortcuts('Ctrl+Shift+W')).toBe('Control+Shift+W')
    expect(ariaKeyShortcuts('⇧←')).toBe('Shift+ArrowLeft')
    expect(ariaKeyShortcuts('Esc')).toBe('Escape')
    expect(ariaKeyShortcuts('⌘↩')).toBe('Meta+Enter')
    expect(ariaKeyShortcuts('G I')).toBeUndefined()
    expect(ariaKeyShortcuts('⌘1–9')).toBeUndefined()
  })
})

describe('远程 web 版', () => {
  // 浏览器先拦 ⌘W / ⌘T / ⌘N（关网页、开浏览器的新标签和新窗口），网页收不到。
  const web = shortcutsFor(true)
  const pick = (id: string) => web.find((def) => def.id === id)

  test('新标签、关闭标签、写邮件换成浏览器不占用的 ⌥T / ⌥W / ⌥N', () => {
    expect([pick('tabNew'), pick('tabClose'), pick('composeNew')].map((d) => d?.display)).toEqual([
      '⌥T',
      '⌥W',
      '⌥N'
    ])
    expect(pick('tabNew')?.spec).toBe('alt+t')
    expect(web.some((def) => /^cmd\+[wtn]$/.test(def.spec))).toBe(false)
    // 桌面端不变。
    expect(getShortcutById('tabClose')?.display).toBe('⌘W')
  })

  test('web 构建里的提示和帮助面板读到的就是换过的键', async () => {
    vi.stubEnv('VITE_BUILD_TARGET', 'web')
    vi.resetModules()
    try {
      const fmt = await import('../../src/shared/lib/formatShortcut')
      const keymap = await import('../../src/shared/keymap')
      expect(fmt.shortcutHint('关闭标签', 'tabClose')).toBe('关闭标签 · ⌥W')
      expect(keymap.getShortcutById('composeNew')?.spec).toBe('alt+n')
    } finally {
      vi.unstubAllEnvs()
      vi.resetModules()
    }
  })

  test('web 版不宣传浏览器占用的键', () => {
    const reserved = new Set(BROWSER_RESERVED_COMBOS.flatMap(combos))
    const advertised = web
      .filter((def) => def.wired && combos(def.spec).some((combo) => reserved.has(combo)))
      .map((def) => def.id)
    expect(advertised).toEqual([])
    // 桌面端这些键照常。
    for (const id of ['tabReopen', 'tabCycle', 'tabJump', 'notifications']) {
      expect(pick(id)?.wired, id).toBe(false)
      expect(getShortcutById(id)?.wired, id).toBe(true)
    }
  })

  test('web 构建里这些键不出现在提示里', async () => {
    vi.stubEnv('VITE_BUILD_TARGET', 'web')
    vi.resetModules()
    try {
      const fmt = await import('../../src/shared/lib/formatShortcut')
      for (const id of ['tabReopen', 'tabCycle', 'tabJump', 'notifications'] as const) {
        expect(fmt.shortcutDisplay(id), id).toBeUndefined()
      }
      // 缺平台能力的键同样不出现：web 版没有独立窗口，也没有 ⌘K 的 AI 搜索。
      expect(fmt.shortcutDisplay('chatPopout')).toBeUndefined()
      expect(fmt.shortcutDisplay('paletteAiSearch')).toBeUndefined()
    } finally {
      vi.unstubAllEnvs()
      vi.resetModules()
    }
  })

  test('缺平台能力（requires）的条目不接线', () => {
    const without = shortcutsFor(false, (cap) => cap !== 'secondWindow')
    expect(without.find((def) => def.id === 'chatPopout')?.wired).toBe(false)
    expect(shortcutsFor(false, () => true).find((def) => def.id === 'chatPopout')?.wired).toBe(true)
  })

  test('换键之后同样没有冲突，页面键不遮全局键', () => {
    const byScope = new Map<string, Map<string, string>>()
    for (const def of web) {
      const owner = byScope.get(def.scope) ?? new Map<string, string>()
      byScope.set(def.scope, owner)
      for (const combo of combos(def.spec)) {
        expect(owner.get(combo), `${def.scope}: ${def.id} 与它抢 ${combo}`).toBeUndefined()
        owner.set(combo, def.id)
      }
    }
    const global = new Set(web.filter((d) => d.scope === 'global').flatMap((d) => combos(d.spec)))
    expect(
      web
        .filter((d) => d.scope !== 'global' && combos(d.spec).some((c) => global.has(c)))
        .map((d) => d.id)
    ).toEqual([])
  })
})

describe('copy', () => {
  test.each(['zh-CN', 'en-US'])('%s has a label for every binding and scope', (locale) => {
    const t = i18n.getFixedT(locale)
    for (const key of [
      ...SHORTCUTS.map((def) => def.labelKey),
      ...SCOPE_ORDER.map((scope) => `shortcutHelp.scope.${scope}`)
    ]) {
      expect(i18n.exists(key, { lng: locale, fallbackLng: false }), `${locale} ${key}`).toBe(true)
      // 键位由 formatShortcut 按平台给出，文案里不许写死。
      expect(t(key)).not.toMatch(/[⌘⌥⇧⌃]/)
    }
  })
})

describe('显示出来的键位文字取自 keymap', () => {
  /** 文案里写死键位的写法：修饰键符号，或句末「(Esc)」「· Esc」这样的键位后缀。句中提到
   *  「按 Esc 恢复原值」不算。 */
  const HARDCODED = [
    /[⌘⌥⇧⌃]/,
    /\(\s*(Esc|Enter|Tab|⌫|↩|⇥)\s*\)/,
    /·\s*(Esc|Enter|⌫|↩|F2|[A-Z])\s*$/
  ]

  /** 还写着键位的文案（`语言/文件:键`）。只许删不许加：改成 HoverTip shortcut / Kbd 后从这里删掉。 */
  const KNOWN_HARDCODED_COPY: readonly string[] = [
    'en-US/chat.json:chat.composer.mention',
    'en-US/chat.json:chat.draftReply.exitEdit',
    'en-US/email.json:batchbar.exit',
    'en-US/email.json:batchbar.exitTooltip',
    'zh-CN/chat.json:chat.composer.mention',
    'zh-CN/chat.json:chat.draftReply.exitEdit',
    'zh-CN/email.json:batchbar.exit',
    'zh-CN/email.json:batchbar.exitTooltip'
  ]

  test('locale 文案里不写死键位（存量只许减少）', () => {
    const root = join(__dirname, '../../src/shared/i18n/locales')
    const hits: string[] = []
    const visit = (value: unknown, path: string, file: string): void => {
      if (typeof value === 'string') {
        if (HARDCODED.some((pattern) => pattern.test(value))) hits.push(`${file}:${path}`)
      } else if (value !== null && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) {
          visit(child, path === '' ? key : `${path}.${key}`, file)
        }
      }
    }
    for (const locale of readdirSync(root)) {
      for (const name of readdirSync(join(root, locale))) {
        if (!name.endsWith('.json')) continue
        visit(JSON.parse(readFileSync(join(root, locale, name), 'utf8')), '', `${locale}/${name}`)
      }
    }
    expect(hits.sort()).toEqual([...KNOWN_HARDCODED_COPY].sort())
  })
})

const sites = scanKeymapSites(new Set(SHORTCUTS.map((def) => def.id)))

describe('wired matches the registration sites', () => {
  test('every wired binding has a handler, and every handler is marked wired', () => {
    const wired = SHORTCUTS.filter((def) => def.wired).map((def) => def.id)
    expect([...sites.registered.keys()].sort()).toEqual([...wired].sort())
  })
})

describe('每个接线的键位在界面上看得见', () => {
  /**
   * 接了线、不是纯键盘键（surface.visible !== 'keyboardOnly'）、但界面上还没有任何一处按规定的
   * 写法显示它的键位。规定的写法只有：HoverTip / Kbd / KbdHint / RowHint / MenuKbd / GhostBtn 的
   * `shortcut` 属性、菜单项的 `shortcutId`、`shortcutDisplay(...)`。只出现在 shortcutHint、
   * useKeymapAction、useKeymapPresence、matchesKeymap 或 ⌘K 命令里的不算。
   * 只许删不许加：给它挂上提示后从这里删掉；确实没有按钮可挂的，在 keymap 里标 keyboardOnly。
   */
  const KNOWN_INVISIBLE: readonly string[] = [
    'shortcutHelp',
    'composeNew',
    'tabNew',
    'notifications',
    'reply',
    'replyAll',
    'forward',
    'batchExit',
    'batchToggleRead',
    'batchToggleFlag',
    'batchMarkDone',
    'batchArchive',
    'composeClose',
    'composeShowCc',
    'composeShowBcc',
    'composeBold',
    'composeItalic',
    'composeUnderline',
    'composeStrike',
    'composeBulletList',
    'composeOrderedList',
    'composeBlockquote',
    'composeCodeBlock',
    'composeInlineCode',
    'chatNewline',
    'sessionsSearch',
    'groupsSearch',
    'navToggle',
    'calViewDay',
    'calViewWeek',
    'calViewMonth',
    'calViewAgenda',
    'calPrevNext',
    'calToday',
    'calSync',
    'calNewEvent',
    'calClose',
    'calEditEvent',
    'calDeleteEvent',
    'calSubmitEvent',
    'calNudgeTime',
    'calNudgeDay',
    'calAccept',
    'calTentative',
    'calDecline',
    'contactsSearch',
    'todayOpen',
    'todaySubmit',
    'mattersNew',
    'mattersSearch',
    'mattersStatus',
    'mattersProgress',
    'mattersAddItem',
    'mattersSignalResolve',
    'mattersSignalSnooze',
    'mattersSignalDismiss',
    'librarySearch',
    'libraryEdit',
    'librarySave',
    'libraryBack',
    'libraryNew',
    'libraryHistory',
    'reportsRegenerate',
    'agentsSave',
    'settingsSave'
  ]

  test('缺口只许减少', () => {
    const invisible = SHORTCUTS.filter(
      (def) => def.wired && def.surface.visible !== 'keyboardOnly' && !sites.visible.has(def.id)
    ).map((def) => def.id)
    expect(invisible.sort()).toEqual([...KNOWN_INVISIBLE].sort())
  })
})

describe('formatShortcut', () => {
  const global = window as unknown as { electron?: { process: { platform: string } } }
  afterEach(() => {
    delete global.electron
  })

  test('macOS keeps the glyphs', () => {
    global.electron = { process: { platform: 'darwin' } }
    expect(formatShortcut('⇧⌘T')).toBe('⇧⌘T')
    expect(shortcutHint('关闭标签', 'tabClose')).toBe('关闭标签 · ⌘W')
  })

  test.each([
    ['⌘K', 'Ctrl+K'],
    ['⇧⌘T', 'Ctrl+Shift+T'],
    ['⌥⌘O', 'Ctrl+Alt+O'],
    ['⌃⇥ / ⌃⇧⇥', 'Ctrl+Tab / Ctrl+Shift+Tab'],
    ['⌘1-9', 'Ctrl+1-9'],
    ['⌘↩', 'Ctrl+Enter'],
    ['⌘⌫', 'Ctrl+Backspace'],
    ['J / ↓', 'J / ↓'],
    ['?', '?']
  ])('Windows shows %s as %s', (display, expected) => {
    global.electron = { process: { platform: 'win32' } }
    expect(formatShortcut(display)).toBe(expected)
  })

  test('bindings without a handler are never advertised', () => {
    expect(shortcutDisplay('delete')).toBeUndefined()
    expect(shortcutHint('删除', 'delete')).toBe('删除')
  })
})
