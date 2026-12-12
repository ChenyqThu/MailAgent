// 撰写里的 AI 改写：把一段文字按指令（润色 / 缩短 / 改正式 / 翻译）改写后交回编辑器。
//
// 单次非流式调用，写法与 nl_search.ts 的 nlToDsl 一致：同一个主 LLM 配置、provider registry
// 开着走 AI SDK，关着走 /v1/messages；任何失败都以 { text: '', error } 返回，不抛到 IPC 外。

import { generateText } from 'ai'

import type { ComposeRewriteInstruction, ComposeRewriteResult } from '@shared/api/types'
import { MAX_OUTPUT_TOKENS } from '@shared/lib/llm_limits'

import {
  isPrivacyMaskError,
  isProviderCredentialsError,
  parseProviderRef
} from '../../../ai-gateway/providerRef'
import { costUsdFor } from '../../../ai-gateway/modelCost'
import { appendLlmUsageLog } from '../chat_db'
import { typedIpcHandle } from '../ipc/typedHandle'
import { getLlmApiKey, getLlmBaseUrl, getLlmModel } from '../llm_settings'
import {
  getLlmProviderModelResolver,
  isLlmProviderRegistryEnabled,
  sanitizedUpstreamErrorMessage
} from '../llm_provider_resolver'

// 改写整封正文比一行检索式长得多，给足时间。
const REQUEST_TIMEOUT_MS = 60_000
// CRS / Cloudflare 对 user-agent 挑剔（同 nl_search.ts）。
const CRS_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/146.0.0.0 Safari/537.36'

const INSTRUCTIONS: Readonly<Record<ComposeRewriteInstruction, string>> = {
  polish:
    'Improve clarity and flow and fix grammar and typos. Keep the meaning, tone and roughly the same length.',
  shorten: 'Make it noticeably shorter and more concise while keeping every key point.',
  formal: 'Rewrite it in a polite, professional business tone suitable for a work email.',
  translate:
    'Translate it. If the text is mainly Chinese, translate into English; otherwise translate into Simplified Chinese. Keep a natural email tone.'
}

function isInstruction(value: unknown): value is ComposeRewriteInstruction {
  return typeof value === 'string' && Object.hasOwn(INSTRUCTIONS, value)
}

function buildSystemPrompt(instruction: ComposeRewriteInstruction): string {
  return [
    'You edit text that the user is writing in an email.',
    INSTRUCTIONS[instruction],
    instruction === 'translate' ? '' : 'Answer in the same language as the text.',
    'Keep names, numbers, dates, links and email addresses exactly as they are.',
    'Keep paragraph breaks. Do not add a greeting, sign-off or subject line that is not in the text.',
    'Output ONLY the resulting text: no explanation, no markdown, no code fences, no quotes around it.'
  ]
    .filter((line) => line.length > 0)
    .join('\n')
}

/** 去掉模型偶尔包上的代码围栏。 */
function sanitizeOutput(raw: string): string {
  return raw
    .trim()
    .replace(/^```[a-zA-Z]*\s*/, '')
    .replace(/\s*```$/, '')
    .trim()
}

const TRUNCATED: ComposeRewriteResult = {
  text: '',
  error: 'E_TRUNCATED',
  message: 'LLM output hit the max_tokens limit'
}

interface MessagesResponse {
  content?: Array<{ type?: string; text?: string }>
  model?: string
  stop_reason?: string
  usage?: {
    input_tokens?: number
    output_tokens?: number
    cache_read_input_tokens?: number
    cache_creation_input_tokens?: number
  }
}

function recordUsage(input: {
  model: string
  protocol?:
    | 'anthropic'
    | 'openai'
    | 'openai-compatible'
    | 'deepseek'
    | 'google'
    | 'openrouter'
    | null
  tokensInput: number | null
  tokensOutput: number | null
  cacheReadTokens?: number | null
  cacheWriteTokens?: number | null
  noCacheTokens?: number | null
  inputIsUncachedOnly?: boolean
  latencyMs: number
}): void {
  try {
    const costUsd = costUsdFor(
      input.model,
      {
        inputTokens: input.tokensInput,
        outputTokens: input.tokensOutput,
        cacheReadTokens: input.cacheReadTokens ?? null,
        cacheWriteTokens: input.cacheWriteTokens ?? null,
        noCacheTokens: input.noCacheTokens ?? null,
        inputIsUncachedOnly: input.inputIsUncachedOnly
      },
      input.protocol
    )
    const totalInput =
      input.inputIsUncachedOnly && input.tokensInput != null
        ? input.tokensInput + (input.cacheReadTokens ?? 0) + (input.cacheWriteTokens ?? 0)
        : input.tokensInput
    appendLlmUsageLog({
      surface: 'compose_rewrite',
      providerId: parseProviderRef(input.model).providerId,
      model: input.model,
      protocol: input.protocol ?? null,
      tokensInput: totalInput,
      tokensOutput: input.tokensOutput,
      cacheReadTokens: input.cacheReadTokens ?? null,
      cacheWriteTokens: input.cacheWriteTokens ?? null,
      costUsd,
      latencyMs: input.latencyMs,
      status: 'ok'
    })
  } catch {
    /* 台账记不上不影响改写 */
  }
}

/** 按指令改写一段文字。任何失败都返回 { text: '', error }，不抛。 */
export async function rewriteComposeText(
  text: string,
  instruction: ComposeRewriteInstruction
): Promise<ComposeRewriteResult> {
  const input = text.trim()
  if (input.length === 0) return { text: '', error: 'E_EMPTY', message: 'nothing to rewrite' }

  const providerRegistryEnabled = isLlmProviderRegistryEnabled()
  const apiKey = (await getLlmApiKey()) ?? ''
  if (!providerRegistryEnabled && !apiKey) {
    return { text: '', error: 'E_NO_LLM_KEY', message: 'LLM API key not configured' }
  }
  const model = getLlmModel()
  const system = buildSystemPrompt(instruction)

  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), REQUEST_TIMEOUT_MS)
  const t0 = Date.now()
  try {
    let output: string
    if (providerRegistryEnabled) {
      const resolver = await getLlmProviderModelResolver()
      const resolved = await resolver.resolve(model)
      const result = await generateText({
        model: resolved.model,
        maxOutputTokens: resolved.maxOutputTokens,
        system,
        prompt: input,
        abortSignal: ac.signal
      })
      recordUsage({
        model,
        protocol: resolved.protocol,
        tokensInput: result.usage?.inputTokens ?? null,
        tokensOutput: result.usage?.outputTokens ?? null,
        cacheReadTokens: result.usage?.inputTokenDetails?.cacheReadTokens ?? null,
        cacheWriteTokens: result.usage?.inputTokenDetails?.cacheWriteTokens ?? null,
        noCacheTokens: result.usage?.inputTokenDetails?.noCacheTokens ?? null,
        latencyMs: Date.now() - t0
      })
      if (result.finishReason === 'length') return TRUNCATED
      output = result.text
    } else {
      const response = await fetch(`${getLlmBaseUrl()}/v1/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'user-agent': CRS_USER_AGENT
        },
        body: JSON.stringify({
          model,
          max_tokens: MAX_OUTPUT_TOKENS,
          system,
          messages: [{ role: 'user', content: input }]
        }),
        signal: ac.signal
      })
      if (!response.ok) {
        // 不回传 body：上游报错可能回显请求头里的密钥。
        const code = response.status === 429 ? 'E_QUOTA' : 'E_UPSTREAM'
        return { text: '', error: code, message: `LLM API ${response.status}` }
      }
      const payload = (await response.json()) as MessagesResponse
      if (payload.usage) {
        recordUsage({
          model: payload.model ?? model,
          protocol: 'anthropic',
          tokensInput: payload.usage.input_tokens ?? null,
          tokensOutput: payload.usage.output_tokens ?? null,
          cacheReadTokens: payload.usage.cache_read_input_tokens ?? null,
          cacheWriteTokens: payload.usage.cache_creation_input_tokens ?? null,
          inputIsUncachedOnly: true,
          latencyMs: Date.now() - t0
        })
      }
      if (payload.stop_reason === 'max_tokens') return TRUNCATED
      output =
        payload.content?.find((block) => block.type === 'text')?.text ??
        payload.content?.[0]?.text ??
        ''
    }
    const rewritten = sanitizeOutput(output)
    if (rewritten.length === 0) {
      return { text: '', error: 'E_NO_OUTPUT', message: 'LLM returned no text' }
    }
    return { text: rewritten }
  } catch (err) {
    if (isProviderCredentialsError(err)) {
      return { text: '', error: 'E_NO_LLM_KEY', message: err.message }
    }
    if (isPrivacyMaskError(err)) {
      return { text: '', error: 'E_PRIVACY_MASK_FAILED', message: err.message }
    }
    if (err instanceof Error && (err.name === 'AbortError' || ac.signal.aborted)) {
      return { text: '', error: 'E_TIMEOUT', message: 'LLM request timed out' }
    }
    return {
      text: '',
      error: 'E_UPSTREAM',
      message: providerRegistryEnabled
        ? sanitizedUpstreamErrorMessage(err)
        : `LLM fetch failed: ${err instanceof Error ? err.name : 'unknown error'}`
    }
  } finally {
    clearTimeout(timer)
  }
}

export function registerComposeRewriteHandlers(): void {
  typedIpcHandle(
    'email:aiRewrite',
    async (_evt, text: unknown, instruction: unknown): Promise<ComposeRewriteResult> => {
      if (!isInstruction(instruction)) {
        return { text: '', error: 'E_INVALID_ARG', message: 'unknown rewrite instruction' }
      }
      return rewriteComposeText(typeof text === 'string' ? text : '', instruction)
    }
  )
}
