// Onboarding steps 5.5 & 6: Optional AI provider setup and completion screen.

import { useEffect, useRef, useState } from 'react'

import { ProviderBrandIcon } from '@shared/components/icons/providers'
import { errorMessage } from '@shared/lib/ipcErrors'
import {
  findOnboardingLlmTemplate,
  invalidCustomBaseUrlReason,
  ONBOARDING_LLM_TEMPLATES
} from '@shared/onboarding/llmProviderTemplates'

import { Banner, Field, Icon, WizFooter } from '../components'
import * as ipc from '../ipc'
import type { BackendKind } from '../ipc'
import { enabledPluginNames } from './plugins'

/* ─── Step 5.5 · AI 模型 (可选, 07-12 P3b) ─────────────────────────────────────
   provider registry flag on (onboarding:llmProviderStatus → /chat/config
   .providerRegistryEnabled) 时才由 OnboardingRoot 插入本步 (plugins 步之前 —— 此时
   commitConfig 已起后端, provider REST 可用)。极简 provider 表单: 模板 + apiKey
   (+ 仅 custom 模板的 baseURL) + 保存/连通性测试。与 Settings 的 provider 管理组件
   有意隔离 (onboarding Chinese-only 无 i18n、零共用组件约定), 但共用同一 REST 端点
   (经 main 的 daemon 转发, 本地 token 不进 renderer)。没点过保存或测试就跳过 = 零写入。

   批 2 review HIGH-3: 模板单源在 @shared/onboarding/llmProviderTemplates (main 侧
   llmProviderSave 以它为权威解析 id/protocol/displayName/baseUrl, renderer 这里只
   投影下拉列表 + 传 templateKey); 非 custom 模板的 baseUrl 只读展示, custom 模板
   的 baseUrl 由 main 校验 http/https + 拒 userinfo (这里复用同一校验做即时反馈)。 */

export interface StepAiModelProps {
  /** 这次引导里已经保存过模型配置（离开这一步再回来也要记得）。 */
  saved: boolean
  onSaved: () => void
  onNext: () => void
  onBack: () => void
  eyebrow: string
}

export function StepAiModel({
  saved,
  onSaved,
  onNext,
  onBack,
  eyebrow
}: StepAiModelProps): React.JSX.Element {
  const [tplKey, setTplKey] = useState<string>(ONBOARDING_LLM_TEMPLATES[0].key)
  const tpl = findOnboardingLlmTemplate(tplKey) ?? ONBOARDING_LLM_TEMPLATES[0]
  const [customBaseUrl, setCustomBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [testResult, setTestResult] = useState<ipc.LlmProviderTestResult | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const pickTemplate = (key: string): void => {
    const next = findOnboardingLlmTemplate(key)
    if (!next) return
    setTplKey(key)
    setCustomBaseUrl('')
    setSaveError(null)
    setTestResult(null)
  }

  // 即时校验 (main 侧 llmProviderSave 是权威, 这里只提前反馈)。
  const customBaseUrlProblem =
    tpl.allowCustomBaseUrl && customBaseUrl.trim() !== ''
      ? invalidCustomBaseUrlReason(customBaseUrl.trim())
      : null
  // 保存前置条件: key 必填; custom openai-compatible 还需合法 baseURL (服务端无默认端点)。
  const canSave =
    apiKey.trim() !== '' &&
    customBaseUrlProblem === null &&
    (!tpl.baseUrlRequired || customBaseUrl.trim() !== '')

  /** 创建/upsert provider 行; 失败 → saveError, 返回 false。 */
  const doSave = async (): Promise<boolean> => {
    setSaveError(null)
    try {
      const res = await ipc.llmProviderSave({
        templateKey: tpl.key,
        ...(tpl.allowCustomBaseUrl && customBaseUrl.trim() !== ''
          ? { baseUrl: customBaseUrl.trim() }
          : {}),
        apiKey: apiKey.trim()
      })
      if (!res?.ok) {
        if (alive.current) setSaveError(res?.error?.message ?? '保存失败，请重试。')
        return false
      }
      onSaved()
      return true
    } catch (err) {
      if (alive.current) setSaveError(errorMessage(err))
      return false
    }
  }

  const testConnection = (): void => {
    if (!canSave || busy) return
    setBusy(true)
    setTestResult(null)
    void (async () => {
      if (!(await doSave())) {
        if (alive.current) setBusy(false)
        return
      }
      try {
        const r = await ipc.llmProviderTest(tpl.key)
        if (alive.current) setTestResult(r ?? { ok: false, error: '测试无响应' })
      } catch (err) {
        if (alive.current) setTestResult({ ok: false, error: errorMessage(err) })
      } finally {
        if (alive.current) setBusy(false)
      }
    })()
  }

  const saveAndNext = (): void => {
    if (!canSave || busy) return
    setBusy(true)
    void (async () => {
      const ok = await doSave()
      if (alive.current) setBusy(false)
      if (ok) onNext()
    })()
  }

  return (
    <>
      <div className="wiz-body scrollbar-thin step-enter">
        <div className="eyebrow">{eyebrow}（可选）</div>
        <h1 className="wiz-h1">接入你的模型服务</h1>
        <p className="wiz-lede">
          为 AI 分类和对话接入一个模型服务。这一步可以跳过，之后在「设置 → 模型与 AI」里添加和管理。
        </p>

        {saveError && (
          <div className="mt-4">
            <Banner kind="fail">
              <div className="font-semibold text-[13px] mb-0.5">保存失败</div>
              <div className="text-[12.5px] text-ink-fg-1">{saveError}</div>
            </Banner>
          </div>
        )}
        {testResult && !saveError && (
          <div className="mt-4">
            {testResult.ok ? (
              <Banner kind="info" icon="check">
                连接正常
                {typeof testResult.latencyMs === 'number' ? `（${testResult.latencyMs}ms）` : ''}
                ，配置已保存。
              </Banner>
            ) : (
              <Banner kind="warn">
                <div className="font-semibold text-[13px] mb-0.5">连接测试未通过</div>
                <div className="text-[12.5px] text-ink-fg-1">
                  {testResult.error ?? '没有返回原因'}
                  。配置已保存，可以改好后再测一次，或之后在设置里修改。
                </div>
              </Banner>
            )}
          </div>
        )}

        <div className="flex flex-col gap-4 mt-5">
          <Field label="服务商" icon="spark" hint="除自定义服务外，选好后只需要填密钥">
            <div className="flex items-center gap-2">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-ink-border bg-ink-2">
                <ProviderBrandIcon
                  providerId={tpl.key}
                  protocol={tpl.protocol}
                  variant="color"
                  className="size-4"
                />
              </div>
              <div className="selwrap min-w-0 flex-1">
                <select
                  aria-label="服务商"
                  className="fld"
                  value={tplKey}
                  onChange={(e) => pickTemplate(e.target.value)}
                >
                  {ONBOARDING_LLM_TEMPLATES.map((t) => (
                    <option key={t.key} value={t.key}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </Field>

          {tpl.allowCustomBaseUrl ? (
            <Field
              label="API 地址"
              icon="server"
              required={Boolean(tpl.baseUrlRequired)}
              hint={
                customBaseUrlProblem ??
                (tpl.baseUrlRequired
                  ? '自定义服务必填，例如 https://your-relay.example.com/v1'
                  : '留空时使用官方地址')
              }
            >
              <input
                className="fld mono"
                placeholder={tpl.baseUrlRequired ? 'https://…/v1' : '留空时使用官方地址'}
                value={customBaseUrl}
                onChange={(e) => setCustomBaseUrl(e.target.value)}
              />
            </Field>
          ) : (
            <Field
              label="API 地址"
              icon="server"
              hint="地址是固定的；要用自己的中转服务，请在上面选「自定义」"
            >
              <input className="fld mono" value={tpl.baseUrl || '官方地址'} disabled />
            </Field>
          )}

          <Field label="API 密钥" icon="key" required hint="只保存在这台电脑上">
            <input
              className="fld mono"
              type="password"
              placeholder="sk-…"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              autoComplete="off"
            />
          </Field>

          <div>
            <button
              type="button"
              className="btn-sec"
              onClick={testConnection}
              disabled={!canSave || busy}
            >
              {busy ? (
                <Icon name="refresh" size={14} cls="spin" />
              ) : (
                <Icon name="spark" size={14} />
              )}
              保存并测试连接
            </button>
          </div>

          {saved && (
            <Banner kind="info">
              刚才保存的模型配置会保留，可以在「设置 → 模型与 AI」里删除。
            </Banner>
          )}
        </div>
      </div>
      <WizFooter
        onBack={busy ? null : onBack}
        secondary={
          <button type="button" className="btn-link" onClick={onNext} disabled={busy}>
            跳过此步
          </button>
        }
        onNext={saveAndNext}
        nextDisabled={!canSave}
        nextLabel="保存并继续"
        nextIcon="arrowRight"
        busy={busy}
      />
    </>
  )
}

/* ─── Step 6 · Done (writes plugin flags + reloads via finalize()) ─────────── */
const BACKEND_NAME: Record<BackendKind, string> = {
  applescript: 'Mail.app（AppleScript）',
  davmail: 'DavMail',
  outlook_com: 'Outlook（本机）'
}

export interface StepDoneProps {
  /** 仅插件勾选 (核心配置 + 后端已在 StepConfig 的 commitConfig 提交/起过)。 */
  plugins: Record<string, boolean>
  backend: BackendKind
  notionConnected: boolean
  aiConfigured: boolean
  fdaSkipped: boolean
  background: boolean
  /** main reloads the window into the app on success */
  onLaunched: () => void
  eyebrow: string
}

/** 可切换的插件 key (核心 'notion' 恒开、无 flag)。key → .env flag 的权威映射
 *  只存在于主进程 (handlers/onboarding.ts PLUGIN_FLAG_MAP, 单测已 pin); 渲染层
 *  只需把勾选状态按 key 透传, 不复制 flag 名以免 SSoT 漂移。 */

export function StepDone({
  plugins,
  backend,
  notionConnected,
  aiConfigured,
  fdaSkipped,
  background,
  onLaunched,
  eyebrow
}: StepDoneProps): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [launched, setLaunched] = useState(false)
  // If complete() succeeds but the main-process window reload never arrives
  // (handler bug / non-Electron harness / reload not triggered), the button
  // would stay disabled "正在启动…" forever — this surfaces a retry escape.
  const [slow, setSlow] = useState(false)
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // attemptId: 标记本次 finalize 提交, settle 时不匹配 (超时已 fire / 重提) 则忽略
  // 迟到结果 (BLOCKER 2)。
  const attemptId = useRef(0)

  useEffect(() => {
    return () => {
      if (reloadTimer.current) clearTimeout(reloadTimer.current)
    }
  }, [])

  const launch = (): void => {
    const id = ++attemptId.current
    setError(null)
    setSlow(false)
    setBusy(true)
    // 核心配置 + 后端已在 StepConfig 的 commitConfig 写过/起过; 这里只写 plugin
    // flag + reload 进 app (finalize)。BLOCKER 2: reload-timeout arm 在调用前;
    // attemptId 丢弃迟到结果。
    if (reloadTimer.current) clearTimeout(reloadTimer.current)
    reloadTimer.current = setTimeout(() => {
      if (id !== attemptId.current) return
      reloadTimer.current = null
      setSlow(true)
      setBusy(false)
    }, 9000)
    void ipc
      .finalize(plugins)
      .then((res) => {
        if (id !== attemptId.current) return // 迟到结果 (超时已 fire / 重提): 忽略
        if (!res?.ok) {
          if (reloadTimer.current) {
            clearTimeout(reloadTimer.current)
            reloadTimer.current = null
          }
          setError(res?.error?.message ?? '没能保存设置，请重试。')
          setBusy(false)
          return
        }
        // On ok the main process reloads the window into the main app — keep the
        // busy "正在启动…" state until that happens (reloadTimer above is the
        // safety net if the reload never arrives).
        setLaunched(true)
        onLaunched()
      })
      .catch((err: unknown) => {
        if (id !== attemptId.current) return
        if (reloadTimer.current) {
          clearTimeout(reloadTimer.current)
          reloadTimer.current = null
        }
        setError(`提交出错：${errorMessage(err)}`)
        setBusy(false)
      })
  }

  const features = enabledPluginNames(plugins)
  const summary: [string, string][] = [
    ['邮件后端', BACKEND_NAME[backend]],
    ['Notion', notionConnected ? '已连接' : '未连接，邮件只保存在本机'],
    ['AI 模型', aiConfigured ? '已保存' : '这次没有设置'],
    ['已开启的功能', features.length > 0 ? features.join('、') : '无']
  ]

  return (
    <div
      className="wiz-body scrollbar-thin step-enter flex flex-col items-center justify-center text-center"
      style={{ minHeight: '100%' }}
    >
      <span
        className="grid place-items-center w-16 h-16 rounded-2xl mb-5"
        style={{
          background: 'rgb(var(--c-accent)/0.12)',
          border: '1px solid rgb(var(--c-accent)/0.3)',
          color: 'rgb(var(--c-accent))'
        }}
      >
        <Icon name="rocket" size={30} />
      </span>
      <div className="eyebrow">{eyebrow}</div>
      <h1 className="wiz-h1" aria-live="polite">
        {error ? '启动失败' : launched ? '设置完成' : '最后一步：启动 MailAgent'}
      </h1>
      <p className="wiz-lede" style={{ textAlign: 'center' }}>
        {launched
          ? '正在打开主窗口。'
          : background
            ? '点下面的按钮进入主窗口。邮件还在后台准备，收件箱可能要过一会儿才有内容。'
            : '点下面的按钮进入主窗口。邮件会在后台继续同步。'}
      </p>
      <div className="flex flex-col gap-2 mt-6 w-full" style={{ maxWidth: 360 }}>
        {fdaSkipped && backend === 'applescript' && (
          <Banner kind="warn">
            还没有授予「完全磁盘访问」权限，MailAgent 暂时读不到 Mail.app 里的邮件。可以在「系统设置
            → 隐私与安全性 → 完全磁盘访问」里打开。
          </Banner>
        )}
        {error && <Banner kind="fail">{error}</Banner>}
        {slow && !error && (
          <Banner kind="warn" icon="clock">
            <div className="font-semibold text-[13px] mb-0.5">启动较慢</div>
            <div className="text-[12.5px] text-ink-fg-1">
              主窗口还没有打开。可以再等一会儿，或点下面的按钮重试。
            </div>
          </Banner>
        )}
        <dl className="ds-card text-[13px] text-left" style={{ padding: '4px 14px' }}>
          {summary.map(([label, value]) => (
            <div key={label} className="flex items-start justify-between gap-4 py-2">
              <dt className="shrink-0 text-ink-fg-2">{label}</dt>
              <dd className="text-right text-ink-fg">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      <button
        className="btn-primary mt-7"
        style={{ padding: '10px 22px' }}
        onClick={launch}
        disabled={busy}
      >
        {busy ? (
          <>
            <Icon name="refresh" size={15} cls="spin" /> 正在启动…
          </>
        ) : (
          <>
            {error || slow ? '重试' : '进入主窗口'} <Icon name="arrowRight" size={15} />
          </>
        )}
      </button>
    </div>
  )
}
