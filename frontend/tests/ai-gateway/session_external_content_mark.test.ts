// 阶段 4 P4-8a — 会话的外部内容标记和记忆标记在 Gateway 一侧的写入时机（契约 3.10、5.4、13.2）。
//
// 1. 准备一轮时：注入内容、文件片、压缩摘要写 external_content_at；非空记忆只写 memory_context_at。
// 2. 工具执行时：不在 RULE_CLEAN_TOOLS 里的工具，execute 的函数体开始之前标记已经写好（抛错、
//    挂起的工具也一样）；白名单里的三个不写；返回值、抛错、needsApproval 原样不动。
// 3. 枚举：用真实的手动对话装配（toolsGlue → buildGatewayTools，域客户端换成空桩），逐个工具断言
//    「在白名单里，或执行前已写标记」。
// 没有会话编号、回调没接上时都不写，也不报错。写压缩消息那一处在主进程，见
// tests/main/chat_db_v35.test.ts。
//
// 拿最终交给 streamText 的 ToolSet：把 streamText 换成记录入参再转给真实现的薄壳。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { simulateReadableStream, tool, type ToolSet } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { z } from 'zod'

const streamTextArgs: Array<{ tools?: ToolSet }> = []

vi.mock('ai', async (importOriginal) => {
  const orig = await importOriginal<typeof import('ai')>()
  return {
    ...orig,
    streamText: ((args: Parameters<typeof orig.streamText>[0]) => {
      streamTextArgs.push(args as { tools?: ToolSet })
      return orig.streamText(args)
    }) as typeof orig.streamText
  }
})
vi.mock('../../src/electron/main/chat_db', () => ({
  appendMessage: vi.fn(),
  createAgentSession: vi.fn(),
  findSessionByParentToolCall: vi.fn(() => null),
  markToolCallApprovalExpired: vi.fn(),
  setAgentSessionJobId: vi.fn()
}))
vi.mock('../../src/electron/main/handlers/feedback', () => ({
  runBuildDiagnostics: vi.fn(),
  runSubmitFeedback: vi.fn()
}))
vi.mock('../../src/electron/main/local_token', () => ({ getLocalApiToken: () => 'test-token' }))
vi.mock('../../src/electron/main/teams_bridge_manager', () => ({
  getTeamsBridgeManager: () => ({ isEnabled: () => false })
}))
vi.mock('../../src/electron/main/ai_gateway/persistenceGlue', () => ({ gatewayLogLine: vi.fn() }))
vi.mock('../../src/electron/main/ai_gateway/ttlResolvers', () => ({
  peekAdvertisedSkills: () => null,
  readImageGenModelRef: () => null
}))

import { prepareChatRun } from '../../src/ai-gateway/chatRun'
import type { AiGatewayConfig } from '../../src/ai-gateway/config'
import type { MailAgentDomainClient } from '../../src/ai-gateway/python/domainClient'
import { ApprovalGuard } from '../../src/ai-gateway/security/approval'
import type { GroupToolHooks } from '../../src/ai-gateway/tools/groups'
import {
  buildApprovalAndToolHooks,
  type GatewayToolFlags
} from '../../src/electron/main/ai_gateway/toolsGlue'
import { RULE_CLEAN_TOOLS } from '../../src/shared/lib/standingRuleVocab'

const SESSION = 7
const USAGE = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 }
} as const

const textChunks = (): unknown[] => [
  { type: 'stream-start', warnings: [] },
  { type: 'text-start', id: '1' },
  { type: 'text-delta', id: '1', delta: 'ok' },
  { type: 'text-end', id: '1' },
  { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: USAGE }
]

function textModel(): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    doStream: async () => ({ stream: simulateReadableStream({ chunks: textChunks() as never[] }) })
  })
}

/** 第一步调一次 `toolName`，之后的步骤只回文字。 */
function toolCallingModel(toolName: string): MockLanguageModelV3 {
  let step = 0
  return new MockLanguageModelV3({
    doStream: async () => {
      step += 1
      const chunks =
        step === 1
          ? [
              { type: 'stream-start', warnings: [] },
              { type: 'tool-call', toolCallId: 'tc1', toolName, input: '{}' },
              {
                type: 'finish',
                finishReason: { unified: 'tool-calls', raw: undefined },
                usage: USAGE
              }
            ]
          : textChunks()
      return { stream: simulateReadableStream({ chunks: chunks as never[] }) }
    }
  })
}

const userText = (text: string): Record<string, unknown> => ({
  id: 'u1',
  role: 'user',
  parts: [{ type: 'text', text }]
})

let markExternal: ReturnType<typeof vi.fn<(sessionId: number) => void>>
let markMemory: ReturnType<typeof vi.fn<(sessionId: number) => void>>

beforeEach(() => {
  streamTextArgs.length = 0
  markExternal = vi.fn<(sessionId: number) => void>()
  markMemory = vi.fn<(sessionId: number) => void>()
})

afterEach(() => {
  vi.restoreAllMocks()
})

function baseCfg(overrides: Partial<AiGatewayConfig> = {}): AiGatewayConfig {
  return {
    port: 0,
    baseUrl: 'https://crs.example/api',
    apiKey: 'sk-test',
    model: 'test-model',
    createModel: () => textModel(),
    markSessionExternalContent: markExternal,
    markSessionMemoryContext: markMemory,
    ...overrides
  }
}

async function prepare(
  body: Record<string, unknown>,
  cfg: AiGatewayConfig
): Promise<{ tools: ToolSet | undefined; drain: () => PromiseLike<void> }> {
  const outcome = await prepareChatRun(body, cfg, new AbortController().signal, 'manual_chat')
  if (!outcome.ok) throw new Error(`prepareChatRun failed: ${JSON.stringify(outcome.body)}`)
  return {
    tools: streamTextArgs.at(-1)?.tools,
    drain: () => outcome.run.result.consumeStream()
  }
}

function sessionBody(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { sessionId: SESSION, messages: [userText('hi')], ...extra }
}

type ExecOpts = Parameters<NonNullable<ToolSet[string]['execute']>>[1]
const execOpts = { toolCallId: 'tc-x', messages: [], context: {} } as unknown as ExecOpts

// ── 1. 准备一轮时 ──────────────────────────────────────────────────────────────────────────

describe('准备一轮时写标记', () => {
  test('普通一轮（不带注入、没有文件、没有摘要、没有记忆）两列都不写', async () => {
    const { drain } = await prepare(sessionBody(), baseCfg())
    await drain()
    expect(markExternal).not.toHaveBeenCalled()
    expect(markMemory).not.toHaveBeenCalled()
  })

  test('请求带注入内容：写外部内容标记', async () => {
    const { drain } = await prepare(
      sessionBody({ injectedContext: '<mentioned_email>…</mentioned_email>\n' }),
      baseCfg()
    )
    await drain()
    expect(markExternal).toHaveBeenCalledWith(SESSION)
    expect(markMemory).not.toHaveBeenCalled()
  })

  test('用户消息里有文件片：写外部内容标记', async () => {
    const body = sessionBody({
      messages: [
        {
          id: 'u1',
          role: 'user',
          parts: [
            { type: 'text', text: '看看这个' },
            { type: 'file', mediaType: 'text/plain', url: 'data:text/plain;base64,aGk=' }
          ]
        }
      ]
    })
    const { drain } = await prepare(body, baseCfg())
    await drain()
    expect(markExternal).toHaveBeenCalledWith(SESSION)
  })

  test('上下文用到了压缩摘要：写外部内容标记', async () => {
    const { drain } = await prepare(
      sessionBody(),
      baseCfg({
        selectMessagesForModelContext: (messages) => ({
          messages,
          summary: '之前聊过的内容',
          metadata: null
        })
      })
    )
    await drain()
    expect(markExternal).toHaveBeenCalledWith(SESSION)
  })

  test('注入了非空记忆：只写记忆标记，外部内容标记保持不写', async () => {
    const { drain } = await prepare(
      sessionBody(),
      baseCfg({ systemPromptProvider: () => ({ memorySummary: '喜欢早上开会' }) })
    )
    await drain()
    expect(markMemory).toHaveBeenCalledWith(SESSION)
    expect(markExternal).not.toHaveBeenCalled()
  })

  test('记忆为空：两列都不写', async () => {
    const { drain } = await prepare(
      sessionBody(),
      baseCfg({ systemPromptProvider: () => ({ memorySummary: '' }) })
    )
    await drain()
    expect(markMemory).not.toHaveBeenCalled()
    expect(markExternal).not.toHaveBeenCalled()
  })

  test('没有会话编号：注入、记忆、工具都在也不写，也不报错', async () => {
    const readTool = vi.fn(async () => 'r')
    const { tools, drain } = await prepare(
      { messages: [userText('hi')], injectedContext: 'CTX' },
      baseCfg({
        systemPromptProvider: () => ({ memorySummary: '喜欢早上开会' }),
        buildTools: () => ({
          email_body: tool({ inputSchema: z.object({}), execute: readTool })
        })
      })
    )
    await drain()
    await tools!.email_body!.execute!({}, execOpts)
    expect(readTool).toHaveBeenCalledTimes(1)
    expect(markExternal).not.toHaveBeenCalled()
    expect(markMemory).not.toHaveBeenCalled()
  })

  test('回调没接上：照常准备，交给 streamText 的工具对象原样不动', async () => {
    const original = tool({ inputSchema: z.object({}), execute: async () => 'r' })
    const built: ToolSet = { email_body: original }
    const { tools, drain } = await prepare(
      sessionBody({ injectedContext: 'CTX' }),
      baseCfg({
        markSessionExternalContent: undefined,
        markSessionMemoryContext: undefined,
        systemPromptProvider: () => ({ memorySummary: '喜欢早上开会' }),
        buildTools: () => built
      })
    )
    await drain()
    expect(tools!.email_body).toBe(original)
  })

  test('回调抛错：这一轮照常准备，工具照常返回', async () => {
    markExternal.mockImplementation(() => {
      throw new Error('disk I/O error')
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { tools, drain } = await prepare(
      sessionBody({ injectedContext: 'CTX' }),
      baseCfg({
        buildTools: () => ({
          email_body: tool({ inputSchema: z.object({}), execute: async () => 'body' })
        })
      })
    )
    await drain()
    await expect(tools!.email_body!.execute!({}, execOpts)).resolves.toBe('body')
  })
})

// ── 2. 工具执行时 ──────────────────────────────────────────────────────────────────────────

describe('工具执行之前写标记', () => {
  test('模型调用的读工具抛错：函数体开始时标记已写，抛错之后标记仍在', async () => {
    const seenAtStart: number[] = []
    const { drain } = await prepare(
      sessionBody(),
      baseCfg({
        createModel: () => toolCallingModel('email_body'),
        buildTools: () => ({
          email_body: tool({
            inputSchema: z.object({}),
            execute: async (): Promise<string> => {
              seenAtStart.push(markExternal.mock.calls.length)
              throw new Error('boom')
            }
          })
        })
      })
    )
    await drain()
    expect(seenAtStart).toEqual([1])
    expect(markExternal).toHaveBeenCalledWith(SESSION)
  })

  test('挂起的工具：还没返回时标记已写', async () => {
    let startedWithMark: boolean | null = null
    const { tools, drain } = await prepare(
      sessionBody(),
      baseCfg({
        buildTools: () => ({
          teams_thread_read: tool({
            inputSchema: z.object({}),
            execute: (): Promise<string> => {
              startedWithMark = markExternal.mock.calls.length === 1
              return new Promise<string>(() => {})
            }
          })
        })
      })
    )
    await drain()
    void tools!.teams_thread_read!.execute!({}, execOpts)
    expect(startedWithMark).toBe(true)
    expect(markExternal).toHaveBeenCalledWith(SESSION)
  })

  test('白名单里的三个工具执行时不写，工具对象原样不动', async () => {
    const built: ToolSet = Object.fromEntries(
      RULE_CLEAN_TOOLS.map((name) => [
        name,
        tool({ inputSchema: z.object({}), execute: async () => name })
      ])
    )
    const originals = { ...built }
    const { tools, drain } = await prepare(sessionBody(), baseCfg({ buildTools: () => built }))
    await drain()
    for (const name of RULE_CLEAN_TOOLS) {
      expect(tools![name]).toBe(originals[name])
      await expect(tools![name]!.execute!({}, execOpts)).resolves.toBe(name)
    }
    expect(markExternal).not.toHaveBeenCalled()
  })

  test('包上的一层不改返回值、抛错、入参和 needsApproval', async () => {
    const err = new Error('E_UPSTREAM')
    const needsApproval = vi.fn(async () => true)
    const okExecute = vi.fn(async (input: { q: string }) => ({ echoed: input.q }))
    const { tools, drain } = await prepare(
      sessionBody(),
      baseCfg({
        buildTools: () => ({
          email_search: tool({
            inputSchema: z.object({ q: z.string() }),
            execute: okExecute
          }),
          calendar_event_delete: tool({
            inputSchema: z.object({}),
            needsApproval,
            execute: async (): Promise<string> => {
              throw err
            }
          })
        })
      })
    )
    await drain()
    await expect(tools!.email_search!.execute!({ q: 'x' }, execOpts)).resolves.toEqual({
      echoed: 'x'
    })
    expect(okExecute).toHaveBeenCalledWith({ q: 'x' }, execOpts)
    await expect(tools!.calendar_event_delete!.execute!({}, execOpts)).rejects.toBe(err)
    expect(tools!.calendar_event_delete!.needsApproval).toBe(needsApproval)
    expect(markExternal).toHaveBeenCalledTimes(2)
  })
})

// ── 3. 枚举：真实的手动对话装配 ────────────────────────────────────────────────────────────

const ALL_ON_FLAGS: GatewayToolFlags = {
  customAgentsEnabled: true,
  customAgentCallEnabled: true,
  internalAgentToolsEnabled: true,
  serverResumeEnabled: true,
  a2uiEnabled: true,
  sendToolEnabled: true,
  aguiMirrorEnabled: true,
  skillGatingEnabled: false,
  sessionToolsEnabled: true,
  sessionProvenanceEnabled: true,
  configToolsEnabled: true,
  webToolsEnabled: true,
  execToolsEnabled: true,
  skillInstallToolsEnabled: true,
  skillCreatorToolsEnabled: true,
  calendarToolsEnabled: true,
  notionAgentToolsEnabled: true,
  mcpConnectorsEnabled: true,
  imWebEnabled: false,
  toolSearchEnabled: true,
  computerUseEnabled: true
}

function realManualBuildTools(): NonNullable<AiGatewayConfig['buildTools']> {
  return buildApprovalAndToolHooks({
    domain: {} as MailAgentDomainClient,
    generatedImagesDir: '/tmp/p48a-enum-test',
    approvalGuard: new ApprovalGuard(),
    groupToolHooks: {} as GroupToolHooks,
    getSystemPromptConfig: async () => null,
    readPerBuildToolFlags: () => ({
      kosTimeDecayEnabled: true,
      planToolsEnabled: true,
      writeToolsEnabled: true
    }),
    flags: ALL_ON_FLAGS
  }).buildTools!
}

/** 用真实装配造工具集，再把每个 execute 换成探针：探针在函数体开始时记下标记是否已写。
 *  `extra` 模拟「往装配里新加一个工具」。 */
function probedAssembly(extra: ToolSet = {}): {
  buildTools: NonNullable<AiGatewayConfig['buildTools']>
  markedAtStart: Map<string, boolean>
  assembledNames: () => string[]
} {
  const real = realManualBuildTools()
  const markedAtStart = new Map<string, boolean>()
  let names: string[] = []
  const buildTools: NonNullable<AiGatewayConfig['buildTools']> = (...args) => {
    const built = { ...(real(...args) as ToolSet), ...extra }
    names = Object.keys(built)
    for (const [name, t] of Object.entries(built)) {
      if (typeof t.execute !== 'function') continue
      built[name] = {
        ...t,
        execute: async () => {
          markedAtStart.set(name, markExternal.mock.calls.length > 0)
          return 'probe'
        }
      }
    }
    return built
  }
  return { buildTools, markedAtStart, assembledNames: () => names }
}

async function runEnumeration(extra: ToolSet = {}): Promise<{
  names: string[]
  verdict: Map<string, 'clean' | 'marked' | 'unmarked'>
}> {
  // 空桩域客户端拉不到连接器清单，装配会打一条警告；与本测试无关。
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { buildTools, markedAtStart, assembledNames } = probedAssembly(extra)
  const { tools, drain } = await prepare(
    sessionBody(),
    baseCfg({
      buildTools,
      resolveGroupSession: async () => null,
      resolveLabsFlags: async () => ({ groupAgents: true })
    })
  )
  await drain()
  const verdict = new Map<string, 'clean' | 'marked' | 'unmarked'>()
  for (const name of assembledNames()) {
    const t = tools![name]!
    if (typeof t.execute !== 'function') continue
    markExternal.mockClear()
    await t.execute({}, execOpts)
    const clean = (RULE_CLEAN_TOOLS as readonly string[]).includes(name)
    if (clean) {
      verdict.set(name, markExternal.mock.calls.length === 0 ? 'clean' : 'marked')
    } else {
      verdict.set(name, markedAtStart.get(name) === true ? 'marked' : 'unmarked')
    }
  }
  return { names: assembledNames(), verdict }
}

describe('枚举：手动对话装配出的每个工具', () => {
  test('白名单正好是契约 5.4 的三个工具', () => {
    expect([...RULE_CLEAN_TOOLS].sort()).toEqual([
      'email_prepare_send',
      'plan_update',
      'suggest_followups'
    ])
  })

  test('每个工具要么在白名单里（执行不写），要么执行之前已写标记', async () => {
    const { names, verdict } = await runEnumeration()
    // 装配确实是全量的：白名单三个和若干读工具都在，枚举不会空转。
    for (const name of [
      ...RULE_CLEAN_TOOLS,
      'email_body',
      'email_search_fulltext',
      'library_read',
      'run_command',
      'tool_search'
    ]) {
      expect(names).toContain(name)
    }
    expect(verdict.size).toBeGreaterThan(20)
    const wrong = [...verdict].filter(([name, v]) =>
      (RULE_CLEAN_TOOLS as readonly string[]).includes(name) ? v !== 'clean' : v !== 'marked'
    )
    expect(wrong).toEqual([])
  })

  test('往装配里加一个认不出名字的新工具：算外部内容，执行之前写标记', async () => {
    const { verdict } = await runEnumeration({
      brand_new_tool: tool({ inputSchema: z.object({}), execute: async () => 'x' })
    })
    expect(verdict.get('brand_new_tool')).toBe('marked')
  })
})
