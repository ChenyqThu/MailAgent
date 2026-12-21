// 阶段 4 P4-3 — 生产装配真的把常设规则的判定语境转到了 buildGatewayTools。
//
// 用真实的 toolsGlue（cfg.buildTools 的生产实现）和真实的 wrapCfgForAgentRun，只把
// buildGatewayTools 换成记录入参的桩。这一处漏传时其余测试都还是绿的，生产路径却会悄悄变成
// 「不去问规则」，所以单独钉住。主进程里连库、连 Teams 的依赖一律换成空桩。

import { beforeEach, describe, expect, test, vi } from 'vitest'

const captured: Array<Record<string, unknown>> = []

vi.mock('../../src/ai-gateway/tools', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../src/ai-gateway/tools')>()
  return {
    ...orig,
    buildGatewayTools: (opts: Record<string, unknown>) => {
      captured.push(opts)
      return {}
    }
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

import { wrapCfgForAgentRun } from '../../src/ai-gateway/agentRun'
import type { AiGatewayConfig } from '../../src/ai-gateway/config'
import type { MailAgentDomainClient } from '../../src/ai-gateway/python/domainClient'
import { ApprovalGuard } from '../../src/ai-gateway/security/approval'
import type { StandingRuleCtx } from '../../src/ai-gateway/standingRules'
import type { GroupToolHooks } from '../../src/ai-gateway/tools/groups'
import {
  buildApprovalAndToolHooks,
  type GatewayToolFlags
} from '../../src/electron/main/ai_gateway/toolsGlue'

const BOOT = '00000000-0000-4000-8000-000000000002'

const FLAGS: GatewayToolFlags = {
  customAgentsEnabled: false,
  customAgentCallEnabled: false,
  internalAgentToolsEnabled: false,
  serverResumeEnabled: true,
  a2uiEnabled: false,
  sendToolEnabled: true,
  aguiMirrorEnabled: false,
  skillGatingEnabled: false,
  sessionToolsEnabled: false,
  sessionProvenanceEnabled: false,
  configToolsEnabled: false,
  webToolsEnabled: false,
  execToolsEnabled: false,
  skillInstallToolsEnabled: false,
  skillCreatorToolsEnabled: false,
  calendarToolsEnabled: true,
  notionAgentToolsEnabled: false,
  mcpConnectorsEnabled: false,
  imWebEnabled: false,
  toolSearchEnabled: false,
  computerUseEnabled: false
}

function glueBuildTools(): NonNullable<AiGatewayConfig['buildTools']> {
  const hooks = buildApprovalAndToolHooks({
    domain: {} as MailAgentDomainClient,
    generatedImagesDir: '/tmp/p43-glue-test',
    approvalGuard: new ApprovalGuard(),
    groupToolHooks: {} as GroupToolHooks,
    getSystemPromptConfig: async () => null,
    readPerBuildToolFlags: () => ({
      kosTimeDecayEnabled: false,
      planToolsEnabled: true,
      writeToolsEnabled: true
    }),
    flags: FLAGS
  })
  return hooks.buildTools!
}

beforeEach(() => {
  captured.length = 0
})

describe('toolsGlue 的 buildTools 转发判定语境', () => {
  test('第 9 槽的对象原样交给 buildGatewayTools（同一个对象）', () => {
    const ctx: StandingRuleCtx = {
      sessionId: 7,
      agentId: null,
      jobId: null,
      gatewayBootId: BOOT,
      fullAccess: false
    }
    glueBuildTools()([], 'always', 'manual_chat', undefined, null, 7, null, undefined, ctx)
    expect(captured).toHaveLength(1)
    expect(captured[0]!.standingRuleCtx).toBe(ctx)
  })

  test('没传第 9 槽时 buildGatewayTools 拿到 undefined（不判定）', () => {
    glueBuildTools()([], 'always', 'manual_chat')
    expect(captured).toHaveLength(1)
    expect(captured[0]!.standingRuleCtx).toBeUndefined()
  })

  test('无界面运行：wrapCfgForAgentRun → toolsGlue → buildGatewayTools，语境从 agentRunContext 组出', () => {
    const cfg = {
      port: 0,
      baseUrl: 'https://crs.example/api',
      apiKey: 'sk-test',
      model: 'claude-sonnet-4-6',
      gatewayBootId: BOOT,
      buildTools: glueBuildTools()
    } as AiGatewayConfig
    const wrapped = wrapCfgForAgentRun(cfg, {
      agentId: 'agent-real',
      jobId: 314,
      allowedTools: []
    })
    // 包装器是三参签名：调用方塞进来的第 9 槽（伪造的语境）到不了里面。
    const forged = {
      sessionId: 999,
      agentId: 'agent-forged',
      jobId: 1,
      gatewayBootId: BOOT,
      fullAccess: true
    }
    ;(wrapped.buildTools as (...a: unknown[]) => unknown)(
      [],
      'always',
      'cron_headless',
      undefined,
      null,
      999,
      null,
      undefined,
      forged
    )
    expect(captured).toHaveLength(1)
    expect(captured[0]!.standingRuleCtx).toEqual({
      sessionId: null,
      agentId: 'agent-real',
      jobId: 314,
      gatewayBootId: BOOT,
      fullAccess: false
    })
  })
})
