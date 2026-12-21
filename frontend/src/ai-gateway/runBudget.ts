// 阶段 3 契约 8.3、8.4 — 无界面运行每轮一个费用计量器。
//
// 每一步（父循环、电脑操作子循环）按 8.4 的三档计价：价格表有价就用价格表（catalog）；有用量、
// 查不到价格按保守费率估（fallback_rate）；拿不到用量按每步 0.50 美元计（fallback_flat）。一轮的
// 来源取各步里最差的一档。规格带有限正数的 maxCostUsd 时，终止条件在累计达到上限（>=）的那个步边界
// 命中，下一步不再开始。AI SDK 7.0.113 的 streamText 在一步的工具都执行完、准备开下一步时才判终止
// 条件（node_modules/ai/dist/index.js 的 isStopConditionMet 调用处），所以一轮最多超出一步的花费；
// 模型自己结束（这一步没有工具调用）时终止条件不会被判，那一轮不算被预算截断。

import type { StopCondition, ToolSet } from 'ai'

import type { AgentRunSpec, HeadlessAgentResult } from '../shared/api/types'
import { extractSdkUsage } from './chatRunPersist'
import { costUsdFor } from './modelCost'
import type { AgentRunContext } from './tools/policy'

export type CostSource = NonNullable<HeadlessAgentResult['costSource']>
export type CostLimitCode = NonNullable<AgentRunSpec['budget']['costLimitCode']>

/** 8.4 第 2 档（Q9）：每百万 token 的保守费率，按高价档估，宁可早停。 */
export const FALLBACK_RATE_PER_MILLION = {
  input: 15,
  output: 75,
  cacheRead: 1.5,
  cacheWrite: 18.75
} as const

/** 8.4 第 3 档：拿不到用量时一步的固定价，沿用阶段 2 的兜底价（src/proactive/pricing.py）。 */
export const FALLBACK_FLAT_USD_PER_STEP = 0.5

const SOURCE_RANK: Record<CostSource, number> = { catalog: 0, fallback_rate: 1, fallback_flat: 2 }

type StepUsage = Parameters<typeof extractSdkUsage>[0]
type PricingProtocol = Parameters<typeof costUsdFor>[2]

/** 只读用量的一步：父循环的 StepResult 和子循环的 StepResult 都满足。 */
export interface MeteredStep {
  usage?: StepUsage
}

/** 运行上下文里只在运行期存在的计量器（不进审批暂存，见 agentRun.ts 的注入处）。 */
export type AgentRunContextWithCostMeter = AgentRunContext & { costMeter?: RunCostMeter }

/** 12.3 — 只认有限正数，其余当没有上限。 */
export function parseMaxCostUsd(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

/** 12.3 — 不合法时用 E_BUDGET_TASK。 */
export function parseCostLimitCode(value: unknown): CostLimitCode {
  return value === 'E_BUDGET_DAILY' ? 'E_BUDGET_DAILY' : 'E_BUDGET_TASK'
}

function tokenCount(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/** 8.4 第 2 档。输入按 AI SDK 口径（inputTokens 含缓存读写），扣出未缓存部分，同 modelCost.ts。
 *  没有任何 token 数时返回 null（归第 3 档）。 */
function fallbackRateUsd(tokens: ReturnType<typeof extractSdkUsage>): number | null {
  if (!tokens) return null
  const cacheRead = tokenCount(tokens.cacheReadTokens)
  const cacheWrite = tokenCount(tokens.cacheWriteTokens)
  const uncachedInput =
    typeof tokens.noCacheTokens === 'number' && Number.isFinite(tokens.noCacheTokens)
      ? Math.max(0, tokens.noCacheTokens)
      : Math.max(0, tokenCount(tokens.inputTokens) - cacheRead - cacheWrite)
  const output = tokenCount(tokens.outputTokens)
  if (uncachedInput === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0) return null
  const rate = FALLBACK_RATE_PER_MILLION
  return (
    (uncachedInput * rate.input +
      output * rate.output +
      cacheRead * rate.cacheRead +
      cacheWrite * rate.cacheWrite) /
    1_000_000
  )
}

/** 8.4 — 一步的费用和来源。 */
export function stepCostOf(
  modelId: string | null,
  usage: StepUsage,
  protocol?: PricingProtocol
): { usd: number; source: CostSource } {
  const tokens = extractSdkUsage(usage)
  const catalog = costUsdFor(modelId, tokens, protocol)
  if (catalog != null) return { usd: catalog, source: 'catalog' }
  const estimated = fallbackRateUsd(tokens)
  if (estimated != null) return { usd: estimated, source: 'fallback_rate' }
  return { usd: FALLBACK_FLAT_USD_PER_STEP, source: 'fallback_flat' }
}

/** 父循环的一次尝试：终止条件和收尾共用一个「已计步数」，同一步不会计两次。 */
export interface ParentLoopMeter {
  stopCondition: StopCondition<ToolSet>
  /** 把 steps 里还没计过的步计进去（steps 是这次尝试从第 0 步起的完整列表）。 */
  sync: (steps: readonly MeteredStep[]) => void
}

export class RunCostMeter {
  readonly maxCostUsd: number | null
  readonly costLimitCode: CostLimitCode
  private spentUsd = 0
  private worstSource: CostSource = 'catalog'
  private limitHit = false
  private pricingModelId: string | null = null
  private pricingProtocol: PricingProtocol = undefined

  constructor(budget?: { maxCostUsd?: unknown; costLimitCode?: unknown }) {
    this.maxCostUsd = parseMaxCostUsd(budget?.maxCostUsd)
    this.costLimitCode = parseCostLimitCode(budget?.costLimitCode)
  }

  /** 本次尝试解析出的模型。电脑操作子循环用父运行同一个模型，按它计价。 */
  setPricing(modelId: string, protocol: PricingProtocol): void {
    this.pricingModelId = modelId
    this.pricingProtocol = protocol
  }

  /** 每一项算一步（父循环和子循环都走这里）。 */
  addSteps(steps: readonly MeteredStep[]): void {
    for (const step of steps) {
      const { usd, source } = stepCostOf(this.pricingModelId, step.usage, this.pricingProtocol)
      this.spentUsd += usd
      if (SOURCE_RANK[source] > SOURCE_RANK[this.worstSource]) this.worstSource = source
    }
  }

  get costUsd(): number {
    return this.spentUsd
  }

  /** 各步里最差的来源；一步都没计时为 catalog（这一轮没有记到任何花费）。 */
  get costSource(): CostSource {
    return this.worstSource
  }

  /** 终止条件命中过：有一步因为预算没有开始。 */
  get stoppedByBudget(): boolean {
    return this.limitHit
  }

  parentLoop(): ParentLoopMeter {
    let counted = 0
    const sync = (steps: readonly MeteredStep[]): void => {
      if (steps.length <= counted) return
      this.addSteps(steps.slice(counted))
      counted = steps.length
    }
    return {
      sync,
      stopCondition: ({ steps }) => {
        sync(steps)
        if (this.maxCostUsd != null && this.spentUsd >= this.maxCostUsd) {
          this.limitHit = true
          return true
        }
        return false
      }
    }
  }
}
