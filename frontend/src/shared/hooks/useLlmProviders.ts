// task 07-12 P3 — LLM provider 管理（Settings「模型服务」区）数据层。
//
// 传输：直连 loopback serve-api（零新 IPC，同 ElectronApi.listUpstreamModels 先例）。
// 写端点（POST/PATCH/DELETE + /test + model PUT/DELETE）后端挂 verify_local_token：
// Electron renderer 的请求由 chat_local_bridge 的 webRequest.onBeforeSendHeaders 注入
// X-MailAgent-Local-Token 放行；远程 web 仅 CF cookie → 403（prd「远程对 provider
// 配置只读」的 API 层落点），UI 侧 isWeb 同时只读渲染，双保险。
//
// providerRef 词汇（prd §4.3b，双端一致）：'providerId:modelId'，按第一个 ':' 切分；
// 无 ':' → default provider（legacy 裸 model id 兼容）。

import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'

import { request } from '@shared/api/http_client'
import { useDeferredHidden } from '@shared/lib/deferredCommit'
import { inOrder } from '@shared/lib/inOrder'
import { qk } from '@shared/lib/queryKeys'

import { fetchChatConfigModelsProbe, resolveApiBaseUrl } from './useLlmModels'

// ── wire 类型（镜像 llm_providers.py 的 _masked_provider_dict / _model_dict）──────────

export type LlmProviderProtocol =
  | 'anthropic'
  | 'openai'
  | 'openai-compatible'
  | 'google'
  | 'deepseek'
  | 'openrouter'

export interface LlmProviderSummary {
  id: string
  protocol: LlmProviderProtocol
  displayName: string
  baseUrl: string
  /** 自定义 header 只回名不回值（批 2 review HIGH-1：header 值按 secret 纪律 write-only，
   *  明文仅在 snapshot（verify_local_token）面）。改值支持 headers 全量替换或 headerPatch 单键改删。 */
  headerNames: string[]
  enabled: boolean
  sortOrder: number
  hasKey: boolean
  /** 掩码尾 4 位（识别是哪把 key）；解密失败/无 key → null。明文永不出 wire。 */
  keyLast4: string | null
  /** 可用 key 总数（主 key + 备用池）。 */
  keyCount?: number
  /** 备用池 key 掩码尾 4 位列表。 */
  extraKeyLast4s?: string[]
  /** 自定义图标 slug 或 emoji/缩写。 */
  customIcon?: string | null
  /** 出站双向隐私占位符脱敏开关。 */
  privacyMaskEnabled?: boolean
  /** 已启用模型数与总模型数。 */
  enabledModelCount?: number
  totalModelCount?: number
  isDefault: boolean
  /** 最近一次「测试连接」的结果，没测过为 null。`testedAt` 是毫秒。`stale` = 测完之后改过密钥、
   *  地址、协议或请求头。 */
  lastTest?: {
    ok: boolean
    error: string | null
    testedAt: number
    stale?: boolean | null
  } | null
  createdAt: number
  updatedAt: number
}

export interface LlmModelCapabilities {
  tools?: boolean
  vision?: boolean
  reasoning?: boolean
}

export interface LlmProviderModel {
  id: string
  displayName: string | null
  groupName: string | null
  enabled: boolean
  /** null = 上游未标注（snapshot 不臆造能力位）——渲染时区分「未知」与 false。 */
  capabilities: LlmModelCapabilities | null
  maxOutput: number | null
  contextWindow: number | null
  source: 'fetched' | 'manual'
  fetchedAt: number | null
}

export interface LlmProviderModelsData {
  provider: string
  models: LlmProviderModel[]
  fetchedNew: number
  /** 上游拉取失败的可读消息（恒 200 + error 字段；现存行照常返回）。 */
  error: string | null
}

/** `POST /llm/providers/{id}/test` 的 serve-api 响应（settings 侧 HTTP 直连）。
 *
 *  两个字段都必填是**对的**：`src/api/routers/llm_providers.py:736-771` 的两条分支
 *  （配置问题早返回 / 正常探测）都恒发 `latencyMs`（前者 0）与 `error`（成功时 null）。
 *
 *  🔴 与 `@shared/onboarding/llmProviderTemplates` 里那个同名类型**不是**一回事：那条是
 *  onboarding 的 IPC 通道，main 会插入自己的护栏返回（缺 id / 非本次引导保存的 id / catch
 *  兜底），那几条压根没到上游、没有 latency，故那边两个字段都 optional。同名不同契约，
 *  合并会把其中一侧变成谎（issue #67 item 6）。 */
export interface LlmProviderTestResult {
  ok: boolean
  latencyMs: number
  error: string | null
}

/** 本地推理服务不需要 API Key。 */
export function isLocalNoKeyProvider(providerId: string): boolean {
  return providerId === 'ollama' || providerId === 'lmstudio'
}

// ── 还没提交的删除和清除 ─────────────────────────────────────────────────────────────

/** 还在撤销窗口里的服务商删除，条目是 provider id。用同一个 id 新建之前先 `commitDeferredFor`。 */
export const LLM_PROVIDER_HIDE_SCOPE = 'llm-provider'

/** 还在撤销窗口里的模型删除，条目是 model id。`useLlmProviderModels` 已经滤掉它们。 */
export function llmModelHideScope(providerId: string): string {
  return `llm-model:${providerId}`
}

/** 还在撤销窗口里的密钥清除，条目由 `llmSecretClearId` 给出。写同一个密钥之前先
 *  `commitDeferredFor`，不然到期的清除会把新写的一起清掉。 */
export const LLM_SECRET_CLEAR_SCOPE = 'llm-provider-secret'

export type LlmSecretField = 'apiKey' | 'extraApiKeys' | `header:${string}`

export function llmSecretClearId(providerId: string, field: LlmSecretField): string {
  return `${providerId}/${field}`
}

/** 正在清除的密钥按已清除显示。 */
export function withPendingClears(
  provider: LlmProviderSummary,
  clearing: ReadonlySet<string>
): LlmProviderSummary {
  const isClearing = (field: LlmSecretField): boolean =>
    clearing.has(llmSecretClearId(provider.id, field))
  const hasKey = provider.hasKey && !isClearing('apiKey')
  const extraKeyLast4s = isClearing('extraApiKeys') ? [] : (provider.extraKeyLast4s ?? [])
  return {
    ...provider,
    hasKey,
    keyLast4: hasKey ? provider.keyLast4 : null,
    keyCount: (hasKey ? 1 : 0) + extraKeyLast4s.length,
    extraKeyLast4s,
    headerNames: provider.headerNames.filter((name) => !isClearing(`header:${name}`))
  }
}

// ── CRUD 客户端（request() 统一 envelope unwrap；错误 throw Error&{code}）────────────

export async function listLlmProviders(): Promise<{
  providers: LlmProviderSummary[]
  version: number
}> {
  return request(resolveApiBaseUrl(), 'GET', '/llm/providers')
}

export async function createLlmProvider(input: {
  id: string
  protocol: LlmProviderProtocol
  displayName?: string
  baseUrl?: string
  apiKey?: string
  extraApiKeys?: string[]
  headers?: Record<string, string>
  customIcon?: string | null
  privacyMaskEnabled?: boolean
  enabled?: boolean
  sortOrder?: number
}): Promise<LlmProviderSummary> {
  return request(resolveApiBaseUrl(), 'POST', '/llm/providers', { body: input })
}

export async function updateLlmProvider(
  providerId: string,
  patch: {
    protocol?: LlmProviderProtocol
    displayName?: string
    baseUrl?: string
    /** 非空 = 轮换；'' / null = 清除（后端语义）。 */
    apiKey?: string | null
    /** 备用 key 轮换池（null/[] 清空）。 */
    extraApiKeys?: string[] | null
    /** write-only 明文 map，全量替换：省略 = 不改，{} = 清空（跨 lane 契约）。 */
    headers?: Record<string, string>
    /** 增量单键改删（str 写入 / null 删除）。 */
    headerPatch?: Record<string, string | null>
    customIcon?: string | null
    privacyMaskEnabled?: boolean
    enabled?: boolean
    sortOrder?: number
  }
): Promise<LlmProviderSummary> {
  return request(resolveApiBaseUrl(), 'PATCH', `/llm/providers/${encodeURIComponent(providerId)}`, {
    body: patch,
    keepalive: true
  })
}

export async function probeLlmProviderDraft(input: {
  protocol: LlmProviderProtocol
  baseUrl?: string
  apiKey?: string
  providerId?: string
  modelId?: string
  headers?: Record<string, string>
}): Promise<LlmProviderTestResult> {
  return request(resolveApiBaseUrl(), 'POST', '/llm/providers/probe', { body: input })
}

export async function reorderLlmProviders(ids: string[]): Promise<{
  providers: LlmProviderSummary[]
  version: number
}> {
  return request(resolveApiBaseUrl(), 'PUT', '/llm/providers/reorder', { body: { ids } })
}

export async function deleteLlmProvider(providerId: string): Promise<void> {
  await request(resolveApiBaseUrl(), 'DELETE', `/llm/providers/${encodeURIComponent(providerId)}`, {
    keepalive: true
  })
}

/** 纯读现存 model 行（批 2 review HIGH-2 后 GET 不再带 refresh —— 读端点不出网不写库）。 */
export async function listLlmProviderModels(providerId: string): Promise<LlmProviderModelsData> {
  return request(
    resolveApiBaseUrl(),
    'GET',
    `/llm/providers/${encodeURIComponent(providerId)}/models`
  )
}

/** 上游拉取（出网 + merge 写库）→ 独立写端点 POST /models/refresh（verify_local_token，
 *  远程 web 403 只读）。响应形状同旧 refresh=true（跨 lane 契约）。 */
export async function refreshLlmProviderModels(providerId: string): Promise<LlmProviderModelsData> {
  return request(
    resolveApiBaseUrl(),
    'POST',
    `/llm/providers/${encodeURIComponent(providerId)}/models/refresh`
  )
}

export async function testLlmProvider(
  providerId: string,
  modelId?: string
): Promise<LlmProviderTestResult> {
  return request(
    resolveApiBaseUrl(),
    'POST',
    `/llm/providers/${encodeURIComponent(providerId)}/test`,
    modelId ? { body: { modelId } } : undefined
  )
}

export async function batchUpdateLlmProviderModels(
  providerId: string,
  input: {
    action: 'enable' | 'disable' | 'clear_unenabled_fetched'
    modelIds?: string[]
  }
): Promise<{ provider: string; models: LlmProviderModel[]; affected: number }> {
  return request(
    resolveApiBaseUrl(),
    'POST',
    `/llm/providers/${encodeURIComponent(providerId)}/models/batch`,
    { body: input, keepalive: true }
  )
}

/** model 行 upsert（启用勾选 / 手动添加 / maxOutput 编辑）。merge 语义在后端：
 *  body 出现的键才动。model id 走 body 而非 path 段（OpenRouter wire id 含 '/'）。 */
export async function upsertLlmProviderModel(
  providerId: string,
  input: {
    id: string
    displayName?: string | null
    groupName?: string | null
    enabled?: boolean
    capabilities?: LlmModelCapabilities | null
    maxOutput?: number | null
    contextWindow?: number | null
  }
): Promise<LlmProviderModel> {
  return request(
    resolveApiBaseUrl(),
    'PUT',
    `/llm/providers/${encodeURIComponent(providerId)}/models`,
    { body: input }
  )
}

export async function deleteLlmProviderModel(providerId: string, modelId: string): Promise<void> {
  await request(
    resolveApiBaseUrl(),
    'DELETE',
    `/llm/providers/${encodeURIComponent(providerId)}/models`,
    { query: { modelId }, keepalive: true }
  )
}

// ── React Query hooks ────────────────────────────────────────────────────────────────

/** MAILAGENT_LLM_PROVIDER_REGISTRY 的前端可观测投影。false/加载中 → 旧 UI（字节级不变）。
 *  复用 useEnabledModels 的同一 /chat/config query（同 queryKey + queryFn，select 投影
 *  另一切片）——批 2 review LOW-7：flag off 打开 Settings/抽屉不得新增独立网络请求。 */
export function useProviderRegistryEnabled(): boolean {
  const q = useQuery({
    queryKey: qk.chat.config('enabledModels'),
    queryFn: fetchChatConfigModelsProbe,
    select: (d) => d.providerRegistryEnabled,
    staleTime: 30_000,
    retry: false
  })
  return q.data === true
}

export function useLlmProviders(enabled: boolean): {
  providers: LlmProviderSummary[]
  isLoading: boolean
  isError: boolean
  error: unknown
  refetch: () => void
} {
  const q = useQuery({
    queryKey: qk.llm.providers(),
    queryFn: listLlmProviders,
    enabled,
    staleTime: 10_000,
    retry: false
  })
  return {
    providers: q.data?.providers ?? [],
    isLoading: q.isLoading,
    isError: q.isError,
    error: q.error,
    refetch: () => void q.refetch()
  }
}

export type PrivacyBuiltinCategory = 'secret' | 'id_card' | 'phone' | 'email' | 'bank_card'

export interface PrivacyMaskCustomRuleWire {
  id: string
  name: string
  pattern: string
  tag: string
  enabled: boolean
}

export interface PrivacyMaskConfigWire {
  builtIn: Record<PrivacyBuiltinCategory, boolean>
  customRules: PrivacyMaskCustomRuleWire[]
}

export interface PrivacyMaskHitsWire {
  total: number
  byCategory: Array<{
    category: string
    count: number
    updatedAt: number
  }>
}

export interface PrivacyMaskStateWire {
  config: PrivacyMaskConfigWire
  hits: PrivacyMaskHitsWire
}

/** 服务端最近一次返回的脱敏配置。保存接口每次收整份配置，所以只在它上面改：缓存里混着还没存
 *  成的乐观值，拿缓存当底会把一次失败的「关闭」带进下一次保存。 */
let savedPrivacyConfig: PrivacyMaskConfigWire | null = null
/** 保存开始和结束时各加一。读请求跨过了一次保存，读到的可能是旧值，不采用。 */
let privacyConfigEpoch = 0

export async function getPrivacyMaskConfig(): Promise<PrivacyMaskStateWire> {
  const epoch = privacyConfigEpoch
  const state = await request<PrivacyMaskStateWire>(
    resolveApiBaseUrl(),
    'GET',
    '/llm/providers/privacy-config'
  )
  if (epoch === privacyConfigEpoch) savedPrivacyConfig = state.config
  return state
}

/** 按顺序逐个保存，每次都从服务端已经存下的配置改起。 */
export function updatePrivacyMaskConfig(
  update: (config: PrivacyMaskConfigWire) => PrivacyMaskConfigWire
): Promise<PrivacyMaskStateWire> {
  return inOrder('llm-privacy-config', async () => {
    if (!savedPrivacyConfig) throw new Error('privacy mask config is not loaded')
    privacyConfigEpoch += 1
    try {
      const state = await request<PrivacyMaskStateWire>(
        resolveApiBaseUrl(),
        'PUT',
        '/llm/providers/privacy-config',
        { body: update(savedPrivacyConfig), keepalive: true }
      )
      savedPrivacyConfig = state.config
      return state
    } finally {
      privacyConfigEpoch += 1
    }
  })
}

export async function clearPrivacyMaskHits(): Promise<{ cleared: number }> {
  return request(resolveApiBaseUrl(), 'DELETE', '/llm/providers/privacy-hits')
}

export function usePrivacyMaskConfig(enabled = true): ReturnType<typeof useQuery<PrivacyMaskStateWire>> {
  return useQuery({
    queryKey: qk.llm.privacyConfig(),
    queryFn: getPrivacyMaskConfig,
    enabled,
    staleTime: 10_000,
    retry: false
  })
}

export function useLlmProviderModels(
  providerId: string,
  enabled: boolean
): {
  models: LlmProviderModel[]
  isLoading: boolean
  /** 只在手上没有模型列表时为 true；已显示着的列表后台重读失败不算。 */
  isError: boolean
  error: unknown
  refetch: () => void
} {
  const q = useQuery({
    queryKey: qk.llm.providerModels(providerId),
    queryFn: () => listLlmProviderModels(providerId),
    enabled,
    staleTime: 10_000,
    retry: false
  })
  const hidden = useDeferredHidden(llmModelHideScope(providerId))
  const models = useMemo(
    () => (q.data?.models ?? []).filter((m) => !hidden.has(m.id)),
    [q.data?.models, hidden]
  )
  return {
    models,
    isLoading: q.isLoading,
    isError: q.isLoadingError,
    error: q.error,
    refetch: () => void q.refetch()
  }
}

// ── providerRef 分组（功能位选择器「按 provider 分组」展示）────────────────────────────

export const DEFAULT_PROVIDER_ID = 'default'

export interface ModelRefGroup {
  providerId: string
  /** 完整 providerRef（选择器 value 恒用全串；显示用 stripProviderPrefix）。 */
  refs: string[]
}

/** providerRef 显示名：组内展示去掉 'providerId:' 前缀（值仍是全串）。裸 id 原样。 */
export function stripProviderPrefix(ref: string): string {
  const i = ref.indexOf(':')
  return i > 0 ? ref.slice(i + 1) : ref
}

/** providerRef → providerId（`stripProviderPrefix` 的对偶）：第一个 ':' 之前的段；
 *  裸 id / ':' 开头的畸形值 → default。**切分规则的单源** —— composer 的
 *  `useComposerModels` 要在 query 之前先算「拉哪几个 provider」，也走这里，别再抄一份
 *  （抄一份 = Settings 与 composer 的分组口径会各自漂移）。 */
export function refProviderId(ref: string): string {
  const i = ref.indexOf(':')
  return i > 0 ? ref.slice(0, i) : DEFAULT_PROVIDER_ID
}

/** 按第一个 ':' 切分分组；裸 id → default 组。default 组恒排最前，其余按首现顺序。 */
export function groupModelRefs(refs: string[]): ModelRefGroup[] {
  const order: string[] = []
  const byProvider = new Map<string, string[]>()
  for (const ref of refs) {
    const pid = refProviderId(ref)
    let bucket = byProvider.get(pid)
    if (!bucket) {
      bucket = []
      byProvider.set(pid, bucket)
      order.push(pid)
    }
    bucket.push(ref)
  }
  // 稳定排序：仅把 default 提到最前，其余保持首现顺序。
  order.sort((a, b) => (a === DEFAULT_PROVIDER_ID ? -1 : b === DEFAULT_PROVIDER_ID ? 1 : 0))
  return order.map((pid) => ({ providerId: pid, refs: byProvider.get(pid) ?? [] }))
}

// ── 哪些功能在用哪个服务商 ───────────────────────────────────────────────────────────

/** 功能位的 .env 键和它的显示名（i18n 键）。`builtinDefault`：没设过时用内置的默认模型，走 default
 *  服务商。 */
const MODEL_FEATURES: ReadonlyArray<{
  envKey: string
  labelKey: string
  builtinDefault?: boolean
}> = [
  { envKey: 'LLM_MODEL', labelKey: 'settings.ai.model.label', builtinDefault: true },
  { envKey: 'LLM_FALLBACK_MODELS', labelKey: 'settings.providers.usage.fallback' },
  {
    envKey: 'LLM_TRANSLATE_MODEL',
    labelKey: 'settings.ai.translateModel.label',
    builtinDefault: true
  },
  { envKey: 'IMAGE_GEN_MODEL', labelKey: 'settings.imageGenModel.title' },
  {
    envKey: 'MEMORY_CAPTURE_MODEL',
    labelKey: 'settings.memoryCaptureModel.title',
    builtinDefault: true
  }
]

/** 模型引用列表：多数键只有一个值，LLM_FALLBACK_MODELS 用逗号分隔。 */
export function splitModelRefs(value: string): string[] {
  return value
    .split(',')
    .map((ref) => ref.trim())
    .filter((ref) => ref !== '')
}

/** 每个服务商正被哪些功能位选用，值是功能名的 i18n 键。 */
export function providerUsage(envValues: Readonly<Record<string, string>>): Map<string, string[]> {
  const usage = new Map<string, string[]>()
  // 翻译单独配了网关地址或 Key 时走那一套，不经过服务商。
  const ownTranslateGateway = Boolean(
    envValues['LLM_TRANSLATE_BASE_URL'] || envValues['LLM_TRANSLATE_API_KEY']
  )
  for (const { envKey, labelKey, builtinDefault } of MODEL_FEATURES) {
    if (envKey === 'LLM_TRANSLATE_MODEL' && ownTranslateGateway) continue
    const providerIds = splitModelRefs(envValues[envKey] ?? '').map(refProviderId)
    if (providerIds.length === 0 && builtinDefault) providerIds.push(DEFAULT_PROVIDER_ID)
    for (const providerId of new Set(providerIds)) {
      usage.set(providerId, [...(usage.get(providerId) ?? []), labelKey])
    }
  }
  return usage
}

/** 引用的服务商已经停用或删除。服务商列表还没读到时不下结论。 */
export function isProviderUnavailable(
  ref: string,
  providers: readonly LlmProviderSummary[]
): boolean {
  if (ref === '' || providers.length === 0) return false
  return splitModelRefs(ref).some(
    (one) => !providers.some((p) => p.enabled && p.id === refProviderId(one))
  )
}
