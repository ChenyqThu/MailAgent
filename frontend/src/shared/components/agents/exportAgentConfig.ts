// 导出自定义 Agent 的配置为 .json 文件（设置页「导出配置」和 ⌘K 共用）。

import type { ReportAgentConfig } from '@shared/api/types'
import { resolveApiBaseUrl } from '@shared/hooks/useLlmModels'

export async function exportAgentConfig(
  cfg: Pick<ReportAgentConfig, 'id' | 'title'>
): Promise<void> {
  const response = await fetch(
    `${resolveApiBaseUrl()}/report-agents/${encodeURIComponent(cfg.id)}/export`,
    { credentials: 'include' }
  )
  const envelope = (await response.json()) as { data?: unknown; error?: { message?: string } }
  if (!response.ok || !envelope.data)
    throw new Error(envelope.error?.message ?? response.statusText)
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(envelope.data, null, 2)], { type: 'application/json' })
  )
  const anchor = document.createElement('a')
  const slug =
    (cfg.title || cfg.id)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || cfg.id
  anchor.href = url
  anchor.download = `agent-${slug}.json`
  anchor.click()
  URL.revokeObjectURL(url)
}
