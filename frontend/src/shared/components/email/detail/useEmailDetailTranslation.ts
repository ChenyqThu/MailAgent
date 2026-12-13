// Immersive translation state, queries, mutations, auto-enable, LLM upgrade,
// and alt+t shortcut extracted from EmailDetail.

import { useCallback, useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { useMailApi } from '@shared/hooks/useMailApi'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { qk } from '@shared/lib/queryKeys'
import type { TranslateBatchResult, TranslationSegment } from '@shared/api/types'
import type { TranslateStatus } from '../EmailToolbar'

const llmAgentUpgradeFired = new Set<number>()

function isAbortFailure(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const code = (err as Error & { code?: string }).code
  return err.name === 'AbortError' || code === 'E_ABORTED'
}

interface UseEmailDetailTranslationOpts {
  internalId: number | null
  langIsEn: boolean
  /** 中文邮件：没有译文时 ⌥T 不发起翻译。 */
  langIsZh?: boolean
  /** 草稿没有显示译文的地方，⌥T 也不生效。 */
  isDraft?: boolean
}

export interface EmailDetailTranslationController {
  showTranslation: boolean
  translateError: { code: string; message: string } | null
  hasCache: boolean
  /** 有可以显示的译文，包括没能写进缓存的。 */
  hasSegments: boolean
  isTranslating: boolean
  translateStatus: TranslateStatus
  activeSegments: TranslationSegment[] | null
  toggleTranslation: () => void
  /** 工具栏按钮、⌥T 和 ⌘K 共用：有译文就切换原文 / 译文，没有就开始翻译。 */
  translateOrToggle: () => void
  startTranslate: () => void
  retranslate: () => void
  dismissTranslateError: () => void
}

function translationStateKey(id: number, lang: 'zh' | 'en' = 'zh'): string {
  return `${id}:${lang}`
}

/** Manages bilingual email translation cache, on-demand/retranslate mutations, and shortcut. */
export function useEmailDetailTranslation({
  internalId,
  langIsEn,
  langIsZh = false,
  isDraft = false
}: UseEmailDetailTranslationOpts): EmailDetailTranslationController {
  const mailApi = useMailApi()
  const queryClient = useQueryClient()

  const activeKey = internalId !== null ? translationStateKey(internalId, 'zh') : null
  const [showByKey, setShowByKey] = useState<Record<string, boolean>>({})
  const [errorByKey, setErrorByKey] = useState<
    Record<string, { code: string; message: string } | null>
  >({})
  const [ephemeralByKey, setEphemeralByKey] = useState<Record<string, TranslationSegment[] | null>>(
    {}
  )

  // The cleanup is a real side-effect (renderer → main IPC), so it stays in an effect.
  useEffect(() => {
    const prior = internalId
    return () => {
      if (prior !== null) mailApi.ai.abortTranslate(prior)
    }
  }, [internalId, mailApi])

  // 不加 keepPreviousData: 它驱动 auto-on effect, 旧 cache 不能漏给新邮件.
  const translationCacheQ = useQuery({
    queryKey: qk.email.translation(internalId, 'zh'),
    queryFn: () => mailApi.ai.getCached(internalId as number, 'zh'),
    enabled: internalId !== null,
    staleTime: Infinity,
    retry: false
  })

  const handleTranslateSuccess = useCallback(
    (result: TranslateBatchResult, targetId: number) => {
      const resId = Number.isInteger(result.internalId) ? result.internalId : targetId
      const resLang = result.targetLang === 'en' ? 'en' : 'zh'
      const resKey = translationStateKey(resId, resLang)

      if (result.cacheWriteFailed) {
        setEphemeralByKey((prev) => ({
          ...prev,
          [resKey]: result.segments.length > 0 ? result.segments : null
        }))
        setShowByKey((prev) => ({ ...prev, [resKey]: true }))
        setErrorByKey((prev) => ({
          ...prev,
          [resKey]: {
            code: 'E_CACHE_WRITE_FAILED',
            message: 'Translation cache write failed'
          }
        }))
      } else {
        setErrorByKey((prev) => ({ ...prev, [resKey]: null }))
        setEphemeralByKey((prev) => ({
          ...prev,
          [resKey]: result.cacheKept ? null : result.segments.length > 0 ? result.segments : null
        }))
        setShowByKey((prev) => ({ ...prev, [resKey]: true }))
      }
      // 让结果归属邮件的 cacheQ 重新拉, 保持 source/fetchedAt 等 meta 字段口径一致（不串写当前切换后的邮件）。
      void queryClient.invalidateQueries({
        queryKey: qk.email.translation(resId, resLang)
      })
    },
    [queryClient]
  )

  const handleTranslateError = useCallback((err: unknown, targetId: number) => {
    if (isAbortFailure(err)) return
    const e = err instanceof Error ? err : new Error(String(err))
    const code = (e as Error & { code?: string }).code ?? 'E_UPSTREAM'
    const errKey = translationStateKey(targetId, 'zh')
    setErrorByKey((prev) => ({ ...prev, [errKey]: { code, message: e.message } }))
  }, [])

  const translateMut = useMutation({
    // 失败显示在译文区，用户主动取消时不提示，不需要全局兜底再弹一条。
    meta: { skipErrorFallback: true },
    mutationFn: async (targetId: number) => {
      return mailApi.ai.translateBatch(targetId, 'zh')
    },
    onSuccess: (res, targetId) => handleTranslateSuccess(res, targetId),
    onError: (err, targetId) => handleTranslateError(err, targetId)
  })

  const retranslateMut = useMutation({
    meta: { skipErrorFallback: true },
    mutationFn: async (targetId: number) => {
      await mailApi.ai.deleteCached(targetId, 'zh')
      return mailApi.ai.translateBatch(targetId, 'zh')
    },
    onSuccess: (res, targetId) => handleTranslateSuccess(res, targetId),
    onError: (err, targetId) => handleTranslateError(err, targetId)
  })

  // Cache 命中 + 仍是同一封邮件 → 默认 ON (Path A 让用户打开即看双语)。
  // useRef 防止用户手动 dismiss 后又被 effect 翻回 ON (auto-on 仅触发一次)。
  const autoOnFiredRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (internalId === null || activeKey === null) return
    if (autoOnFiredRef.current.has(activeKey)) return
    const cache = translationCacheQ.data
    if (cache && cache.segments.length > 0 && cache.internalId === internalId) {
      autoOnFiredRef.current.add(activeKey)
      // eslint-disable-next-line react-hooks/set-state-in-effect -- cache 命中+同邮件首次自动开译文（ref guard 仅一次）。响应异步 translationCacheQ 数据，effect 合理；render 期间替代会改触 refs 规则（render 写 ref）。React Compiler 迁移债。
      setShowByKey((prev) => ({ ...prev, [activeKey]: true }))
    }
  }, [activeKey, internalId, translationCacheQ.data])

  // Path A 的 llm_agent 译文覆盖率偏低；英文邮件命中后后台升级成 Path B cache。
  // 不复用 translateMut，避免 loading/toast/showTranslation 等用户可见副作用。
  useEffect(() => {
    if (internalId === null || !langIsEn) return
    const cache = translationCacheQ.data
    if (!cache || cache.source !== 'llm_agent') return
    if (llmAgentUpgradeFired.has(internalId)) return
    llmAgentUpgradeFired.add(internalId)
    void (async () => {
      try {
        await mailApi.ai.translateBatch(internalId, 'zh')
        await queryClient.invalidateQueries({
          queryKey: qk.email.translation(internalId, 'zh')
        })
      } catch (err) {
        console.warn('llm_agent translation cache upgrade failed', err)
      }
    })()
  }, [internalId, langIsEn, mailApi, queryClient, translationCacheQ.data])

  const toggleTranslation = useCallback(() => {
    if (activeKey === null) return
    setShowByKey((prev) => ({ ...prev, [activeKey]: !prev[activeKey] }))
  }, [activeKey])

  const startTranslate = useCallback(() => {
    if (internalId === null || activeKey === null) return
    setErrorByKey((prev) => ({ ...prev, [activeKey]: null }))
    setEphemeralByKey((prev) => ({ ...prev, [activeKey]: null }))
    translateMut.mutate(internalId)
  }, [activeKey, internalId, translateMut])

  const retranslate = useCallback(() => {
    if (internalId === null || activeKey === null) return
    setErrorByKey((prev) => ({ ...prev, [activeKey]: null }))
    setEphemeralByKey((prev) => ({ ...prev, [activeKey]: null }))
    retranslateMut.mutate(internalId)
  }, [activeKey, internalId, retranslateMut])

  const dismissTranslateError = useCallback(() => {
    if (activeKey === null) return
    setErrorByKey((prev) => ({ ...prev, [activeKey]: null }))
  }, [activeKey])

  const showTranslation = activeKey ? Boolean(showByKey[activeKey]) : false
  const translateError = activeKey ? (errorByKey[activeKey] ?? null) : null
  const ephemeralSegments = activeKey ? (ephemeralByKey[activeKey] ?? null) : null

  const rawCache = translationCacheQ.data
  const cache = rawCache && rawCache.internalId === internalId ? rawCache : null
  const cacheSegments = cache && cache.segments.length > 0 ? cache.segments : null
  const resolvedSegments =
    cacheSegments ?? (ephemeralSegments && ephemeralSegments.length > 0 ? ephemeralSegments : null)
  const hasCache = !!cacheSegments
  const hasDisplaySegments = !!resolvedSegments
  const isTranslating =
    (translateMut.isPending && translateMut.variables === internalId) ||
    (retranslateMut.isPending && retranslateMut.variables === internalId)
  // 译文拿到了、只是没写进缓存：照常当「已翻译」，按钮仍是「显示原文」；重试只留在头部提示条上。
  const unsaved = translateError?.code === 'E_CACHE_WRITE_FAILED' && hasDisplaySegments
  const translateStatus: TranslateStatus =
    translateError && !unsaved
      ? 'error'
      : isTranslating
        ? 'loading'
        : showTranslation && hasDisplaySegments
          ? unsaved
            ? 'translatedUnsaved'
            : 'translated'
          : 'idle'

  // 真失败时按钮写的是「重试」，这时重新翻译。
  const canToggle =
    cacheSegments !== null || (hasDisplaySegments && (translateError === null || unsaved))
  const translateOrToggle = useCallback((): void => {
    if (isTranslating) return
    if (canToggle) toggleTranslation()
    else startTranslate()
  }, [isTranslating, canToggle, toggleTranslation, startTranslate])
  const onTranslateKey = useCallback(
    (evt: KeyboardEvent): boolean => {
      if (evt.repeat || internalId === null || (langIsZh && !hasDisplaySegments)) return false
      evt.preventDefault()
      translateOrToggle()
      return true
    },
    [internalId, langIsZh, hasDisplaySegments, translateOrToggle]
  )
  useKeymapShortcut('translate', onTranslateKey, { enabled: !isDraft })

  return {
    showTranslation,
    translateError,
    hasCache,
    hasSegments: hasDisplaySegments,
    isTranslating,
    translateStatus,
    activeSegments: showTranslation && hasDisplaySegments ? resolvedSegments : null,
    toggleTranslation,
    translateOrToggle,
    startTranslate,
    retranslate,
    dismissTranslateError
  }
}
