// Stage 1 PR2+PR3 (harness-expansion epic) — MCP connector dynamic tools: naming, manifest fetch
// degradation, registration rules, runtime class matrix, headless grant path.
//
// Pins (task 08-01 PR2 contract + PR3 grant key; per-tool tiers re-pinned per the 08-05 owner
// 拍板 — master-plan WP-10, task 08-05-p1-connector-tiers-composer-effort-runstate):
//   1. name mapping (mcpToolName.ts — the ONE source both gateway + renderer card consume);
//   2. fetchConnectorManifest NEVER throws: list failure → null (silent degradation), a single
//      connector's tools failure skips just that connector;
//   3. createConnectorTools registration rules: non-orphan rows whose SERVER-folded per-tool
//      mode is 'auto'/'ask' with a KNOWN crud only (read→'read', write/update→'connector_write');
//      mode 'off' or any unknown mode string never registers (08-05 tiers), unknown crud skipped
//      fail-closed — incl. a stale legacy 'delete' string (D1: the delete class is RETIRED
//      server-side, destructive tools ride crud 'write' + the destructive flag and register like
//      any write); static-name collision skipped;
//   4. connector_write matrix row (PR3 + stage 2 PR-1): manual + im_chat always (owner-present —
//      the write's approval shape is the per-tool tier since 08-05: ask → card, auto → card-free);
//      headless lifted ONLY by a real `connectors` grant with a write-capable ceiling — every
//      junk/forged shape still denies, and grants are never consulted in im_chat;
//   5. shouldLoadConnectorTools — the ONE load seam: an owner-present venue (manual/im chat, no
//      agentRunContext), or a headless run whose connector grants parse non-empty; everything
//      else = zero calls;
//   6. read results are UNTRUSTED_MCP_TOOL-fenced + truncation surfaced; 'ask'-tier write tools
//      register the approval record (edit tier) and never执行 without the guard; 'auto'-tier
//      writes in an owner-present venue execute card-free and audit 'auto_tool_mode' (08-05);
//   7. PR3 headless semantics: grant 内免卡直接执行 (audit auto_whitelist + rule_id null),
//      grant 外根本不注册 (connector absent / above-ceiling tools are never built), and the
//      invoke wire carries the caller annotation (mode + agent_id).

import { afterEach, describe, expect, test } from 'vitest'
import { convertToModelMessages, simulateReadableStream, stepCountIs, streamText, type UIMessage } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'

import { makePersistOnFinish, prepareChatRun, prunePersistedToolImages } from '../../../src/ai-gateway/chatRun'
import { buildGatewayTools } from '../../../src/ai-gateway/tools'
import {
  classOfTool,
  hasRuntimeToolClass,
  isRuntimeToolDestructive,
  isToolClassAllowedInMode,
  resetRuntimeToolClasses,
  type AgentModeGrants
} from '../../../src/ai-gateway/tools/policy'
import {
  connectorCatalogForRun,
  createConnectorTools,
  fetchConnectorManifest,
  matterVenueAdmitsEntry,
  projectConnectorCatalog,
  shouldLoadConnectorTools,
  truncateAtSentence,
  type ConnectorToolManifestEntry
} from '../../../src/ai-gateway/tools/connector'
import type { ConnectorCatalogEntry } from '../../../src/ai-gateway/prompts/stable_prompt'
import {
  isMcpToolName,
  mcpGatewayToolName,
  normalizeMcpNamePart,
  parseMcpToolName
} from '../../../src/shared/assistant/tools/mcpToolName'
import { ApprovalGuard } from '../../../src/ai-gateway/security/approval'
import { redactAuditImages, type GatewayToolAuditCollector } from '../../../src/ai-gateway/tools/types'
import { mockDomain, okEnvelope, errEnvelope, runTool } from './_helpers'

afterEach(() => resetRuntimeToolClasses())

function entry(over: Partial<ConnectorToolManifestEntry> = {}): ConnectorToolManifestEntry {
  return {
    connectorId: 'notion',
    connectorName: 'Notion',
    toolName: 'notion-fetch',
    description: 'Fetch a page',
    inputSchemaJson: '{"type":"object","properties":{"id":{"type":"string"}}}',
    crudType: 'read',
    destructive: false,
    // 08-05 per-tool tier (server-folded effective_mode); 'auto' is the default tier.
    mode: 'auto',
    orphan: false,
    ...over
  }
}

function build(
  manifest: ConnectorToolManifestEntry[],
  opts: Parameters<typeof createConnectorTools>[4] = { contextMode: 'manual_chat' },
  collector: GatewayToolAuditCollector = []
) {
  const domain = mockDomain((url) => {
    if (/\/invoke$/.test(url)) {
      return okEnvelope({
        connector_id: 'notion',
        tool_name: 'notion-fetch',
        content: 'PAGE CONTENT',
        is_error: false,
        truncated: true,
        elapsed_ms: 5
      })
    }
    return okEnvelope({})
  })
  return createConnectorTools(domain, collector, new ApprovalGuard(), manifest, opts)
}

// ── 1. name mapping (single source) ─────────────────────────────────────────────

describe('mcpToolName — the shared naming source', () => {
  test('normalize + compose + parse round-trip', () => {
    expect(normalizeMcpNamePart('notion-fetch')).toBe('notion_fetch')
    expect(mcpGatewayToolName('notion', 'notion-update-page')).toBe(
      'mcp__notion__notion_update_page'
    )
    expect(parseMcpToolName('mcp__notion__notion_update_page')).toEqual({
      connectorId: 'notion',
      toolSlug: 'notion_update_page'
    })
    expect(isMcpToolName('mcp__notion__x1')).toBe(true)
    expect(isMcpToolName('email_get')).toBe(false)
  })

  test('degenerate parts / overlong names → null (caller skips, never mints a broken name)', () => {
    expect(mcpGatewayToolName('', 'x')).toBeNull()
    expect(mcpGatewayToolName('notion', '---')).toBeNull()
    expect(mcpGatewayToolName('notion', 'x'.repeat(200))).toBeNull()
    expect(parseMcpToolName('mcp__broken')).toBeNull()
    expect(parseMcpToolName('not_a_connector_tool')).toBeNull()
  })
})

// ── 2. manifest fetch — silent degradation ──────────────────────────────────────

describe('fetchConnectorManifest — never throws', () => {
  test('list failure → null (no connector tools this run)', async () => {
    const domain = mockDomain(() => errEnvelope('E_CONNECTOR_DISABLED', 'off', 409))
    await expect(fetchConnectorManifest(domain)).resolves.toBeNull()
  })

  test('connected+enabled connectors only; a single tools failure skips that connector', async () => {
    const domain = mockDomain((url) => {
      if (url.endsWith('/connector')) {
        return okEnvelope({
          connectors: [
            { connector_id: 'notion', display_name: 'Notion', status: 'connected', enabled: true },
            { connector_id: 'atlassian', display_name: 'Jira', status: 'connected', enabled: true },
            { connector_id: 'ghost', display_name: null, status: 'disconnected', enabled: true }
          ]
        })
      }
      if (url.includes('/connector/notion/tools')) {
        return okEnvelope({
          connector_id: 'notion',
          tools: [
            {
              name: 'notion-fetch',
              description: 'd',
              input_schema_json: null,
              crud_type: 'read',
              destructive: false,
              effective_mode: 'auto',
              orphan: false
            }
          ]
        })
      }
      return errEnvelope('E_CONNECTOR_TIMEOUT', 'slow', 504) // atlassian tools fail
    })
    const manifest = await fetchConnectorManifest(domain)
    expect(manifest).not.toBeNull()
    expect(manifest!.map((e) => `${e.connectorId}/${e.toolName}`)).toEqual(['notion/notion-fetch'])
  })
})

// ── 3. registration rules ───────────────────────────────────────────────────────

describe('createConnectorTools — registration rules', () => {
  test('read→read (silent), write/update→connector_write; classes registered at runtime', () => {
    const tools = build([
      entry(),
      entry({ toolName: 'notion-create-pages', crudType: 'write' }),
      entry({ toolName: 'notion-move-pages', crudType: 'update' })
    ])
    expect(Object.keys(tools).sort()).toEqual([
      'mcp__notion__notion_create_pages',
      'mcp__notion__notion_fetch',
      'mcp__notion__notion_move_pages'
    ])
    expect(classOfTool('mcp__notion__notion_fetch')).toBe('read')
    expect(classOfTool('mcp__notion__notion_create_pages')).toBe('connector_write')
    expect(classOfTool('mcp__notion__notion_move_pages')).toBe('connector_write')
  })

  test('off-tier / junk-mode / orphan / unknown-crud tools are never registered (incl. legacy delete strings)', () => {
    // 08-05 tiers — mode 'off' is the only "not registered anywhere" tier, and ANY unknown mode
    // string fails closed (a junk tier must never widen into auto).
    // D1 — the dedicated `crudType === 'delete'` skip branch is REMOVED: 'delete' is no longer a
    // crud class (the server migrated those rows to write+destructive=1 and its value-domain is
    // read|write|update). A stale 'delete' from an old server row now falls into the generic
    // unknown-crud fail-closed skip — same outcome, no special case.
    const tools = build([
      entry({ toolName: 'off-tool', mode: 'off' }),
      entry({ toolName: 'junk-mode', mode: 'enabled' }),
      entry({ toolName: 'empty-mode', mode: '' }),
      entry({ toolName: 'orphan-tool', orphan: true }),
      entry({ toolName: 'stale-delete', crudType: 'delete' }),
      entry({ toolName: 'junk-crud', crudType: 'purge' })
    ])
    expect(Object.keys(tools)).toEqual([])
    expect(hasRuntimeToolClass('mcp__notion__off_tool')).toBe(false)
    expect(hasRuntimeToolClass('mcp__notion__stale_delete')).toBe(false)
    expect(hasRuntimeToolClass('mcp__notion__junk_crud')).toBe(false)
  })

  test('D1 — a DESTRUCTIVE write registers like any write (the retired delete class rides here)', () => {
    // The migrated shape of every former delete row: crud 'write' + destructive=1. It must
    // register normally; on the 'ask' tier the description carries both the DESTRUCTIVE warning
    // (mirrored red on the approval card) and the always-asks contract.
    const tools = build([
      entry({ toolName: 'notion-delete-page', crudType: 'write', destructive: true, mode: 'ask' })
    ])
    expect(Object.keys(tools)).toEqual(['mcp__notion__notion_delete_page'])
    expect(classOfTool('mcp__notion__notion_delete_page')).toBe('connector_write')
    const desc = String(tools.mcp__notion__notion_delete_page.description)
    expect(desc).toContain('DESTRUCTIVE')
    expect(desc).toContain('always asks')
  })

  test('a name colliding with a static gateway tool or a duplicate slug is skipped', () => {
    // 'email__get' normalizes to mcp__notion__email__get — craft a REAL static collision instead:
    // registerRuntimeToolClass rejects static names, so force one via a manifest whose composed
    // name equals a static tool. Static names have no mcp__ prefix, so compose can't hit them —
    // pin the duplicate-slug branch (two remote names normalizing identically) instead.
    const tools = build([
      entry({ toolName: 'notion-fetch' }),
      entry({ toolName: 'notion_fetch', crudType: 'write' }) // same slug after normalization
    ])
    expect(Object.keys(tools)).toEqual(['mcp__notion__notion_fetch'])
    // first entry won: it stays the read tool
    expect(classOfTool('mcp__notion__notion_fetch')).toBe('read')
  })

  test('unrepresentable remote names are skipped (no broken tool minted)', () => {
    const tools = build([entry({ toolName: '★★★' })])
    expect(Object.keys(tools)).toEqual([])
  })
})

// ── 4. matrix — connector_write row is grants-aware (PR3), fail-closed for every junk shape ─────

describe('connector_write matrix row — PR3 grant key, fail-closed against junk', () => {
  /** Junk / forged / insufficient grant shapes that must ALL deny connector_write headless: the
   *  pre-PR3 shapes, wrong keys, the retired forged keys, 'read'-only ceilings (write not
   *  covered), 'delete'/'yes' junk values, empty keys, and non-object connectors. */
  const JUNK_GRANTS: Array<AgentModeGrants | undefined> = [
    undefined,
    {},
    { exec: true },
    { web: 'open' },
    { exec: true, web: 'open' },
    { connector: 'write' } as unknown as AgentModeGrants,
    { connector_write: true } as unknown as AgentModeGrants,
    { connectors: {} },
    { connectors: { notion: 'read' } },
    { connectors: { notion: 'delete' } } as unknown as AgentModeGrants,
    { connectors: { notion: 'yes' } } as unknown as AgentModeGrants,
    { connectors: { notion: true } } as unknown as AgentModeGrants,
    { connectors: { '': 'write' } },
    { connectors: 'write' } as unknown as AgentModeGrants,
    { connectors: ['write'] } as unknown as AgentModeGrants
  ]

  test('manual + im_chat allowed (owner-present); headless denied under every junk/insufficient grant shape', () => {
    expect(isToolClassAllowedInMode('connector_write', 'manual_chat')).toBe(true)
    for (const grants of JUNK_GRANTS) {
      // stage 2 PR-1 (08-04 拍板「connector 对 im_chat 全开放」) — im_chat is owner-present:
      // connector_write registers REGARDLESS of grants (they are never consulted; the write stays
      // 恒 HITL because mayAutoApprove is manual-only). Junk grants change nothing either way.
      expect(
        isToolClassAllowedInMode('connector_write', 'im_chat', grants),
        `im_chat × ${JSON.stringify(grants)}`
      ).toBe(true)
      for (const mode of ['untrusted_trigger', 'cron_headless'] as const) {
        expect(
          isToolClassAllowedInMode('connector_write', mode, grants),
          `${mode} × ${JSON.stringify(grants)}`
        ).toBe(false)
      }
    }
  })

  test('a write-capable ceiling lifts the headless rows; im_chat is allowed regardless (never grant-driven)', () => {
    for (const grants of [
      { connectors: { notion: 'write' } },
      { connectors: { notion: 'update' } },
      { connectors: { a: 'read', b: 'write' } } // ANY write-capable ceiling lifts the class row
    ] as AgentModeGrants[]) {
      for (const mode of ['untrusted_trigger', 'cron_headless'] as const) {
        expect(
          isToolClassAllowedInMode('connector_write', mode, grants),
          `${mode} × ${JSON.stringify(grants)}`
        ).toBe(true)
      }
      // im_chat true with AND without grants — the row is venue-driven (owner-present), so a
      // grant neither opens nor widens it (stage 2 PR-1).
      expect(isToolClassAllowedInMode('connector_write', 'im_chat', grants)).toBe(true)
      expect(isToolClassAllowedInMode('connector_write', 'im_chat')).toBe(true)
    }
  })

  test('no-grants headless ToolSet strips a (manually-built) connector write even via dynamicTools; im_chat keeps it', () => {
    const manifest = [
      entry({ toolName: 'notion-update-page', crudType: 'write', destructive: true })
    ]
    const collector: GatewayToolAuditCollector = []
    const domain = mockDomain(() => okEnvelope({}))
    const name = 'mcp__notion__notion_update_page'
    // Build under MANUAL (so the tool exists + its runtime class is registered), then force-feed
    // it into non-manual assemblies WITHOUT connector grants: the headless matrix must strip it
    // even when exec/web grants are present (they lift ONLY their own rows).
    const manualDynamic = createConnectorTools(domain, collector, new ApprovalGuard(), manifest, {
      contextMode: 'manual_chat'
    })
    for (const mode of ['untrusted_trigger', 'cron_headless'] as const) {
      const built = buildGatewayTools({
        domain,
        writeToolsEnabled: true,
        approvalGuard: new ApprovalGuard(),
        contextMode: mode,
        dynamicTools: manualDynamic,
        agentRunContext: {
          agentId: 'a',
          allowedTools: [],
          modeGrants: { exec: true, web: 'open' }
        }
      })
      expect(built[name], `${name} must be stripped in ${mode}`).toBeUndefined()
    }
    // im_chat (stage 2 PR-1): owner-present venue — the connector write SURVIVES assembly
    // (matrix row open; the write still 恒 HITL at approval time). No grants involved.
    const im = buildGatewayTools({
      domain,
      writeToolsEnabled: true,
      approvalGuard: new ApprovalGuard(),
      contextMode: 'im_chat',
      dynamicTools: manualDynamic
    })
    expect(im[name], `${name} must survive im_chat`).toBeDefined()
    // manual: registered.
    const manual = buildGatewayTools({
      domain,
      writeToolsEnabled: true,
      approvalGuard: new ApprovalGuard(),
      contextMode: 'manual_chat',
      dynamicTools: manualDynamic
    })
    expect(manual[name]).toBeDefined()
  })

  test('granted headless ToolSet admits BOTH the read and the write connector tool end-to-end', () => {
    const manifest = [
      entry(), // read
      entry({ toolName: 'notion-update-page', crudType: 'write' })
    ]
    const domain = mockDomain(() => okEnvelope({}))
    for (const mode of ['untrusted_trigger', 'cron_headless'] as const) {
      resetRuntimeToolClasses()
      const dynamicTools = createConnectorTools(domain, [], new ApprovalGuard(), manifest, {
        contextMode: mode,
        connectorGrants: { notion: 'write' },
        agentId: 'dms'
      })
      const built = buildGatewayTools({
        domain,
        writeToolsEnabled: true,
        approvalGuard: new ApprovalGuard(),
        contextMode: mode,
        dynamicTools,
        agentRunContext: {
          agentId: 'dms',
          allowedTools: [],
          modeGrants: { exec: false, web: 'off', connectors: { notion: 'write' } }
        }
      })
      expect(built.mcp__notion__notion_fetch, `read tool in ${mode}`).toBeDefined()
      expect(built.mcp__notion__notion_update_page, `write tool in ${mode}`).toBeDefined()
    }
  })

  test('a registered connector READ tool rides the read row (matrix pin — the seam + grant filter are the real guards)', () => {
    const manifest = [entry()]
    const domain = mockDomain(() => okEnvelope({}))
    // Built under manual → registered; force-fed into a headless assembly the READ row admits it.
    const dynamicTools = createConnectorTools(domain, [], new ApprovalGuard(), manifest, {
      contextMode: 'manual_chat'
    })
    const built = buildGatewayTools({
      domain,
      approvalGuard: new ApprovalGuard(),
      contextMode: 'cron_headless',
      dynamicTools
    })
    expect(built.mcp__notion__notion_fetch).toBeDefined()
  })
})

// ── 4b. PR3 — headless registration filter (grant 外根本不注册) ─────────────────

describe('createConnectorTools — headless per-connector grant filter', () => {
  const MANIFEST = [
    entry(), // read
    entry({ toolName: 'notion-create-pages', crudType: 'write' }),
    entry({ toolName: 'notion-move-pages', crudType: 'update' }),
    entry({ toolName: 'notion-stale-delete', crudType: 'delete' }), // legacy value = unknown crud — never
    entry({ toolName: 'notion-purge', crudType: 'purge' }), // unknown crud — never
    entry({ connectorId: 'atlassian', connectorName: 'Jira', toolName: 'jira-get-issue' })
  ]

  function headlessBuild(grants: Record<string, 'read' | 'write' | 'update'> | undefined) {
    const domain = mockDomain(() => okEnvelope({}))
    return createConnectorTools(domain, [], new ApprovalGuard(), MANIFEST, {
      contextMode: 'cron_headless',
      connectorGrants: grants,
      agentId: 'dms'
    })
  }

  test('ceiling read → only the read tool of the granted connector registers', () => {
    expect(Object.keys(headlessBuild({ notion: 'read' })).sort()).toEqual([
      'mcp__notion__notion_fetch'
    ])
  })

  test('ceiling write → read + write register; update stays above the ceiling', () => {
    expect(Object.keys(headlessBuild({ notion: 'write' })).sort()).toEqual([
      'mcp__notion__notion_create_pages',
      'mcp__notion__notion_fetch'
    ])
  })

  test('ceiling update → read + write + update register; unknown/legacy cruds STILL never', () => {
    expect(Object.keys(headlessBuild({ notion: 'update' })).sort()).toEqual([
      'mcp__notion__notion_create_pages',
      'mcp__notion__notion_fetch',
      'mcp__notion__notion_move_pages'
    ])
  })

  test('a connector absent from the grants registers NOTHING (whole family skipped)', () => {
    expect(Object.keys(headlessBuild({ atlassian: 'update' })).sort()).toEqual([
      'mcp__atlassian__jira_get_issue'
    ])
    expect(Object.keys(headlessBuild(undefined))).toEqual([])
  })

  test('junk grant entries are dropped per-entry (fail-closed re-parse inside the factory)', () => {
    expect(
      Object.keys(
        headlessBuild({ notion: 'delete', atlassian: 'read' } as unknown as Record<
          string,
          'read' | 'write' | 'update'
        >)
      ).sort()
    ).toEqual(['mcp__atlassian__jira_get_issue'])
  })

  test('manual (connectorGrants undefined) keeps the PR2 registration byte-identical', () => {
    const domain = mockDomain(() => okEnvelope({}))
    const tools = createConnectorTools(domain, [], new ApprovalGuard(), MANIFEST, {
      contextMode: 'manual_chat'
    })
    expect(Object.keys(tools).sort()).toEqual([
      'mcp__atlassian__jira_get_issue',
      'mcp__notion__notion_create_pages',
      'mcp__notion__notion_fetch',
      'mcp__notion__notion_move_pages'
    ])
  })
})

// ── 4b. matter_followup venue narrowing (0813 batch P) ─────────────────────────

describe('createConnectorTools — matter_followup venue narrowing (0813 batch P)', () => {
  // Every excluded shape in ONE manifest so the admitted set is a single exact assertion.
  const MANIFEST = [
    entry(), // read + auto + non-destructive → the ONE admissible entry
    entry({ toolName: 'notion-search-ask', mode: 'ask' }), // ask ≙ 不注册 (no approval host)
    entry({ toolName: 'notion-search-off', mode: 'off' }), // off → never (base admission)
    entry({ toolName: 'notion-read-destr', destructive: true }), // hand-edited row shape → never
    entry({ toolName: 'notion-create-pages', crudType: 'write' }), // write → never
    entry({ toolName: 'notion-move-pages', crudType: 'update' }), // update → never
    entry({ toolName: 'notion-orphan', orphan: true }) // orphan → never
  ]

  function matterBuild(grants: Record<string, 'read' | 'write' | 'update'>) {
    const domain = mockDomain(() => okEnvelope({}))
    return createConnectorTools(domain, [], new ApprovalGuard(), MANIFEST, {
      contextMode: 'matter_followup',
      connectorGrants: grants,
      agentId: 'matter:MAT-000042'
    })
  }

  test('only the crud-read × auto × non-destructive entry registers', () => {
    expect(Object.keys(matterBuild({ notion: 'read' }))).toEqual(['mcp__notion__notion_fetch'])
  })

  test('a tampered write-capable ceiling widens NOTHING — read-only is venue-pinned, not grant-derived', () => {
    expect(Object.keys(matterBuild({ notion: 'update' }))).toEqual(['mcp__notion__notion_fetch'])
    expect(Object.keys(matterBuild({ notion: 'write' }))).toEqual(['mcp__notion__notion_fetch'])
  })

  test('generic headless venues keep the OLD tier semantics byte-identical (the narrowing is matter-only)', () => {
    // cron_headless / untrusted_trigger: per-tool tiers stay meaningless (an ask read registers
    // silent) and a destructive read is not the venue's business — the 0813 narrowing must not
    // leak into the custom-agent venues (their semantics are the owner's per-agent grant).
    for (const mode of ['cron_headless', 'untrusted_trigger'] as const) {
      resetRuntimeToolClasses()
      const domain = mockDomain(() => okEnvelope({}))
      const tools = createConnectorTools(domain, [], new ApprovalGuard(), MANIFEST, {
        contextMode: mode,
        connectorGrants: { notion: 'read' },
        agentId: 'cust_a'
      })
      expect(Object.keys(tools).sort(), mode).toEqual([
        'mcp__notion__notion_fetch',
        'mcp__notion__notion_read_destr',
        'mcp__notion__notion_search_ask'
      ])
    }
  })

  test('matterVenueAdmitsEntry — the shared predicate truth table', () => {
    expect(matterVenueAdmitsEntry(entry())).toBe(true)
    expect(matterVenueAdmitsEntry(entry({ mode: 'ask' }))).toBe(false)
    expect(matterVenueAdmitsEntry(entry({ mode: 'off' }))).toBe(false)
    expect(matterVenueAdmitsEntry(entry({ mode: 'enabled' }))).toBe(false) // junk tier
    expect(matterVenueAdmitsEntry(entry({ destructive: true }))).toBe(false)
    expect(matterVenueAdmitsEntry(entry({ orphan: true }))).toBe(false)
    expect(matterVenueAdmitsEntry(entry({ crudType: 'write' }))).toBe(false)
    expect(matterVenueAdmitsEntry(entry({ crudType: 'update' }))).toBe(false)
    expect(matterVenueAdmitsEntry(entry({ crudType: 'delete' }))).toBe(false) // legacy value
  })
})

// ── 5. the load seam (manual chat, or a granted headless run) ──────────────────

describe('shouldLoadConnectorTools — the ONE seam', () => {
  test('owner-present shapes: flag on + manual_chat/im_chat + no agentRunContext', () => {
    expect(shouldLoadConnectorTools(true, 'manual_chat', false)).toBe(true)
    // stage 2 PR-1 (08-04 拍板「全开放」) — im_chat loads connectors like manual.
    expect(shouldLoadConnectorTools(true, 'im_chat', false)).toBe(true)
    // flag off → never
    expect(shouldLoadConnectorTools(false, 'manual_chat', false)).toBe(false)
    expect(shouldLoadConnectorTools(false, 'im_chat', false)).toBe(false)
    // unknown modes → never
    expect(shouldLoadConnectorTools(true, undefined, false)).toBe(false)
    // an owner-present-looking run that carries an agentRunContext → never (stray context)
    expect(shouldLoadConnectorTools(true, 'manual_chat', true)).toBe(false)
    expect(shouldLoadConnectorTools(true, 'im_chat', true)).toBe(false)
  })

  test('headless shape (PR3; matter_followup joined by the 0812 owner拍板): flag on + headless mode + agentRunContext + NON-EMPTY parsed grants', () => {
    for (const mode of ['untrusted_trigger', 'cron_headless', 'matter_followup'] as const) {
      expect(shouldLoadConnectorTools(true, mode, true, { notion: 'read' })).toBe(true)
      expect(shouldLoadConnectorTools(true, mode, true, { notion: 'write' })).toBe(true)
      // no grants / empty / junk-only grants → zero calls (the PR2 headless behaviour)
      expect(shouldLoadConnectorTools(true, mode, true, undefined)).toBe(false)
      expect(shouldLoadConnectorTools(true, mode, true, {})).toBe(false)
      expect(shouldLoadConnectorTools(true, mode, true, { notion: 'delete' })).toBe(false)
      expect(shouldLoadConnectorTools(true, mode, true, { notion: 'yes' })).toBe(false)
      expect(shouldLoadConnectorTools(true, mode, true, { '': 'write' })).toBe(false)
      // grants without an agentRunContext are incoherent → never
      expect(shouldLoadConnectorTools(true, mode, false, { notion: 'read' })).toBe(false)
      // flag off beats everything
      expect(shouldLoadConnectorTools(false, mode, true, { notion: 'update' })).toBe(false)
    }
    // im_chat + a stray agentRunContext: still refused — the im shape is owner-present (no
    // context), and grants can never turn a strayed shape into a load (stage 2 PR-1 keeps this).
    expect(shouldLoadConnectorTools(true, 'im_chat', true, { notion: 'update' })).toBe(false)
  })
})

// ── 6. execution: fence + truncation + approval registration ───────────────────

describe('connector tool execution', () => {
  test('read tool: silent execute, UNTRUSTED_MCP_TOOL fence + truncated surfaced + audit entry', async () => {
    const collector: GatewayToolAuditCollector = []
    const tools = build([entry()], { contextMode: 'manual_chat' }, collector)
    const out = (await runTool(tools.mcp__notion__notion_fetch, { id: 'p1' })) as {
      content: string
      truncated: boolean
      is_error: boolean
    }
    expect(out.content).toContain('UNTRUSTED_MCP_TOOL_START')
    expect(out.content).toContain('PAGE CONTENT')
    expect(out.content).toContain('UNTRUSTED_MCP_TOOL_END')
    expect(out.truncated).toBe(true)
    expect(out.is_error).toBe(false)
    expect(collector).toHaveLength(1)
    expect(collector[0].toolName).toBe('mcp__notion__notion_fetch')
    expect(collector[0].status).toBe('ok')
    // silent read — no approval tier on the audit entry
    expect(collector[0].confirmationTier).toBeUndefined()
  })

  // 08-05 拍板改判 (master-plan WP-10, task 08-05-p1) — the old「manual write 恒 HITL」pin is
  // now the per-tool 'ask' tier; the 'auto' tier is the owner's per-tool 免卡 opt-in.
  test('ask-tier write tool: needsApproval registers the guard record (edit tier); execute without approval rejects', async () => {
    const collector: GatewayToolAuditCollector = []
    const guard = new ApprovalGuard()
    const domain = mockDomain(() => okEnvelope({}))
    const tools = createConnectorTools(
      domain,
      collector,
      guard,
      [
        entry({ toolName: 'notion-update-page', crudType: 'write', destructive: true, mode: 'ask' })
      ],
      { contextMode: 'manual_chat' }
    )
    const tool = tools.mcp__notion__notion_update_page
    expect(tool).toBeDefined()
    const needs = tool.needsApproval as (i: unknown, o: unknown) => boolean | Promise<boolean>
    // 'ask' tier asks in manual under the default approval mode (the pre-08-05 behaviour).
    await expect(
      Promise.resolve(needs({ page: 'x' }, { toolCallId: 'tc-w1', messages: [] }))
    ).resolves.toBe(true)
    expect(guard.peek('tc-w1')?.risk).toBe('edit')
    // execute for an UNKNOWN toolCallId (never registered/approved) → guard rejection, no write.
    await expect(
      (tool.execute as (i: unknown, o: unknown) => Promise<unknown>)(
        { page: 'x' },
        { toolCallId: 'tc-never-registered', messages: [] }
      )
    ).rejects.toThrow()
    const err = collector.find((c) => c.status === 'error')
    expect(err?.approvalStatus).toBe('rejected')
  })

  test("auto-tier write tool (08-05 acceptance ①): manual chat executes WITHOUT a card + audits 'auto_tool_mode'", async () => {
    let invokeBody: Record<string, unknown> | null = null
    const collector: GatewayToolAuditCollector = []
    const guard = new ApprovalGuard()
    const domain = mockDomain((url, body) => {
      if (/\/invoke$/.test(url)) {
        invokeBody = body ? (JSON.parse(body) as Record<string, unknown>) : null
        return okEnvelope({ content: 'UPDATED', is_error: false, truncated: false })
      }
      return okEnvelope({})
    })
    const tools = createConnectorTools(
      domain,
      collector,
      guard,
      [entry({ toolName: 'notion-update-page', crudType: 'write', mode: 'auto' })],
      { contextMode: 'manual_chat' }
    )
    const tool = tools.mcp__notion__notion_update_page
    expect(tool).toBeDefined()
    const needs = tool.needsApproval as (i: unknown, o: unknown) => boolean | Promise<boolean>
    // policyEvaluate auto_allow → no card…
    await expect(
      Promise.resolve(needs({ page: 'x' }, { toolCallId: 'tc-a1', messages: [] }))
    ).resolves.toBe(false)
    // …but the approval record IS registered (execute's guard.verify chain intact).
    expect(guard.peek('tc-a1')?.risk).toBe('edit')
    await (tool.execute as (i: unknown, o: unknown) => Promise<unknown>)(
      { page: 'x' },
      { toolCallId: 'tc-a1', messages: [] }
    )
    expect(collector).toHaveLength(1)
    expect(collector[0].status).toBe('ok')
    // distinct audit vocabulary: tier-source, NOT the headless grant 'auto_whitelist'.
    expect(collector[0].approvalStatus).toBe('auto_tool_mode')
    expect(collector[0].whitelistRuleId).toBeNull()
    expect(invokeBody).toMatchObject({ caller: { context_mode: 'manual_chat' } })
    // the description says so (a model told "always asks" would wait for a card that never comes)
    const desc = String(tool.description)
    expect(desc).not.toContain('always asks')
    expect(desc).toContain('without an approval card')
  })

  test('write tool description carries the contract surface (Q9=A): per-tier approval + fence + destructive', () => {
    const tools = build([
      entry({ toolName: 'notion-update-page', crudType: 'write', destructive: true, mode: 'ask' }),
      entry({ toolName: 'notion-create-pages', crudType: 'write', mode: 'auto' })
    ])
    const ask = String(tools.mcp__notion__notion_update_page.description)
    expect(ask).toContain('UNTRUSTED_MCP_TOOL')
    expect(ask).toContain('DESTRUCTIVE')
    expect(ask).toContain('always asks')
    const auto = String(tools.mcp__notion__notion_create_pages.description)
    expect(auto).toContain('UNTRUSTED_MCP_TOOL')
    expect(auto).not.toContain('always asks')
    expect(auto).toContain("The owner set this tool to 'auto'")
  })

  test('ask-tier READ tool (owner-present): registers approval-gated — the owner demoted a read to「要问我」', async () => {
    const guard = new ApprovalGuard()
    const domain = mockDomain(() => okEnvelope({}))
    const tools = createConnectorTools(domain, [], guard, [entry({ mode: 'ask' })], {
      contextMode: 'manual_chat'
    })
    const tool = tools.mcp__notion__notion_fetch
    expect(tool).toBeDefined()
    // its policy class stays 'read' (matrix row untouched)…
    expect(classOfTool('mcp__notion__notion_fetch')).toBe('read')
    // …but the call now pauses on the card (needsApproval true + guard record).
    const needs = tool.needsApproval as (i: unknown, o: unknown) => boolean | Promise<boolean>
    await expect(
      Promise.resolve(needs({ id: 'p' }, { toolCallId: 'tc-r1', messages: [] }))
    ).resolves.toBe(true)
    expect(guard.peek('tc-r1')?.risk).toBe('edit')
    expect(String(tool.description)).toContain('always asks')
    // headless: the SAME ask-tier read stays a silent read (tiers are meaningless headless).
    resetRuntimeToolClasses()
    const headless = createConnectorTools(
      domain,
      [],
      new ApprovalGuard(),
      [entry({ mode: 'ask' })],
      {
        contextMode: 'cron_headless',
        connectorGrants: { notion: 'read' },
        agentId: 'dms'
      }
    )
    expect(headless.mcp__notion__notion_fetch).toBeDefined()
    expect(headless.mcp__notion__notion_fetch.needsApproval).toBeUndefined()
  })

  // Stage 2 PR-4 (task 08-01 messenger) — the manifest's `destructive` must also reach the RUNTIME
  // registry, not just the prose description. That registry is the ONLY place the approval stash
  // can read it from (the manifest lives in the Electron lifecycle's TTL cache, unreachable from
  // AiGatewayConfig), and the stash is how an out-of-app card (Feishu) learns to draw the red
  // warning. Asserting the description alone would leave that link untested.
  test('destructive reaches the runtime registry (the approval stash reads it from there)', () => {
    build([
      entry({ toolName: 'notion-update-page', crudType: 'write', destructive: true }),
      entry({ toolName: 'notion-fetch', crudType: 'read', destructive: false })
    ])
    expect(isRuntimeToolDestructive('mcp__notion__notion_update_page')).toBe(true)
    expect(isRuntimeToolDestructive('mcp__notion__notion_fetch')).toBe(false)
    // unknown name → false (fail-quiet: never fabricate a warning for a tool we know nothing about)
    expect(isRuntimeToolDestructive('email_draft_reply')).toBe(false)
  })

  test('manual invoke carries the caller annotation (context_mode only, no agent_id)', async () => {
    let invokeBody: Record<string, unknown> | null = null
    const domain = mockDomain((url, body) => {
      if (/\/invoke$/.test(url)) {
        invokeBody = body ? (JSON.parse(body) as Record<string, unknown>) : null
        return okEnvelope({ content: 'ok', is_error: false, truncated: false })
      }
      return okEnvelope({})
    })
    const tools = createConnectorTools(domain, [], new ApprovalGuard(), [entry()], {
      contextMode: 'manual_chat'
    })
    await runTool(tools.mcp__notion__notion_fetch, { id: 'p1' })
    expect(invokeBody).toMatchObject({
      arguments: { id: 'p1' },
      caller: { context_mode: 'manual_chat' }
    })
    expect((invokeBody!.caller as Record<string, unknown>).agent_id).toBeUndefined()
  })

  // ── Stage 2 PR-1 — im_chat semantics (owner-present; 08-05 场地二: writes follow the per-tool
  //    tier — ask 走飞书卡链, auto 免卡) ──────────

  test('im_chat ASK-tier write tool: needsApproval TRUE (the Feishu card chain) + caller carries im_chat', async () => {
    let invokeBody: Record<string, unknown> | null = null
    const guard = new ApprovalGuard()
    const domain = mockDomain((url, body) => {
      if (/\/invoke$/.test(url)) {
        invokeBody = body ? (JSON.parse(body) as Record<string, unknown>) : null
        return okEnvelope({ content: 'ok', is_error: false, truncated: false })
      }
      return okEnvelope({})
    })
    const tools = createConnectorTools(
      domain,
      [],
      guard,
      [
        entry(),
        entry({
          toolName: 'notion-update-page',
          crudType: 'write',
          destructive: true,
          mode: 'ask'
        })
      ],
      { contextMode: 'im_chat' }
    )
    // Write on 'ask': registered + the approval card (delivered over the PR-3 Feishu button
    // chain — needsApproval true is what routes into it). The headless pre-granted wording must
    // NEVER appear on an im tool.
    const write = tools.mcp__notion__notion_update_page
    expect(write).toBeDefined()
    const needs = write.needsApproval as (i: unknown, o: unknown) => boolean | Promise<boolean>
    await expect(
      Promise.resolve(needs({ page: 'x' }, { toolCallId: 'tc-im1', messages: [] }))
    ).resolves.toBe(true)
    expect(guard.peek('tc-im1')?.risk).toBe('edit')
    expect(String(write.description)).toContain('always asks')
    expect(String(write.description)).not.toContain('pre-granted')
    expect(String(write.description)).toContain('DESTRUCTIVE') // red-warning fact survives im
    // Read: silent execute; the invoke wire carries the im caller annotation (no agent_id).
    const out = (await runTool(tools.mcp__notion__notion_fetch, { id: 'p1' })) as {
      content: string
    }
    expect(out.content).toContain('UNTRUSTED_MCP_TOOL_START')
    expect(invokeBody).toMatchObject({ caller: { context_mode: 'im_chat' } })
    expect((invokeBody!.caller as Record<string, unknown>).agent_id).toBeUndefined()
  })

  test("im_chat AUTO-tier write tool (08-05 场地二): executes card-free + audits 'auto_tool_mode'", async () => {
    let invokeBody: Record<string, unknown> | null = null
    const collector: GatewayToolAuditCollector = []
    const guard = new ApprovalGuard()
    const domain = mockDomain((url, body) => {
      if (/\/invoke$/.test(url)) {
        invokeBody = body ? (JSON.parse(body) as Record<string, unknown>) : null
        return okEnvelope({ content: 'ok', is_error: false, truncated: false })
      }
      return okEnvelope({})
    })
    const tools = createConnectorTools(
      domain,
      collector,
      guard,
      [entry({ toolName: 'notion-update-page', crudType: 'write', mode: 'auto' })],
      { contextMode: 'im_chat' }
    )
    const tool = tools.mcp__notion__notion_update_page
    expect(tool).toBeDefined()
    const needs = tool.needsApproval as (i: unknown, o: unknown) => boolean | Promise<boolean>
    await expect(
      Promise.resolve(needs({ page: 'x' }, { toolCallId: 'tc-im2', messages: [] }))
    ).resolves.toBe(false)
    await (tool.execute as (i: unknown, o: unknown) => Promise<unknown>)(
      { page: 'x' },
      { toolCallId: 'tc-im2', messages: [] }
    )
    expect(collector[0].approvalStatus).toBe('auto_tool_mode')
    expect(invokeBody).toMatchObject({ caller: { context_mode: 'im_chat' } })
  })

  // ── PR3 — headless 免卡 semantics (mirror of grant_web 'open': grant-level auto_allow) ──────

  test('headless granted write tool: needsApproval resolves FALSE (no card) + audit auto_whitelist + rule_id NULL + caller carries mode/agent_id', async () => {
    let invokeBody: Record<string, unknown> | null = null
    const collector: GatewayToolAuditCollector = []
    const guard = new ApprovalGuard()
    const domain = mockDomain((url, body) => {
      if (/\/invoke$/.test(url)) {
        invokeBody = body ? (JSON.parse(body) as Record<string, unknown>) : null
        return okEnvelope({ content: 'UPDATED', is_error: false, truncated: false })
      }
      return okEnvelope({})
    })
    const tools = createConnectorTools(
      domain,
      collector,
      guard,
      [entry({ toolName: 'notion-update-page', crudType: 'write' })],
      { contextMode: 'cron_headless', connectorGrants: { notion: 'write' }, agentId: 'dms' }
    )
    const tool = tools.mcp__notion__notion_update_page
    expect(tool).toBeDefined()
    const needs = tool.needsApproval as (i: unknown, o: unknown) => boolean | Promise<boolean>
    // grant 内免卡: the grant-level verdict resolves auto_allow → no card…
    await expect(
      Promise.resolve(needs({ page: 'x' }, { toolCallId: 'tc-h1', messages: [] }))
    ).resolves.toBe(false)
    // …but the approval record IS registered (execute's guard.verify still runs).
    expect(guard.peek('tc-h1')?.risk).toBe('edit')
    await (tool.execute as (i: unknown, o: unknown) => Promise<unknown>)(
      { page: 'x' },
      { toolCallId: 'tc-h1', messages: [] }
    )
    expect(collector).toHaveLength(1)
    expect(collector[0].status).toBe('ok')
    expect(collector[0].approvalStatus).toBe('auto_whitelist')
    expect(collector[0].whitelistRuleId).toBeNull() // grant-source, distinct from a rule id
    // the invoke wire carries the headless caller annotation
    expect(invokeBody).toMatchObject({
      caller: { context_mode: 'cron_headless', agent_id: 'dms' }
    })
    // and the description no longer promises a card that will never come (Q9=A product surface)
    expect(String(tool.description)).not.toContain('always asks')
    expect(String(tool.description)).toContain('pre-granted')
  })

  test('headless: per-tool ask/auto are MEANINGLESS — an ask-tier write within the grant still executes 免卡', async () => {
    // 08-05 语义钉住: tiers only shape owner-present approval. Headless authorization is the
    // per-agent grant (owner's explicit opt-in), and a headless run has no card host on this
    // path — 'ask' must neither strand the run nor be silently stripped.
    const collector: GatewayToolAuditCollector = []
    const guard = new ApprovalGuard()
    const domain = mockDomain((url) =>
      /\/invoke$/.test(url)
        ? okEnvelope({ content: 'ok', is_error: false, truncated: false })
        : okEnvelope({})
    )
    const tools = createConnectorTools(
      domain,
      collector,
      guard,
      [entry({ toolName: 'notion-update-page', crudType: 'write', mode: 'ask' })],
      { contextMode: 'cron_headless', connectorGrants: { notion: 'write' }, agentId: 'dms' }
    )
    const tool = tools.mcp__notion__notion_update_page
    expect(tool).toBeDefined()
    const needs = tool.needsApproval as (i: unknown, o: unknown) => boolean | Promise<boolean>
    await expect(
      Promise.resolve(needs({ page: 'x' }, { toolCallId: 'tc-h2', messages: [] }))
    ).resolves.toBe(false)
    await (tool.execute as (i: unknown, o: unknown) => Promise<unknown>)(
      { page: 'x' },
      { toolCallId: 'tc-h2', messages: [] }
    )
    expect(collector[0].approvalStatus).toBe('auto_whitelist') // grant-source, not tier-source
  })

  test('headless granted read tool executes silently and the manual ASK-tier write still asks (parity)', async () => {
    const collector: GatewayToolAuditCollector = []
    const domain = mockDomain((url) =>
      /\/invoke$/.test(url)
        ? okEnvelope({ content: 'PAGE', is_error: false, truncated: false })
        : okEnvelope({})
    )
    const headless = createConnectorTools(domain, collector, new ApprovalGuard(), [entry()], {
      contextMode: 'untrusted_trigger',
      connectorGrants: { notion: 'read' },
      agentId: 'dms'
    })
    const out = (await runTool(headless.mcp__notion__notion_fetch, { id: 'p' })) as {
      content: string
    }
    expect(out.content).toContain('UNTRUSTED_MCP_TOOL_START')
    // ask-tier manual write built in the SAME process still asks (the grant path never
    // leaks into manual assemblies).
    resetRuntimeToolClasses()
    const manual = createConnectorTools(
      domain,
      [],
      new ApprovalGuard(),
      [entry({ toolName: 'notion-update-page', crudType: 'write', mode: 'ask' })],
      { contextMode: 'manual_chat' }
    )
    const needs = manual.mcp__notion__notion_update_page.needsApproval as (
      i: unknown,
      o: unknown
    ) => boolean | Promise<boolean>
    await expect(
      Promise.resolve(needs({ p: 1 }, { toolCallId: 'tc-m1', messages: [] }))
    ).resolves.toBe(true)
  })
})

// ── 7. (PR5) invoke 失败的模型可读化 ────────────────────────────────────────────

describe('connector invoke errors — readable code + actionable follow-up (PR5)', () => {
  /** One connector read tool whose /invoke leg fails with the given envelope code. */
  function failing(code: string, message = 'boom', status = 409) {
    const domain = mockDomain((url) =>
      /\/invoke$/.test(url) ? errEnvelope(code, message, status) : okEnvelope({})
    )
    return createConnectorTools(domain, [], new ApprovalGuard(), [entry()], {
      contextMode: 'manual_chat'
    }).mcp__notion__notion_fetch
  }

  async function messageOf(code: string, message?: string): Promise<string> {
    try {
      await runTool(failing(code, message), {})
      throw new Error('expected the tool to reject')
    } catch (e) {
      return (e as Error).message
    }
  }

  // 🔴 The three codes an owner (not the model) must fix. Without the follow-up the model
  //    re-calls the same tool until the step budget runs out.
  // 🔴 08-06 — the follow-up must name the surface that can actually FIX it. The editable
  //    surface moved to the standalone Connectors console; Settings → AI is now a signpost
  //    card with no controls, so "go to Settings" would send the owner to a dead end and read
  //    as "the feature is broken". These two assertions are the address, not decoration.
  test('E_CONNECTOR_NOT_CONNECTED → code in the message + "connect it in Connectors" follow-up', async () => {
    const m = await messageOf('E_CONNECTOR_NOT_CONNECTED', 'no credentials')
    expect(m).toContain('E_CONNECTOR_NOT_CONNECTED')
    expect(m).toContain('no credentials')
    expect(m).toContain('Connectors')
    expect(m).not.toContain('Settings')
    expect(m).toContain('Retrying will not help')
  })

  test('E_CONNECTOR_OAUTH → code in the message + "needs re-authorization" follow-up', async () => {
    const m = await messageOf('E_CONNECTOR_OAUTH', 'refresh token revoked')
    expect(m).toContain('E_CONNECTOR_OAUTH')
    expect(m).toContain('refresh token revoked')
    expect(m).toContain('re-authorization')
    expect(m).toContain('Connectors')
    expect(m).not.toContain('Settings')
  })

  test('E_CONNECTOR_DISABLED → code in the message + "turned off on this machine" follow-up', async () => {
    const m = await messageOf('E_CONNECTOR_DISABLED', 'flag off')
    expect(m).toContain('E_CONNECTOR_DISABLED')
    expect(m).toContain('turned off')
    // 🔴 这一条**故意不说 Settings** —— MCP connector 总闸是 env flag，设置页里没有这个开关。
    // 指一个不存在的按钮比不指更糟（模型会照着编一句用户照做不了的话）。
    expect(m).toContain('enable them')
    expect(m).not.toContain('Settings')
  })

  test('every failure names the connector; an unlisted code still carries its code (no invented advice)', async () => {
    const m = await messageOf('E_UPSTREAM', 'remote 502')
    expect(m).toContain('E_UPSTREAM')
    expect(m).toContain('remote 502')
    expect(m).toContain('Notion')
    // No hint is fabricated for a code we have no owner action for.
    expect(m).not.toContain('Settings')
  })

  test('the audit entry keeps the structured code (the wrapper still normalizes it)', async () => {
    const collector: GatewayToolAuditCollector = []
    const domain = mockDomain((url) =>
      /\/invoke$/.test(url) ? errEnvelope('E_CONNECTOR_OAUTH', 'revoked', 401) : okEnvelope({})
    )
    const tools = createConnectorTools(domain, collector, new ApprovalGuard(), [entry()], {
      contextMode: 'manual_chat'
    })
    await expect(runTool(tools.mcp__notion__notion_fetch, {})).rejects.toThrow()
    expect(collector).toHaveLength(1)
    expect(collector[0].status).toBe('error')
    expect(collector[0].outputJson).toContain('E_CONNECTOR_OAUTH')
  })

  test('the success path is untouched (fence + truncated still surfaced)', async () => {
    const tools = build([entry()])
    const out = (await runTool(tools.mcp__notion__notion_fetch, { id: 'p1' })) as {
      content: string
      truncated: boolean
    }
    expect(out.content).toContain('UNTRUSTED_MCP_TOOL_START')
    expect(out.truncated).toBe(true)
  })
})

// ── 8. (D1) description truncation — sentence boundary, cap 700 → 1000 ─────────

describe('description truncation (D1) — sentence boundary + raised cap', () => {
  test('truncateAtSentence: under the cap → untouched', () => {
    expect(truncateAtSentence('short. text', 1000)).toBe('short. text')
  })

  test('over the cap → cut at the LAST sentence boundary inside the cap (no half-words)', () => {
    const first = 'First sentence about pages.'
    const second = ' Make separate calls when you need more than one page and never batch them all.'
    const s = first + second.repeat(40) // way past 1000
    const out = truncateAtSentence(s, 1000)
    expect(out.length).toBeLessThanOrEqual(1000)
    expect(out.endsWith('.')).toBe(true) // ends ON a boundary, not mid-word
    expect(out.startsWith(first)).toBe(true)
  })

  test('CJK 「。」 and newline count as boundaries too', () => {
    const cjk = '第一句。'.repeat(300) // multi-byte-safe: pure 。-terminated sentences
    const outCjk = truncateAtSentence(cjk, 1000)
    expect(outCjk.endsWith('。')).toBe(true)
    expect(outCjk.length).toBeLessThanOrEqual(1000)
    const nl = 'line of doc text\n'.repeat(200)
    const outNl = truncateAtSentence(nl, 1000)
    expect(outNl.endsWith('line of doc text')).toBe(true) // trailing \n boundary then trimEnd
  })

  test('no boundary at all → hard cut + ellipsis (the old behaviour)', () => {
    const out = truncateAtSentence('z'.repeat(1500), 1000)
    expect(out).toBe('z'.repeat(1000) + '…')
  })

  test('cap raised 700 → 1000: a 900-char remote description now survives whole', () => {
    // Under the old 700 cap this was cut mid-word ("Make separ" dogfood症状); at 1000 it fits.
    const desc = 'x'.repeat(900)
    const tools = build([entry({ description: desc })])
    expect(String(tools.mcp__notion__notion_fetch.description)).toContain(desc)
  })

  test('the code-owned identification suffix stays COMPLETE after a truncated remote half', () => {
    const desc = 'A sentence that ends. ' + 'w'.repeat(2000)
    const tools = build([entry({ description: desc })])
    const d = String(tools.mcp__notion__notion_fetch.description)
    // truncated remote half ends at the boundary…
    expect(d).toContain('A sentence that ends.')
    expect(d).not.toContain('w'.repeat(1100))
    // …and the full suffix + fence contract are appended intact afterwards.
    expect(d).toContain("[External 'Notion' service tool via MCP connector 'notion'")
    expect(d).toContain('UNTRUSTED_MCP_TOOL')
  })
})

// ── 9. (D1) connector catalog — projection + per-run narrowing ─────────────────

describe('projectConnectorCatalog — same admission rules as registration', () => {
  test('groups admitted tools per connector with per-crud counts; skips exactly what registration skips', () => {
    const catalog = projectConnectorCatalog([
      entry(), // read
      entry({ toolName: 'notion-create-pages', crudType: 'write' }),
      entry({ toolName: 'notion-move-pages', crudType: 'update' }),
      entry({ toolName: 'notion-stale-delete', crudType: 'delete' }), // legacy → skipped
      entry({ toolName: 'notion-purge', crudType: 'purge' }), // unknown → skipped
      entry({ toolName: 'off-tier', mode: 'off' }), // skipped (08-05 tier)
      entry({ toolName: 'junk-mode', mode: 'enabled' }), // skipped (unknown tier, fail-closed)
      entry({ toolName: 'orphan', orphan: true }), // skipped
      entry({ toolName: '★★★' }), // unrepresentable name → skipped
      entry({ toolName: 'notion_fetch' }), // duplicate slug of entry() → skipped
      entry({ connectorId: 'atlassian', connectorName: 'Jira', toolName: 'jira-get-issue' })
    ])
    expect(catalog).toEqual([
      {
        connectorId: 'notion',
        displayName: 'Notion',
        readToolCount: 1,
        writeToolCount: 1,
        updateToolCount: 1,
        // 0813 batch P — the matter venue's narrower read count (auto + non-destructive).
        matterReadToolCount: 1
      },
      {
        connectorId: 'atlassian',
        displayName: 'Jira',
        readToolCount: 1,
        writeToolCount: 0,
        updateToolCount: 0,
        matterReadToolCount: 1
      }
    ])
  })

  test('matterReadToolCount counts ONLY auto-tier non-destructive reads (ask/destructive stay in readToolCount but out of the matter count)', () => {
    const catalog = projectConnectorCatalog([
      entry(), // read + auto + non-destructive → both counts
      entry({ toolName: 'notion-search-ask', mode: 'ask' }), // read count only (ask ≙ 不注册 in the matter venue)
      entry({ toolName: 'notion-read-destr', destructive: true }) // read count only (hand-edited row shape)
    ])
    expect(catalog).toEqual([
      {
        connectorId: 'notion',
        displayName: 'Notion',
        readToolCount: 3,
        writeToolCount: 0,
        updateToolCount: 0,
        matterReadToolCount: 1
      }
    ])
  })

  test('null / empty / nothing-admitted manifests → null (caller omits the block)', () => {
    expect(projectConnectorCatalog(null)).toBeNull()
    expect(projectConnectorCatalog([])).toBeNull()
    expect(projectConnectorCatalog([entry({ mode: 'off' })])).toBeNull()
  })
})

describe('connectorCatalogForRun — the prompt can never advertise wider than the ToolSet', () => {
  const CATALOG: ConnectorCatalogEntry[] = [
    {
      connectorId: 'notion',
      displayName: 'Notion',
      readToolCount: 2,
      writeToolCount: 1,
      updateToolCount: 1,
      // 0813 batch P — one of the two reads is ask-tier/destructive, so the matter venue sees 1.
      matterReadToolCount: 1
    },
    {
      connectorId: 'atlassian',
      displayName: 'Jira',
      readToolCount: 0,
      writeToolCount: 1,
      updateToolCount: 0,
      matterReadToolCount: 0
    }
  ]

  test('owner-present venues (no agentRunContext) → the full catalog (manual + im_chat)', () => {
    expect(connectorCatalogForRun(CATALOG, 'manual_chat', false)).toEqual(CATALOG)
    // stage 2 PR-1 — im_chat registers every admitted tool like manual, so the prompt catalog is
    // the full one too (the "never advertise wider than the ToolSet" parity holds, pinned below).
    expect(connectorCatalogForRun(CATALOG, 'im_chat', false)).toEqual(CATALOG)
  })

  test('seam-refused shapes → null (owner-present+context stray / no grants / junk grants)', () => {
    expect(connectorCatalogForRun(CATALOG, 'manual_chat', true)).toBeNull()
    expect(connectorCatalogForRun(CATALOG, 'im_chat', true, { notion: 'update' })).toBeNull()
    expect(connectorCatalogForRun(CATALOG, 'cron_headless', true)).toBeNull()
    expect(connectorCatalogForRun(CATALOG, 'cron_headless', true, { notion: 'yes' })).toBeNull()
    expect(connectorCatalogForRun(CATALOG, undefined, false)).toBeNull()
    expect(connectorCatalogForRun(null, 'manual_chat', false)).toBeNull()
  })

  test('headless: only granted connectors survive, writes zeroed above the ceiling', () => {
    expect(connectorCatalogForRun(CATALOG, 'cron_headless', true, { notion: 'read' })).toEqual([
      {
        connectorId: 'notion',
        displayName: 'Notion',
        readToolCount: 2,
        writeToolCount: 0,
        updateToolCount: 0,
        matterReadToolCount: 1
      }
    ])
    expect(connectorCatalogForRun(CATALOG, 'untrusted_trigger', true, { notion: 'write' })).toEqual(
      [
        {
          connectorId: 'notion',
          displayName: 'Notion',
          readToolCount: 2,
          writeToolCount: 1,
          updateToolCount: 0,
          matterReadToolCount: 1
        }
      ]
    )
    expect(connectorCatalogForRun(CATALOG, 'cron_headless', true, { notion: 'update' })).toEqual([
      {
        connectorId: 'notion',
        displayName: 'Notion',
        readToolCount: 2,
        writeToolCount: 1,
        updateToolCount: 1,
        matterReadToolCount: 1
      }
    ])
  })

  test('matter_followup (0813 batch P): the advertised reads are the NARROWER matter count; writes always zero', () => {
    // The venue registers only auto-tier non-destructive reads (matterVenueAdmitsEntry), so the
    // prompt catalog must advertise matterReadToolCount — advertising the wider readToolCount
    // would break "never advertise wider than the ToolSet" for the ask/destructive reads.
    expect(connectorCatalogForRun(CATALOG, 'matter_followup', true, { notion: 'read' })).toEqual([
      {
        connectorId: 'notion',
        displayName: 'Notion',
        readToolCount: 1,
        writeToolCount: 0,
        updateToolCount: 0,
        matterReadToolCount: 1
      }
    ])
    // a tampered write-capable ceiling widens nothing — the venue branch never reads the rank
    expect(connectorCatalogForRun(CATALOG, 'matter_followup', true, { notion: 'update' })).toEqual([
      {
        connectorId: 'notion',
        displayName: 'Notion',
        readToolCount: 1,
        writeToolCount: 0,
        updateToolCount: 0,
        matterReadToolCount: 1
      }
    ])
    // a granted connector with ZERO matter-admissible reads drops off entirely (atlassian)
    expect(
      connectorCatalogForRun(CATALOG, 'matter_followup', true, { atlassian: 'read' })
    ).toBeNull()
    // absent matterReadToolCount (a hand-built row) fail-closes to 0 → dropped, never widened
    const legacyRow = [
      { connectorId: 'notion', displayName: 'Notion', readToolCount: 2, writeToolCount: 0, updateToolCount: 0 }
    ]
    expect(connectorCatalogForRun(legacyRow, 'matter_followup', true, { notion: 'read' })).toBeNull()
    expect(connectorCatalogForRun(CATALOG, 'matter_followup', true)).toBeNull() // no grants → null
  })

  test('a granted connector narrowed to ZERO tools drops off the catalog entirely', () => {
    // atlassian has no read tools; a read ceiling zeroes its writes → 0 tools → no row (the
    // block must not advertise "0 tools" — that IS the ToolSet truth but useless prompt weight).
    expect(connectorCatalogForRun(CATALOG, 'cron_headless', true, { atlassian: 'read' })).toBeNull()
  })

  test('PARITY: catalog counts equal the ACTUAL registered ToolSet, per run shape', () => {
    const MANIFEST = [
      entry(), // notion read
      entry({ toolName: 'notion-search' }), // notion read
      // 0813 batch P — the two reads the matter venue skips (parity must hold there too).
      entry({ toolName: 'notion-search-ask', mode: 'ask' }),
      entry({ toolName: 'notion-read-destr', destructive: true }),
      entry({ toolName: 'notion-create-pages', crudType: 'write' }),
      entry({ toolName: 'notion-move-pages', crudType: 'update' }),
      entry({ toolName: 'notion-stale-delete', crudType: 'delete' }),
      entry({
        connectorId: 'atlassian',
        connectorName: 'Jira',
        toolName: 'jira-update-issue',
        crudType: 'write'
      })
    ]
    const domain = mockDomain(() => okEnvelope({}))
    const shapes: Array<{
      contextMode: 'manual_chat' | 'im_chat' | 'cron_headless' | 'untrusted_trigger' | 'matter_followup'
      grants?: Record<string, 'read' | 'write' | 'update'>
    }> = [
      { contextMode: 'manual_chat' },
      // stage 2 PR-1 — im_chat is owner-present: full registration, full catalog (no grants).
      { contextMode: 'im_chat' },
      { contextMode: 'cron_headless', grants: { notion: 'read' } },
      { contextMode: 'cron_headless', grants: { notion: 'write' } },
      { contextMode: 'untrusted_trigger', grants: { notion: 'update' } },
      { contextMode: 'cron_headless', grants: { atlassian: 'update' } },
      { contextMode: 'cron_headless', grants: { notion: 'update', atlassian: 'write' } },
      // 0813 batch P — the matter venue: parity between the narrowed factory and the
      // matterReadToolCount-based catalog, incl. under a tampered write-capable ceiling.
      { contextMode: 'matter_followup', grants: { notion: 'read' } },
      { contextMode: 'matter_followup', grants: { notion: 'update', atlassian: 'write' } }
    ]
    for (const shape of shapes) {
      resetRuntimeToolClasses()
      const headless = shape.contextMode !== 'manual_chat' && shape.contextMode !== 'im_chat'
      const tools = createConnectorTools(domain, [], new ApprovalGuard(), MANIFEST, {
        contextMode: shape.contextMode,
        ...(headless ? { connectorGrants: shape.grants, agentId: 'a' } : {})
      })
      const catalog =
        connectorCatalogForRun(
          projectConnectorCatalog(MANIFEST),
          shape.contextMode,
          headless,
          shape.grants
        ) ?? []
      const advertised = catalog.reduce(
        (n, c) => n + c.readToolCount + c.writeToolCount + c.updateToolCount,
        0
      )
      expect(advertised, JSON.stringify(shape)).toBe(Object.keys(tools).length)
      // per-connector prefix parity: every advertised connector has ≥1 registered tool and
      // no registered tool belongs to an unadvertised connector.
      const prefixes = new Set(catalog.map((c) => `mcp__${c.connectorId}__`))
      for (const name of Object.keys(tools)) {
        expect(
          [...prefixes].some((p) => name.startsWith(p)),
          `${name} advertised? (${JSON.stringify(shape)})`
        ).toBe(true)
      }
    }
  })
})

// ── 10. (WS-1A) multimodal ImageContent → toModelOutput + audit redaction + replay ──────────────

const PNG_1X1_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

describe('WS-1A — multimodal ImageContent → toModelOutput + audit redaction + replay', () => {
  test('text-only invoke output omits empty images field and toModelOutput emits json', async () => {
    const collector: GatewayToolAuditCollector = []
    const domain = mockDomain((url) =>
      /\/invoke$/.test(url)
        ? okEnvelope({
            connector_id: 'notion',
            tool_name: 'notion-fetch',
            content: 'PLAIN TEXT',
            images: [],
            is_error: false,
            truncated: false,
            elapsed_ms: 4
          })
        : okEnvelope({})
    )
    const tools = createConnectorTools(domain, collector, new ApprovalGuard(), [entry()], {
      contextMode: 'manual_chat'
    })
    const tool = tools.mcp__notion__notion_fetch
    const out = (await runTool(tool, { id: 'p1' })) as Record<string, unknown>
    expect(out.images).toBeUndefined()
    expect(collector[0]?.outputJson).not.toContain('"images"')

    const modelOut = await tool.toModelOutput!({ toolCallId: 'tc-1', input: { id: 'p1' }, output: out })
    expect(modelOut).toEqual({
      type: 'json',
      value: {
        connector: 'notion',
        tool: 'notion-fetch',
        content: out.content,
        is_error: false,
        truncated: false
      }
    })
  })

  test('image-bearing read + write tools emit AI SDK v7 content+file parts while redacting audit collector', async () => {
    const expectedBytes = Buffer.byteLength(PNG_1X1_B64, 'base64')
    const collector: GatewayToolAuditCollector = []
    const guard = new ApprovalGuard()
    const domain = mockDomain((url) =>
      /\/invoke$/.test(url)
        ? okEnvelope({
            connector_id: 'browser_use',
            tool_name: 'browser_take_screenshot',
            content: 'Captured viewport',
            images: [{ media_type: 'image/png', data: PNG_1X1_B64 }],
            is_error: false,
            truncated: false,
            elapsed_ms: 12
          })
        : okEnvelope({})
    )
    const tools = createConnectorTools(
      domain,
      collector,
      guard,
      [
        entry({
          connectorId: 'browser_use',
          connectorName: 'Browser Use',
          toolName: 'browser_take_screenshot',
          crudType: 'read',
          mode: 'auto'
        }),
        entry({
          connectorId: 'browser_use',
          connectorName: 'Browser Use',
          toolName: 'browser_click',
          crudType: 'write',
          mode: 'auto'
        })
      ],
      { contextMode: 'manual_chat' }
    )

    // 1. Read tool
    const readTool = tools.mcp__browser_use__browser_take_screenshot
    const readOut = (await runTool(readTool, {})) as {
      content: string
      images?: Array<{ media_type: string; data: string }>
    }
    // Live execute output retains full base64 for same-turn toModelOutput
    expect(readOut.images).toEqual([{ media_type: 'image/png', data: PNG_1X1_B64 }])
    // Audit collector redacts base64 blob into compact metadata
    expect(collector[0]?.outputJson).not.toContain(PNG_1X1_B64)
    expect(JSON.parse(collector[0]!.outputJson)).toMatchObject({
      connector: 'browser_use',
      tool: 'browser_take_screenshot',
      images: [{ media_type: 'image/png', byte_length: expectedBytes, omitted: true }]
    })

    const readModelOut = await readTool.toModelOutput!({
      toolCallId: 'tc-r',
      input: {},
      output: readOut
    })
    expect(readModelOut).toEqual({
      type: 'content',
      value: [
        {
          type: 'text',
          text: JSON.stringify({
            connector: 'browser_use',
            tool: 'browser_take_screenshot',
            content: readOut.content,
            is_error: false,
            truncated: false
          })
        },
        {
          type: 'file',
          mediaType: 'image/png',
          data: { type: 'data', data: PNG_1X1_B64 }
        }
      ]
    })

    // 2. Write tool (auto-tier)
    const writeTool = tools.mcp__browser_use__browser_click
    const needs = writeTool.needsApproval as (i: unknown, o: unknown) => Promise<boolean> | boolean
    await expect(Promise.resolve(needs({ ref: 'b1' }, { toolCallId: 'tc-w', messages: [] }))).resolves.toBe(
      false
    )
    const writeOut = (await (writeTool.execute as (i: unknown, o: unknown) => Promise<unknown>)(
      { ref: 'b1' },
      { toolCallId: 'tc-w', messages: [] }
    )) as { images?: Array<{ media_type: string; data: string }> }
    expect(writeOut.images).toEqual([{ media_type: 'image/png', data: PNG_1X1_B64 }])
    expect(collector[1]?.outputJson).not.toContain(PNG_1X1_B64)
    expect(JSON.parse(collector[1]!.outputJson)).toMatchObject({
      images: [{ media_type: 'image/png', byte_length: expectedBytes, omitted: true }]
    })
    const writeModelOut = await writeTool.toModelOutput!({
      toolCallId: 'tc-w',
      input: { ref: 'b1' },
      output: writeOut
    })
    expect(writeModelOut.type).toBe('content')
    if (writeModelOut.type === 'content') {
      expect(writeModelOut.value[1]).toEqual({
        type: 'file',
        mediaType: 'image/png',
        data: { type: 'data', data: PNG_1X1_B64 }
      })
    }
  })

  test('redactAuditImages leaves generate_image refs (no .data) untouched', () => {
    const genOut = {
      mode: 'generate',
      model: 'openai:gpt-image-1',
      images: [{ file_id: '1-uuid.png', mime: 'image/png', width: 1024, height: 1024, url: '/x.png' }]
    }
    expect(redactAuditImages(genOut)).toBe(genOut)
  })

  test('convertToModelMessages(msgs, { tools }) and prepareChatRun replay multimodal file parts to LanguageModelV3', async () => {
    const domain = mockDomain(() => okEnvelope({}))
    const tools = createConnectorTools(
      domain,
      [],
      new ApprovalGuard(),
      [
        entry({
          connectorId: 'browser_use',
          connectorName: 'Browser Use',
          toolName: 'browser_take_screenshot',
          crudType: 'read',
          mode: 'auto'
        })
      ],
      { contextMode: 'manual_chat' }
    )

    const history = [
      {
        id: 'u1',
        role: 'user',
        parts: [{ type: 'text', text: 'Screenshot the login page' }]
      },
      {
        id: 'a1',
        role: 'assistant',
        parts: [
          {
            type: 'tool-mcp__browser_use__browser_take_screenshot',
            toolCallId: 'tc-shot-1',
            state: 'output-available',
            input: {},
            output: {
              connector: 'browser_use',
              tool: 'browser_take_screenshot',
              content: 'Captured',
              images: [{ media_type: 'image/png', data: PNG_1X1_B64 }],
              is_error: false,
              truncated: false
            }
          },
          { type: 'text', text: 'Here is the page.' }
        ]
      },
      {
        id: 'u2',
        role: 'user',
        parts: [{ type: 'text', text: 'What color is the button?' }]
      }
    ] as unknown as UIMessage[]

    // Without { tools }, convertToModelMessages falls back to raw json (regression baseline)
    const withoutTools = await convertToModelMessages(history)
    const rawToolMsg = withoutTools.find((m) => m.role === 'tool')
    expect((rawToolMsg?.content[0] as { output: { type: string } }).output.type).toBe('json')

    // With { tools }, convertToModelMessages executes toModelOutput → content + file part
    const withTools = await convertToModelMessages(history, { tools })
    const multimodalToolMsg = withTools.find((m) => m.role === 'tool')
    expect(multimodalToolMsg?.content[0]).toMatchObject({
      type: 'tool-result',
      toolCallId: 'tc-shot-1',
      toolName: 'mcp__browser_use__browser_take_screenshot',
      output: {
        type: 'content',
        value: [
          { type: 'text', text: expect.stringContaining('"content":"Captured"') },
          {
            type: 'file',
            mediaType: 'image/png',
            data: { type: 'data', data: PNG_1X1_B64 }
          }
        ]
      }
    })

    // End-to-end prepareChatRun: passes the SAME tools to convertToModelMessages and streamText
    let seenPrompt: unknown = null
    const model = new MockLanguageModelV3({
      doStream: async ({ prompt }) => {
        seenPrompt = prompt
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start' as const, warnings: [] },
              { type: 'text-start' as const, id: '0' },
              { type: 'text-delta' as const, id: '0', delta: 'Blue button.' },
              { type: 'text-end' as const, id: '0' },
              {
                type: 'finish' as const,
                finishReason: { unified: 'stop' as const, raw: undefined },
                usage: {
                  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 3, text: 3, reasoning: 0 }
                }
              }
            ]
          })
        }
      }
    })

    const prepared = await prepareChatRun(
      { messages: history },
      {
        port: 0,
        baseUrl: 'https://crs.example/api',
        apiKey: 'sk-test',
        model: 'claude-sonnet-4-6',
        createModel: () => model,
        buildTools: () => tools
      },
      new AbortController().signal,
      'manual_chat'
    )
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) throw new Error('expected ok')
    await prepared.run.result.consumeStream()

    const promptJson = JSON.stringify(seenPrompt)
    expect(promptJson).toContain('"type":"content"')
    expect(promptJson).toContain('"mediaType":"image/png"')
    expect(promptJson).toContain(PNG_1X1_B64)
  })

  test('same-turn streamText multi-step loop delivers multimodal file part from tool.execute → toModelOutput to step 2 model prompt', async () => {
    const collector: GatewayToolAuditCollector = []
    const domain = mockDomain((url) =>
      /\/invoke$/.test(url)
        ? okEnvelope({
            connector_id: 'browser_use',
            tool_name: 'browser_take_screenshot',
            content: 'Viewport captured',
            images: [{ media_type: 'image/png', data: PNG_1X1_B64 }],
            is_error: false,
            truncated: false,
            elapsed_ms: 8
          })
        : okEnvelope({})
    )
    const tools = createConnectorTools(
      domain,
      collector,
      new ApprovalGuard(),
      [
        entry({
          connectorId: 'browser_use',
          connectorName: 'Browser Use',
          toolName: 'browser_take_screenshot',
          crudType: 'read',
          mode: 'auto'
        })
      ],
      { contextMode: 'manual_chat' }
    )
    const prompts: unknown[] = []
    let call = 0
    const model = new MockLanguageModelV3({
      doStream: async ({ prompt }) => {
        prompts.push(prompt)
        call += 1
        if (call === 1) {
          return {
            stream: simulateReadableStream({
              chunks: [
                { type: 'stream-start' as const, warnings: [] },
                {
                  type: 'tool-call' as const,
                  toolCallId: 'tc-live-1',
                  toolName: 'mcp__browser_use__browser_take_screenshot',
                  input: '{}'
                },
                {
                  type: 'finish' as const,
                  finishReason: { unified: 'tool-calls' as const, raw: undefined },
                  usage: {
                    inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
                    outputTokens: { total: 5, text: 5, reasoning: 0 }
                  }
                }
              ]
            })
          }
        }
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start' as const, warnings: [] },
              { type: 'text-start' as const, id: 't1' },
              { type: 'text-delta' as const, id: 't1', delta: 'Saw screenshot.' },
              { type: 'text-end' as const, id: 't1' },
              {
                type: 'finish' as const,
                finishReason: { unified: 'stop' as const, raw: undefined },
                usage: {
                  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 4, text: 4, reasoning: 0 }
                }
              }
            ]
          })
        }
      }
    })

    const result = streamText({
      model,
      messages: [{ role: 'user', content: 'Take a screenshot and describe it' }],
      tools,
      stopWhen: stepCountIs(3)
    })
    await result.consumeStream()

    expect(prompts).toHaveLength(2)
    const step2Prompt = JSON.stringify(prompts[1])
    expect(step2Prompt).toContain('"type":"content"')
    expect(step2Prompt).toContain('"mediaType":"image/png"')
    expect(step2Prompt).toContain(PNG_1X1_B64)
    expect(collector[0]?.outputJson).not.toContain(PNG_1X1_B64)
  })

  test('prunePersistedToolImages & makePersistOnFinish cap retained tool screenshots in ui_message_json', async () => {
    const makeShotPart = (id: string) => ({
      type: 'tool-mcp__browser_use__browser_take_screenshot',
      toolCallId: id,
      state: 'output-available',
      input: {},
      output: {
        connector: 'browser_use',
        tool: 'browser_take_screenshot',
        content: `shot ${id}`,
        images: [{ media_type: 'image/png', data: PNG_1X1_B64 }],
        is_error: false,
        truncated: false
      }
    })
    const twoShots = {
      id: 'a-two',
      role: 'assistant',
      parts: [makeShotPart('s1'), makeShotPart('s2')]
    } as never
    expect(prunePersistedToolImages(twoShots)).toBe(twoShots)

    const threeShots = {
      id: 'a-three',
      role: 'assistant',
      parts: [makeShotPart('s1'), makeShotPart('s2'), makeShotPart('s3'), { type: 'text', text: 'done' }]
    } as never

    const persisted: Array<{ responseMessage: { parts: Array<{ output?: unknown }> } }> = []
    const onFinish = makePersistOnFinish(
      {
        persistTurn: (t) => {
          persisted.push(t as never)
        }
      } as never,
      {
        sessionId: 9,
        modelId: 'claude-sonnet-4-6',
        protocol: 'anthropic',
        rawMessages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'go' }] }],
        result: { usage: Promise.resolve(undefined), steps: Promise.resolve([]) },
        auditEntries: []
      } as never
    )

    await onFinish({ responseMessage: threeShots, isAborted: false, finishReason: 'stop' } as never)
    expect(persisted).toHaveLength(1)
    const savedParts = persisted[0]!.responseMessage.parts
    // Oldest shot redacted, latest 2 retained
    expect(savedParts[0]!.output).toMatchObject({
      images: [{ media_type: 'image/png', omitted: true }]
    })
    expect((savedParts[1]!.output as { images: Array<{ data?: string }> }).images[0]!.data).toBe(
      PNG_1X1_B64
    )
    expect((savedParts[2]!.output as { images: Array<{ data?: string }> }).images[0]!.data).toBe(
      PNG_1X1_B64
    )
    // Original live message unmutated
    expect(
      ((threeShots as { parts: Array<{ output?: { images: Array<{ data?: string }> } }> }).parts[0]!
        .output!.images[0]!.data)
    ).toBe(PNG_1X1_B64)
  })
})
