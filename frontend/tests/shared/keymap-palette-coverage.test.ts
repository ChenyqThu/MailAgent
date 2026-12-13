// @vitest-environment happy-dom
//
// ⌘K 覆盖契约：能用快捷键做的动作在 ⌘K 里搜得到；每个工作区的页面层、选择层、对象层命令齐全。
//
// 两张「已知缺口」表只许删不许加：补上一条就把它从表里删掉（测试要求表与实际缺口完全相等，
// 留着已经补上的条目也会失败）。新键位、新工作区不许带着缺口进来。

import { describe, expect, test } from 'vitest'

import { SHORTCUTS, type ShortcutDef } from '../../src/shared/keymap'
import i18n from '../../src/shared/i18n'
import {
  emptyKeymapSites,
  readSource,
  scanCommandIds,
  scanKeymapSource,
  scanKeymapSites,
  scanPaletteSurfaces
} from '../helpers/keymapSites'

const wired = SHORTCUTS.filter((def) => def.wired)
const byId = new Map(SHORTCUTS.map((def) => [def.id, def]))
const sites = scanKeymapSites(new Set(SHORTCUTS.map((def) => def.id)))

/** 这一条在 ⌘K 里有没有命令（twin 看它指向的那一条）。 */
function covered(def: ShortcutDef, hops = 0): boolean {
  const { palette } = def.surface
  if (palette === 'auto') return sites.actions.has(def.id)
  if (palette === 'manual') return sites.paletteCommands.has(def.id)
  if ('twin' in palette) {
    const target = byId.get(palette.twin)
    return target !== undefined && hops < 3 && covered(target, hops + 1)
  }
  return true
}

/**
 * 接了线、声明要进 ⌘K、但 ⌘K 里还没有对应命令的键位。
 * - auto：注册点从 useKeymapShortcut 换成 useKeymapAction；
 * - manual：在页面的 useRegisterPaletteCommands 里登记一条带 `shortcut: '<id>'` 的命令。
 */
const KNOWN_PALETTE_GAPS: readonly string[] = [
  // auto
  'tabClose',
  'filterUnread',
  'filterFlagged',
  'filterHasAttach',
  'toggleBatchSelect',
  'openAiPanel',
  'chatNew',
  'calViewRecurring',
  'contactsBack',
  // manual
  'batchExit',
  'batchToggleRead',
  'batchToggleFlag',
  'batchMarkDone',
  'batchArchive',
  'approvalReject',
  'calPrevNext',
  'calNudgeTime',
  'calNudgeDay',
  'contactsCompose',
  'contactsHide',
  'contactsMerge',
  'todayResolve',
  'todaySnooze',
  'todayDismiss',
  'mattersSignalResolve',
  'mattersSignalSnooze',
  'mattersSignalDismiss'
]

describe('键位进 ⌘K', () => {
  test('twin 指向存在的、自己要进 ⌘K 的条目', () => {
    for (const def of SHORTCUTS) {
      const { palette } = def.surface
      if (typeof palette !== 'object' || !('twin' in palette)) continue
      const target = byId.get(palette.twin)
      expect(target, `${def.id} → ${palette.twin}`).toBeDefined()
      expect(['auto', 'manual'], `${def.id} → ${palette.twin}`).toContain(target!.surface.palette)
    }
  })

  test('接线的 auto / manual / twin 键位在 ⌘K 里有命令（缺口只许减少）', () => {
    const gaps = wired.filter((def) => !covered(def)).map((def) => def.id)
    // twin 的缺口跟着它指向的条目，不单列。
    const own = gaps.filter((id) => typeof byId.get(id)!.surface.palette === 'string')
    expect(own.sort()).toEqual([...KNOWN_PALETTE_GAPS].sort())
  })

  test.each(['zh-CN', 'en-US'])('%s：每条 auto 键位有 ⌘K 里的命令名', (locale) => {
    for (const def of SHORTCUTS) {
      if (def.surface.palette !== 'auto') continue
      const key = `palette.keymap.${def.id}`
      expect(i18n.exists(key, { lng: locale, fallbackLng: false }), `${locale} ${key}`).toBe(true)
    }
  })

  test('只有登记 ⌘K 命令的文件里的 `shortcut: <id>` 才算 ⌘K 命令', () => {
    const ids = new Set(['reply', 'forward'])
    const into = emptyKeymapSites()
    // 工具栏的菜单项也写 shortcut，但这个文件不往 ⌘K 登记命令。
    scanKeymapSource(
      'shared/components/email/Toolbar.tsx',
      `const items = [{ mode: 'reply', shortcut: 'reply' }]`,
      ids,
      into
    )
    scanKeymapSource(
      'shared/components/email/Detail.tsx',
      `useRegisterPaletteCommands('email', [{ id: 'fwd', shortcut: 'forward', run }], { title })`,
      ids,
      into
    )
    expect([...into.paletteCommands.keys()]).toEqual(['forward'])
  })

  test('useKeymapAction 只用在 auto 条目上', () => {
    const misuse = [...sites.actions.keys()].filter(
      (id) => byId.get(id)?.surface.palette !== 'auto'
    )
    expect(misuse).toEqual([])
  })
})

// ── 工作区三层登记 ──────────────────────────────────────────────────────────

type Level = 'page' | 'selection' | 'object'

interface PaletteSurface {
  workspace: string
  /** page = 这一页；selection = 勾选的或聚焦的那几项；object = 打开的那一个。 */
  level: Level
  /** 登记点所在文件（相对 src）。 */
  file: string
  /** useRegisterPaletteCommands 的第一个参数；'global' = paletteCommands.ts 的全局命令表。 */
  scope: string
  /** 没有键位的主动作的命令 id（有键位的归上面那组测试）。`x:*` 按前缀比。 */
  mustInclude: readonly string[]
  /** 命令数组由别的文件构造时，写构造它的文件。 */
  via?: string
}

const C = 'shared/components'

const PALETTE_SURFACES: readonly PaletteSurface[] = [
  {
    workspace: 'shell',
    level: 'page',
    file: `${C}/command/paletteCommands.ts`,
    scope: 'global',
    mustInclude: [
      'compose',
      'newTab',
      'toggleTheme',
      'openNotifications',
      'markAllNotificationsRead',
      'shortcutHelp'
    ]
  },
  // ── 邮件 ──
  {
    workspace: 'mail',
    level: 'page',
    file: `${C}/email/EmailListHeader.tsx`,
    scope: 'mail-list',
    mustInclude: ['toggleSort', 'enterBatch', 'backToInbox']
  },
  {
    workspace: 'mail',
    level: 'selection',
    file: `${C}/email/BatchActionBar.tsx`,
    scope: 'mail-batch',
    mustInclude: ['moveTo']
  },
  {
    workspace: 'mail',
    level: 'object',
    file: `${C}/email/EmailDetail.tsx`,
    scope: 'email',
    mustInclude: ['aiDraftReply', 'linkMatter', 'askAi', 'newEvent', 'moveTo']
  },
  // ── 今日 ──
  {
    workspace: 'today',
    level: 'page',
    file: `${C}/today/TodaySurface.tsx`,
    scope: 'today',
    mustInclude: ['nextSection', 'retrySources']
  },
  // ── 通讯录 ──
  {
    workspace: 'contacts',
    level: 'page',
    file: `${C}/contacts/ContactsWorkspace.tsx`,
    scope: 'contacts',
    mustInclude: ['openAgentDrawer', 'switchView']
  },
  {
    workspace: 'contacts',
    level: 'object',
    file: `${C}/contacts/ContactDetail.tsx`,
    scope: 'contact',
    mustInclude: ['toggleLock']
  },
  // ── 事项 ──
  {
    workspace: 'matters',
    level: 'page',
    file: `${C}/matters/MattersWorkspace.tsx`,
    scope: 'matters',
    mustInclude: [
      'showBoard',
      'showList',
      'viewArchived',
      'viewTrash',
      'manageTags',
      'quick-*',
      'clearFilters',
      'scope-*',
      'openFilterMenu'
    ]
  },
  {
    workspace: 'matters',
    level: 'object',
    file: `${C}/matters/MatterDetail.tsx`,
    scope: 'matter',
    mustInclude: ['noteWaiting', 'runFollowUp', 'followUpRules', 'askAi']
  },
  // ── 资料库 ──
  {
    workspace: 'library',
    level: 'page',
    file: `${C}/library/LibraryWorkspace.tsx`,
    scope: 'library',
    mustInclude: ['addFolder']
  },
  {
    workspace: 'library',
    level: 'page',
    file: `${C}/library/LibraryWorkspace.tsx`,
    scope: 'library-folder',
    mustInclude: [
      'new-markdown',
      'import',
      'new-folder',
      'rename-folder',
      'trash-folder',
      'reveal-folder',
      'toggle-view'
    ]
  },
  {
    workspace: 'library',
    level: 'selection',
    file: `${C}/library/FolderView.tsx`,
    scope: 'library-row',
    via: `${C}/library/FilePreview.tsx`,
    mustInclude: ['open', 'reveal', 'move']
  },
  {
    workspace: 'library',
    level: 'object',
    file: `${C}/library/FilePreview.tsx`,
    scope: 'library-file',
    mustInclude: ['chat', 'keep', 'open', 'reveal', 'savemd', 'move']
  },
  // ── 日历 ──
  {
    workspace: 'calendar',
    level: 'page',
    file: `${C}/layout/CalendarLayout.tsx`,
    scope: 'calendar',
    mustInclude: ['join']
  },
  {
    workspace: 'calendar',
    level: 'object',
    file: `${C}/calendar/EventDetailDrawer.tsx`,
    scope: 'calendar-event',
    mustInclude: ['join', 'followUp', 'prep']
  },
  // ── 团队、群聊、报告 ──
  {
    workspace: 'team',
    level: 'object',
    file: `${C}/agents/team/TeamMemberCommands.tsx`,
    scope: 'agent',
    mustInclude: [
      'agentRun:*',
      'agentToggle:*',
      'agentTab:*',
      'agentDelete:*',
      'agentExport:*',
      'agentAddTrigger:*'
    ]
  },
  {
    workspace: 'groups',
    level: 'page',
    file: `${C}/agents/groups/GroupList.tsx`,
    scope: 'groups',
    mustInclude: ['groupNew']
  },
  {
    workspace: 'reports',
    level: 'object',
    file: `${C}/agents/ReportsPage.tsx`,
    scope: 'report',
    mustInclude: ['reportRun']
  },
  // ── AI 对话 ──
  {
    workspace: 'chat',
    level: 'object',
    file: `${C}/agents/AgentComposer.tsx`,
    scope: 'chatRun',
    mustInclude: ['switchModel', 'switchApprovalMode', 'newChat', 'regenerate']
  }
]

/** 清单里还没登记的命令，写成 `文件#scope:命令 id`。只许删不许加。 */
const KNOWN_SURFACE_GAPS: readonly string[] = [
  `${C}/command/paletteCommands.ts#global:markAllNotificationsRead`,
  `${C}/email/EmailListHeader.tsx#mail-list:toggleSort`,
  `${C}/email/EmailListHeader.tsx#mail-list:enterBatch`,
  `${C}/email/EmailListHeader.tsx#mail-list:backToInbox`,
  `${C}/email/BatchActionBar.tsx#mail-batch:moveTo`,
  `${C}/email/EmailDetail.tsx#email:moveTo`,
  `${C}/today/TodaySurface.tsx#today:nextSection`,
  `${C}/today/TodaySurface.tsx#today:retrySources`,
  `${C}/contacts/ContactsWorkspace.tsx#contacts:openAgentDrawer`,
  `${C}/contacts/ContactsWorkspace.tsx#contacts:switchView`,
  `${C}/contacts/ContactDetail.tsx#contact:toggleLock`,
  `${C}/matters/MattersWorkspace.tsx#matters:clearFilters`,
  `${C}/matters/MattersWorkspace.tsx#matters:scope-*`,
  `${C}/matters/MattersWorkspace.tsx#matters:openFilterMenu`,
  `${C}/library/LibraryWorkspace.tsx#library:addFolder`,
  `${C}/library/LibraryWorkspace.tsx#library-folder:rename-folder`,
  `${C}/library/LibraryWorkspace.tsx#library-folder:trash-folder`,
  `${C}/library/LibraryWorkspace.tsx#library-folder:reveal-folder`,
  `${C}/library/LibraryWorkspace.tsx#library-folder:toggle-view`,
  `${C}/library/FolderView.tsx#library-row:open`,
  `${C}/library/FolderView.tsx#library-row:reveal`,
  `${C}/library/FolderView.tsx#library-row:move`,
  `${C}/agents/team/TeamMemberCommands.tsx#agent:agentDelete:*`,
  `${C}/agents/team/TeamMemberCommands.tsx#agent:agentExport:*`,
  `${C}/agents/team/TeamMemberCommands.tsx#agent:agentAddTrigger:*`,
  `${C}/agents/groups/GroupList.tsx#groups:groupNew`
]

describe('工作区三层登记（PALETTE_SURFACES）', () => {
  const registered = scanPaletteSurfaces()

  const has = (ids: readonly string[], wanted: string): boolean =>
    wanted.endsWith('*')
      ? ids.some((id) => id.startsWith(wanted.slice(0, -1)))
      : ids.includes(wanted)

  function missing(surface: PaletteSurface): string[] {
    const here = registered.filter(
      (site) => site.file === surface.file && site.scope === surface.scope
    )
    const ids =
      surface.scope === 'global'
        ? scanCommandIds(surface.file, readSource(surface.file))
        : here.length === 0
          ? []
          : [
              ...here.flatMap((site) => site.ids),
              ...(surface.via === undefined
                ? []
                : scanCommandIds(surface.via, readSource(surface.via)))
            ]
    return surface.mustInclude
      .filter((id) => !has(ids, id))
      .map((id) => `${surface.file}#${surface.scope}:${id}`)
  }

  test('清单里的命令都登记了（缺口只许减少）', () => {
    expect(PALETTE_SURFACES.flatMap(missing).sort()).toEqual([...KNOWN_SURFACE_GAPS].sort())
  })

  test('清单里的文件都在', () => {
    for (const surface of PALETTE_SURFACES) {
      expect(() => readSource(surface.file), surface.file).not.toThrow()
      if (surface.via !== undefined) expect(() => readSource(surface.via!)).not.toThrow()
    }
  })
})
