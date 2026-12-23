// 会到达别人那里的动作（发信、AI 代发、会议邀请、回复邀请、组织者删除或改期）只有登记过的
// 出口，并且先进带撤销窗口的队列。这里把前端每一个外发调用点记进 EXITS：新增一个调用点、
// 或者已经排队的出口退回成立即外发，测试都会失败。后端的同一张表在
// tests/contracts/test_outbound_exits.py。
//
// 键的写法：`文件::所在函数::调用`，文件相对 frontend/src。状态：
//   queued         已进撤销窗口。发信类要求实参带 delaySeconds；日历类要求调用写在
//                  pushCalendarUndo / deferCommit / runUndoable 的 onCommit / commit 里。
//   pending_owner  现在点下去立即外发。已定要改走撤销窗口（decisions.md 第三轮），改完后把
//                  状态换成 queued。
//   not_outbound   同一个接口，但这条路径不会到达别人那里（理由写在 note）。
//   undo           撤销动作本身。
//   transport      ai-gateway 里把工具调用转成 HTTP 请求的那一层，排不排队由上层决定。

import { describe, expect, test } from 'vitest'
import ts from 'typescript'

import { lineOf, listSourceFiles, parseSourceFile } from './helpers/sourceScan'

type Status = 'queued' | 'pending_owner' | 'not_outbound' | 'undo' | 'transport'

interface Exit {
  count: number
  status: Status
  note: string
}

const EXITS: Readonly<Record<string, Exit>> = {
  'shared/components/email/compose/useComposeMutations.ts::mutationFn::email.send': {
    count: 1,
    status: 'queued',
    note: '撰写窗口发信，排队 SEND_UNDO_SECONDS 秒'
  },
  'shared/components/email/compose/pendingSends.ts::undo::email.cancelScheduledSend': {
    count: 1,
    status: 'undo',
    note: '撤回排队中的信'
  },
  'shared/assistant/tools/mail/SendApprovalCard.tsx::QueuedSendStatus::email.cancelScheduledSend': {
    count: 1,
    status: 'undo',
    note: '聊天卡撤回按规则放行的信：本窗口的待发提示里没有这封时直接向后台撤回'
  },
  'shared/components/settings/rules/HitsBlock.tsx::mutationFn::email.cancelScheduledSend': {
    count: 1,
    status: 'undo',
    note: '规则命中记录里撤回排队中的信，不是新的发送出口'
  },
  'ai-gateway/tools/send.ts::run::sendApproved': {
    count: 1,
    status: 'queued',
    note: 'AI 代发，批准后排队 SEND_UNDO_SECONDS 秒'
  },
  'shared/components/calendar/hooks/useEventRsvp.ts::onCommit::calendar.eventRsvp': {
    count: 1,
    status: 'queued',
    note: '回复邀请'
  },
  'shared/components/calendar/hooks/useEventDelete.ts::commit::calendar.eventDelete': {
    count: 1,
    status: 'queued',
    note: '删除日程（组织者删除会通知与会者）'
  },
  'shared/components/calendar/hooks/useEventReschedule.ts::onCommit::calendar.eventUpdate': {
    count: 1,
    status: 'queued',
    note: '拖拽改期'
  },
  'shared/components/calendar/EventFormModal.tsx::onCommit::calendar.eventCreate': {
    count: 1,
    status: 'queued',
    note: '新建带与会者的日程'
  },
  'shared/components/calendar/hooks/useCreateEvent.ts::mutationFn::calendar.eventCreate': {
    count: 1,
    status: 'not_outbound',
    note: '没有与会者的新建：完整表单里带与会者的走上面的 onCommit，拖动新建的小卡片填不了与会者'
  },
  'shared/components/calendar/EventFormModal.tsx::onCommit::calendar.eventUpdate': {
    count: 1,
    status: 'queued',
    note: '表单编辑有与会者（原来有或现在有）的日程'
  },
  'shared/components/calendar/EventFormModal.tsx::mutationFn::calendar.eventUpdate': {
    count: 1,
    status: 'not_outbound',
    note: '表单编辑没有与会者的日程，只写自己的日历'
  },
  'ai-gateway/python/clientEmail.ts::sendApproved::POST /email/send-approved': {
    count: 1,
    status: 'transport',
    note: 'AI 代发的 HTTP 请求，是否排队看调用方传不传 delaySeconds'
  },
  'ai-gateway/python/clientCalendarLibrary.ts::calendarEventUpdate::PATCH /calendar/events/by-uid':
    {
      count: 1,
      status: 'pending_owner',
      note: 'AI 改期，批准后立即执行；待改成 8 秒延迟提交'
    },
  'ai-gateway/python/clientCalendarLibrary.ts::calendarEventRsvp::POST /calendar/events/by-uid/rsvp':
    {
      count: 1,
      status: 'pending_owner',
      note: 'AI 回复邀请，批准后立即发出；待改成 8 秒延迟提交'
    },
  'ai-gateway/python/clientCalendarLibrary.ts::calendarEventDelete::DELETE /calendar/events/by-uid':
    {
      count: 1,
      status: 'pending_owner',
      note: 'AI 删除日程，批准后立即执行；待改成 8 秒延迟提交'
    }
}

/** API 定义层只是转发，不算调用点。 */
const EXCLUDED: readonly RegExp[] = [/^shared\/api\/(HttpApi|ElectronApi)\.ts$/]

const CALENDAR_METHODS = new Set(['eventRsvp', 'eventDelete', 'eventUpdate', 'eventCreate'])
const EMAIL_METHODS = new Set(['send', 'cancelScheduledSend'])
const UNDO_ENTRIES = new Set(['pushCalendarUndo', 'deferCommit', 'runUndoable'])
const COMMIT_PROPS = new Set(['onCommit', 'commit'])
const WRITE_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE'])
const OUTBOUND_PATH = /^\/(calendar\/events|email\/send)/

interface Site {
  key: string
  line: number
  /** 发信类：实参带 delaySeconds。日历类：写在撤销窗口的提交回调里。其余为 null。 */
  queued: boolean | null
}

type FunctionNode = ts.FunctionLikeDeclaration

function isFunctionNode(node: ts.Node): node is FunctionNode {
  return (
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node)
  )
}

/** 函数的名字：声明名、方法名，或它被赋给的变量、属性的名字。 */
function functionName(fn: FunctionNode): string | null {
  if ((ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) && fn.name) {
    return fn.name.getText()
  }
  const parent = fn.parent
  if (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) {
    return parent.name.getText()
  }
  return null
}

function enclosingFunctions(node: ts.Node): FunctionNode[] {
  const out: FunctionNode[] = []
  for (let cur: ts.Node | undefined = node.parent; cur; cur = cur.parent) {
    if (isFunctionNode(cur)) out.push(cur)
  }
  return out
}

/** `prop` 是不是撤销入口实参对象上的 onCommit / commit。 */
function isCommitProp(
  prop: ts.Node
): prop is ts.PropertyAssignment | ts.ShorthandPropertyAssignment {
  if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) return false
  if (!COMMIT_PROPS.has(prop.name.getText())) return false
  const call = prop.parent.parent
  return (
    ts.isCallExpression(call) &&
    ts.isIdentifier(call.expression) &&
    UNDO_ENTRIES.has(call.expression.text)
  )
}

/** 文件里以 `onCommit: 名字`（或简写）交给撤销入口的函数名。 */
function committedNames(sf: ts.SourceFile): Set<string> {
  const names = new Set<string>()
  const visit = (node: ts.Node): void => {
    if (isCommitProp(node)) {
      if (ts.isShorthandPropertyAssignment(node)) names.add(node.name.text)
      else if (ts.isIdentifier(node.initializer)) names.add(node.initializer.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return names
}

function hasDelaySeconds(call: ts.CallExpression): boolean {
  return call.arguments.some(
    (arg) =>
      ts.isObjectLiteralExpression(arg) &&
      arg.properties.some((prop) => prop.name?.getText() === 'delaySeconds')
  )
}

function literalText(node: ts.Expression | undefined): string | null {
  if (node === undefined) return null
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isTemplateExpression(node)) return node.head.text
  return null
}

function scanOutbound(file: string, sf: ts.SourceFile): { sites: Site[]; aliases: string[] } {
  const sites: Site[] = []
  const aliases: string[] = []
  const committed = committedNames(sf)
  const inGateway = file.startsWith('ai-gateway/')

  const record = (call: ts.CallExpression, what: string, queued: boolean | null): void => {
    const names = enclosingFunctions(call).map(functionName)
    const enclosing = names.find((name) => name !== null) ?? '<module>'
    sites.push({ key: `${file}::${enclosing}::${what}`, line: lineOf(call), queued })
  }

  const inCommit = (call: ts.CallExpression): boolean =>
    enclosingFunctions(call).some((fn) => {
      if (isCommitProp(fn.parent)) return true
      const name = functionName(fn)
      return name !== null && committed.has(name)
    })

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text
      const receiver = node.expression.expression
      const domain = ts.isPropertyAccessExpression(receiver)
        ? receiver.name.text
        : ts.isIdentifier(receiver)
          ? receiver.text
          : null
      if (domain === 'email' && EMAIL_METHODS.has(method)) {
        record(node, `email.${method}`, method === 'send' ? hasDelaySeconds(node) : null)
      } else if (domain === 'calendar' && CALENDAR_METHODS.has(method)) {
        record(node, `calendar.${method}`, inCommit(node))
      } else if (method === 'sendApproved') {
        record(node, 'sendApproved', hasDelaySeconds(node))
      } else if (inGateway && method === 'req') {
        const verb = literalText(node.arguments[0])
        const path = literalText(node.arguments[1])
        if (verb !== null && path !== null && WRITE_METHODS.has(verb) && OUTBOUND_PATH.test(path)) {
          record(node, `${verb} ${path}`, null)
        }
      }
    }
    // `const c = mailApi.calendar; c.eventDelete()` 这种转存会让上面的匹配看不见。
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const init = node.initializer
      const direct =
        ts.isPropertyAccessExpression(init) && /^(calendar|email)$/.test(init.name.text)
      const destructured =
        ts.isObjectBindingPattern(node.name) &&
        /api/i.test(init.getText()) &&
        node.name.elements.some((el) =>
          /^(calendar|email)$/.test((el.propertyName ?? el.name).getText())
        )
      if ((direct && /api/i.test(init.expression.getText())) || destructured) {
        aliases.push(`${file}:${lineOf(node)} ${node.getText().slice(0, 60)}`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return { sites, aliases }
}

function scanText(file: string, source: string): ReturnType<typeof scanOutbound> {
  return scanOutbound(
    file,
    ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  )
}

describe('检查本身', () => {
  test('发信：带 delaySeconds 才算进了撤销窗口', () => {
    const queued = scanText(
      'x.ts',
      `async function go() { await api.email.send({ to, delaySeconds: 10 }) }`
    )
    expect(queued.sites).toEqual([{ key: 'x.ts::go::email.send', line: 1, queued: true }])
    const now = scanText('x.ts', `const go = async () => { await mailApi.email.send(payload) }`)
    expect(now.sites).toEqual([{ key: 'x.ts::go::email.send', line: 1, queued: false }])
  })

  test('日历：写在撤销入口的提交回调里，或者函数以 onCommit: 名字 交进去，才算', () => {
    const inline = scanText(
      'x.ts',
      `function f() { runUndoable({ mode: 'defer', label, commit: async () => { await mailApi.calendar.eventDelete(o) } }) }`
    )
    expect(inline.sites[0]).toMatchObject({
      key: 'x.ts::commit::calendar.eventDelete',
      queued: true
    })
    const named = scanText(
      'x.ts',
      `function f() {
        const commit = async () => { await mailApi.calendar.eventRsvp(o) }
        pushCalendarUndo({ title, onCommit: commit })
      }`
    )
    expect(named.sites[0]).toMatchObject({ key: 'x.ts::commit::calendar.eventRsvp', queued: true })
    const bare = scanText(
      'x.ts',
      `const save = async () => { await mailApi.calendar.eventUpdate(o) }`
    )
    expect(bare.sites[0]).toMatchObject({ key: 'x.ts::save::calendar.eventUpdate', queued: false })
    // 名字碰巧叫 onCommit，但不是交给撤销入口的，不算。
    const lookalike = scanText(
      'x.ts',
      `useMutation({ onCommit: async () => { await mailApi.calendar.eventDelete(o) } })`
    )
    expect(lookalike.sites[0].queued).toBe(false)
  })

  test('ai-gateway 里对日历、发信接口的写请求算调用点，读请求和别的接口不算', () => {
    const { sites } = scanText(
      'ai-gateway/python/x.ts',
      `const client = {
        del(uid) { return http.req<R>('DELETE', '/calendar/events/by-uid', { query: { uid } }) },
        list() { return http.req('GET', '/calendar/events', {}) },
        flag(id) { return http.req('POST', \`/email/\${id}/flag\`, {}) }
      }`
    )
    expect(sites.map((site) => site.key)).toEqual([
      'ai-gateway/python/x.ts::del::DELETE /calendar/events/by-uid'
    ])
  })

  test('把 API 的 calendar / email 转存到变量会被点名', () => {
    expect(scanText('x.ts', `const c = mailApi.calendar`).aliases).toHaveLength(1)
    expect(scanText('x.ts', `const { email } = useApi()`).aliases).toHaveLength(1)
    expect(scanText('x.ts', `const email = row.email`).aliases).toHaveLength(0)
  })
})

describe('外发调用点', () => {
  const sites: Site[] = []
  const aliases: string[] = []
  for (const file of listSourceFiles()) {
    if (EXCLUDED.some((pattern) => pattern.test(file))) continue
    const found = scanOutbound(file, parseSourceFile(file))
    sites.push(...found.sites)
    aliases.push(...found.aliases)
  }
  const byKey = new Map<string, Site[]>()
  for (const site of sites) byKey.set(site.key, [...(byKey.get(site.key) ?? []), site])

  test('每个调用点都登记在 EXITS 里（新增外发路径要先登记并写明状态）', () => {
    const unlisted = [...byKey]
      .filter(([key, found]) => found.length > (EXITS[key]?.count ?? 0))
      .map(
        ([key, found]) => `${key} ×${found.length}（第 ${found.map((s) => s.line).join('、')} 行）`
      )
    expect(unlisted).toEqual([])
  })

  test('EXITS 里没有已经不存在的条目', () => {
    const stale = Object.entries(EXITS)
      .filter(([key, exit]) => (byKey.get(key)?.length ?? 0) < exit.count)
      .map(([key]) => key)
    expect(stale).toEqual([])
  })

  test('标成 queued 的出口确实进了撤销窗口', () => {
    const regressed = Object.entries(EXITS)
      .filter(([, exit]) => exit.status === 'queued')
      .flatMap(([key]) => byKey.get(key) ?? [])
      .filter((site) => site.queued !== true)
      .map((site) => `${site.key}（第 ${site.line} 行）`)
    expect(regressed).toEqual([])
  })

  test('立即外发的只有 EXITS 里标了 pending_owner / not_outbound 的那几处', () => {
    const immediate = sites
      .filter((site) => site.queued === false)
      .filter((site) => !['pending_owner', 'not_outbound'].includes(EXITS[site.key]?.status ?? ''))
      .map((site) => `${site.key}（第 ${site.line} 行）`)
    expect(immediate).toEqual([])
  })

  test('每条登记都写了说明', () => {
    for (const [key, exit] of Object.entries(EXITS)) {
      expect(exit.note.trim(), key).not.toBe('')
    }
  })

  test('不把 API 的 calendar / email 转存到变量再调用', () => {
    expect(aliases).toEqual([])
  })
})
