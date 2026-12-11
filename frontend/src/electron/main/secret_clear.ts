// 清除一把密钥在本机的所有副本：.env、系统钥匙串、这次启动的环境变量。
//
// 一次请求做完：窗口关闭时只来得及发出一个请求，分两次发，第二次可能丢掉。先写 .env（同步，
// 收到请求就已经完成），再清钥匙串（可能要等系统授权）。一处失败不影响另一处，结果如实返回。

import { existsSync, readFileSync } from 'fs'

import { dialog } from 'electron'

import type { SecretClearResult, SecretSlot } from '@shared/api/types'

import { writePatch, type EnvSetResult } from './handlers/env'
import {
  clearCliApiKey,
  clearCustomApiKey,
  clearLlmApiKey,
  clearLlmTranslateApiKey
} from './keychain'
import { SECRET_ENV_KEYS } from './lib/env-keys'
import { resolveEnvPath } from './lib/env-path'

/** 窗口能自己提示失败的话，留给它这么久；过后窗口已经关了，就由系统提示来说。 */
const WINDOW_GONE_CHECK_MS = 2_500
/** 退出时最多等钥匙串这么久。 */
const QUIT_WAIT_MS = 10_000
/** 退出时系统提示最多停留这么久。 */
const QUIT_NOTICE_MS = 30_000

const SECRETS: Record<SecretSlot, { envKey: string; clearKeychain: () => Promise<boolean> }> = {
  cliApiKey: { envKey: 'MAILAGENT_CLI_API_KEY', clearKeychain: clearCliApiKey },
  llmApiKey: { envKey: 'LLM_API_KEY', clearKeychain: clearLlmApiKey },
  llmTranslateApiKey: { envKey: 'LLM_TRANSLATE_API_KEY', clearKeychain: clearLlmTranslateApiKey },
  customApiKey: { envKey: 'CUSTOM_API_KEY', clearKeychain: clearCustomApiKey }
}

/** 系统提示里的叫法，和设置页的字段名一致。 */
const LABELS: Record<string, string> = {
  MAILAGENT_CLI_API_KEY: '命令行访问密钥',
  LLM_API_KEY: '模型服务 API Key',
  LLM_TRANSLATE_API_KEY: '翻译 API Key',
  CUSTOM_API_KEY: '自定义 API Key',
  NOTION_TOKEN: 'Notion Token',
  FEISHU_APP_SECRET: '飞书 App Secret',
  ALERT_FEISHU_WEBHOOK_URL: '告警 Webhook URL',
  ALERT_FEISHU_WEBHOOK_SECRET: '告警签名密钥',
  STATS_REPORT_TOKEN: '看板上报 token',
  DASHBOARD_PASSWORD: '看板登录密码',
  DAVMAIL_POC_CIPHER_KEY: 'DavMail Cipher Key',
  DAVMAIL_CIPHER_KEY: 'DavMail Cipher Key',
  TAVILY_API_KEY: 'Tavily API Key',
  KOS_OAUTH_CLIENT_SECRET: 'KOS OAuth Client Secret',
  MAILAGENT_BULK_CLIENT_SECRET: 'KOS 入库 Client Secret',
  REDIS_URL: 'Redis 地址'
}

function clearEnv(envKey: string): EnvSetResult {
  const path = resolveEnvPath()
  try {
    // 没有 .env 时不要写出一个空文件：启动时靠它在不在判断是不是新用户。
    if (!existsSync(path) || !readFileSync(path, 'utf8').toUpperCase().includes(envKey)) {
      return { ok: true, path, changedKeys: [], restartRequired: false }
    }
    return writePatch({ [envKey]: null })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, path, error: { code: 'E_WRITE', message } }
  }
}

export async function clearSecretEverywhere(slot: SecretSlot): Promise<SecretClearResult> {
  const secret = SECRETS[slot]
  if (!secret) throw new Error(`settings:secrets:clear: unknown slot "${String(slot)}"`)
  const env = clearEnv(secret.envKey)
  // 启动时从别处（例如终端）带进来的同名变量不在 .env 里，writePatch 不会动它。
  if (env.ok) delete process.env[secret.envKey]
  try {
    // 返回 false 是钥匙串里本来就没有，也算清掉了。
    await secret.clearKeychain()
    return { env, keychain: { ok: true } }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { env, keychain: { ok: false, message } }
  }
}

// ── 窗口关闭和退出 ───────────────────────────────────────────────────────

interface Clearing {
  label: string
  /** 到目前为止知道的结果；钥匙串没反应时一直是 null。 */
  result: SecretClearResult | null
  noticed: boolean
}

const clearing = new Map<Clearing, Promise<void>>()

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** 没有窗口能提示时，用系统提示说明密钥还留在哪里。 */
async function noticeLeftovers(entry: Clearing): Promise<void> {
  const { label, result } = entry
  const places = [
    result?.env.ok === false && '配置文件里',
    result?.keychain.ok !== true && '系统钥匙串里'
  ].filter(Boolean)
  if (entry.noticed || places.length === 0) return
  entry.noticed = true
  await dialog.showMessageBox({
    type: 'warning',
    message: `「${label}」没有清除干净`,
    detail:
      `${places.join('和')}的那一份没能清掉，密钥可能仍然有效。\n\n` +
      '请重新打开 MailAgent，在设置里再清除一次。如果不放心，可以到签发它的网站停用这把密钥。',
    buttons: ['知道了']
  })
}

/** 登记一次清除：退出时能等到它；没清掉而窗口已经关了，就弹系统提示。 */
function track(
  sender: { isDestroyed(): boolean },
  label: string,
  result: Promise<SecretClearResult>
): void {
  const entry: Clearing = { label, result: null, noticed: false }
  const settled = result
    .then(async (value) => {
      entry.result = value
      if (value.env.ok && value.keychain.ok) return
      await delay(WINDOW_GONE_CHECK_MS)
      if (sender.isDestroyed()) await noticeLeftovers(entry)
    })
    .catch((err: unknown) => console.error('[secret_clear] 清除密钥失败', err))
    .finally(() => void clearing.delete(entry))
  clearing.set(entry, settled)
}

/** `settings:secrets:clear` 的处理函数。 */
export function handleSecretClear(
  sender: { isDestroyed(): boolean },
  slot: SecretSlot
): Promise<SecretClearResult> {
  const result = clearSecretEverywhere(slot)
  track(sender, LABELS[SECRETS[slot]?.envKey], result)
  return result
}

/** 每次 `env:set` 之后调用：只存在 .env 里的密钥由它清除，没清掉时同样要说明。 */
export function watchEnvClear(
  sender: { isDestroyed(): boolean },
  patch: Record<string, string | null>,
  env: EnvSetResult
): void {
  if (env.ok) return
  for (const [key, value] of Object.entries(patch)) {
    if (value !== null || !SECRET_ENV_KEYS.has(key)) continue
    track(sender, LABELS[key], Promise.resolve({ env, keychain: { ok: true } }))
  }
}

/** 退出前等进行中的清除做完，包括失败时的提示。窗口都关了之后调用。 */
export async function finishSecretClears(): Promise<void> {
  await Promise.all(
    [...clearing].map(async ([entry, settled]) => {
      await Promise.race([settled, delay(QUIT_WAIT_MS)])
      if (!clearing.has(entry)) return
      const rest = entry.result === null ? noticeLeftovers(entry) : settled
      await Promise.race([rest, delay(QUIT_NOTICE_MS)])
    })
  )
}
