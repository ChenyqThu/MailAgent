import type { IncomingMessage, ServerResponse } from 'node:http'

import type { AiGatewayConfig } from '../config'
import { readJsonBody, writeJson } from '../httpUtil'

/**
 * `POST /api/ai/prepare-draft` — best-effort cache pre-warming triggered while the user
 * is composing a draft. Accepts an empty or partial JSON body `{ model?, sessionId? }`,
 * warms available gateway caches concurrently, swallows individual warm-up failures,
 * and always responds `200 { ok: true, model }`.
 */
export async function handlePrepareDraft(
  req: IncomingMessage,
  res: ServerResponse,
  cfg: AiGatewayConfig
): Promise<void> {
  const body = await readJsonBody(req)
  const targetModel =
    typeof body.model === 'string' && body.model.trim().length > 0 ? body.model.trim() : cfg.model

  const tasks: Array<Promise<unknown>> = []
  if (cfg.systemPromptProvider) {
    tasks.push(Promise.resolve().then(() => cfg.systemPromptProvider!()))
  }
  if (cfg.ensureConnectorManifest) {
    tasks.push(Promise.resolve().then(() => cfg.ensureConnectorManifest!()))
  }
  if (cfg.resolveGlobalApprovalMode) {
    tasks.push(Promise.resolve().then(() => cfg.resolveGlobalApprovalMode!()))
  }
  if (cfg.resolveToolApprovalPrefs) {
    tasks.push(Promise.resolve().then(() => cfg.resolveToolApprovalPrefs!()))
  }
  if (cfg.providerRegistryEnabled && cfg.providerModelResolver) {
    tasks.push(Promise.resolve().then(() => cfg.providerModelResolver!.resolve(targetModel)))
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks)
  }

  if (!res.destroyed && !res.writableEnded) {
    writeJson(res, 200, { ok: true, model: targetModel })
  }
}
