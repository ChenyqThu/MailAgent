import { request, requestWithMeta } from './http_client'
import type {
  MatterDetailResponse,
  MatterAttentionListResponse,
  MatterAttentionMutationResult,
  MatterBuiltin,
  MatterCreateDraftRequest,
  MatterCreateDraftResponse,
  MatterInbox,
  MatterNotifyLevel,
  MatterNotifyLevelResponse,
  MatterItem,
  MatterItemDispatch,
  MatterItemDispatchListResponse,
  MatterItemsMoveResult,
  MatterListOptions,
  MatterListResponse,
  MatterMutationOptions,
  MatterMutationResult,
  MatterRun,
  MatterRunListResponse,
  MatterRunStartResult,
  MatterTagListResponse,
  MatterTagMutationResult,
  MatterDuplicateCandidate,
  MatterPendingUpdatesResponse,
  MatterRelation,
  MatterProgress,
  MatterResourceAttachment,
  MatterResourceCandidateResult,
  MatterResourceListItem,
  MatterResourceLookupResponse,
  MatterResourceVersionTrail,
  MatterStakeholder,
  MatterSuggestionBulkResult,
  MatterTimelineResponse,
  MatterUpdate,
  MatterUpdateListResponse,
  MatterUpdateUndoResult,
  MattersApi,
  MutationEnvelope
} from './types/matter'
import type {
  MatterItemDepDto,
  MatterItemDepsListData,
  MatterTasksData
} from '@shared/types/openapi.gen'

const DEFAULT_SOURCE = 'desktop_ui'
let fallbackKeyCounter = 0

/** P3 (Matter Chat undo) — the mutation envelope gained an optional `reverses_event_id` on the
 *  Python side (`src/api/schemas/matters.py::MutationEnvelope`, P1 column, D9 today). Kept as a
 *  LOCAL widening of the shared `MutationEnvelope` / `MatterMutationOptions` types because
 *  `api/types/matter.ts` is the cross-language contract mirror (parity gate:
 *  tests/matters/test_matters_contract_parity.py) and this lane must not edit it. */
export type MatterUndoMutationOptions = MatterMutationOptions & {
  /** matter_event id this write reverses — carried straight through to the event row so an undo
   *  is auditable in the timeline (D9). */
  reversesEventId?: number | null
}

type MutationEnvelopeWithUndo = MutationEnvelope & { reverses_event_id?: number | null }

function segment(value: string | number): string {
  return encodeURIComponent(String(value))
}

function uuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  fallbackKeyCounter += 1
  return `matter-${Date.now()}-${fallbackKeyCounter}`
}

function mutation(options: MatterUndoMutationOptions = {}): MutationEnvelopeWithUndo {
  return {
    source: options.source ?? DEFAULT_SOURCE,
    idempotency_key: uuid(),
    expected_version: options.expectedVersion ?? null,
    reason: options.reason ?? null,
    // Only send the key when the caller has one: the Python model is `extra="forbid"` but the
    // field is optional, so an explicit null is legal — still, omitting keeps every pre-P3 write
    // byte-identical on the wire.
    ...(options.reversesEventId != null ? { reverses_event_id: options.reversesEventId } : {})
  }
}

function mutationRequest(
  options: MatterUndoMutationOptions,
  fields: object = {}
): { body: Record<string, unknown>; headers: Record<string, string> } {
  const envelope = mutation(options)
  return {
    body: { ...fields, mutation: envelope },
    headers: { 'Idempotency-Key': envelope.idempotency_key }
  }
}

/**
 * 「继续」一条非正常结束的派发（阶段 3 契约 10.4）。`MattersApi` 是和后端对账的契约镜像，
 * 不在里面加方法，所以单独导出。
 * `extraBudgetUsd`：受阻于每任务上限时追加的预算；`acknowledgeUnknown`：结果未知时用户已核对过。
 * 两个字段不用时不发。
 */
export function resumeDispatch(
  baseUrl: string,
  matterId: string,
  dispatchId: number,
  input: { extraBudgetUsd?: number; acknowledgeUnknown?: boolean } = {},
  options: MatterUndoMutationOptions = {}
): Promise<MatterMutationResult> {
  return request(
    baseUrl,
    'POST',
    `/matters/${segment(matterId)}/item-dispatches/${segment(dispatchId)}/resume`,
    mutationRequest(options, {
      ...(input.extraBudgetUsd !== undefined ? { extra_budget_usd: input.extraBudgetUsd } : {}),
      ...(input.acknowledgeUnknown ? { acknowledge_unknown: true } : {})
    })
  )
}

/** 取收集箱，还没用过就建一个。可以重复调。同 `resumeDispatch`，不进 `MattersApi`。 */
export function openMatterInbox(baseUrl: string): Promise<MatterInbox> {
  return request(baseUrl, 'POST', '/matters/inbox')
}

/**
 * 把行动项移到另一个事项，`targetId` 为 null 就是移进收集箱。有一条不能移就都不移。
 * 同 `resumeDispatch`，不进 `MattersApi`。
 */
export function moveMatterItems(
  baseUrl: string,
  matterId: string,
  itemIds: readonly number[],
  targetId: string | null,
  options: MatterMutationOptions = {}
): Promise<MatterItemsMoveResult> {
  return request(
    baseUrl,
    'POST',
    `/matters/${segment(matterId)}/items/move`,
    mutationRequest(options, { item_ids: itemIds, target_public_id: targetId })
  )
}

/**
 * 撤销助手自动写进任务的结果；能不能撤看派发的 `update_undoable`。后来有人动过的部分留着，
 * 列在返回的 `kept` 里。同 `resumeDispatch`，不进 `MattersApi`。
 */
export function undoAutoAcceptedUpdate(
  baseUrl: string,
  matterId: string,
  updateId: number,
  options: MatterMutationOptions = {}
): Promise<MatterUpdateUndoResult> {
  return request(
    baseUrl,
    'POST',
    `/matters/${segment(matterId)}/updates/${segment(updateId)}/undo`,
    mutationRequest(options)
  )
}

/** 任务是从哪来的：有来源资料看资料，没有就看它是怎么加进来的 */
export type MatterTaskSourceKind =
  | 'email'
  | 'teams'
  | 'calendar'
  | 'file'
  | 'link'
  | 'quick_add'
  | 'manual'

/** 任务页的一条：行动项、阻塞或待解问题，加上所属事项和当前情况 */
export interface MatterTask extends MatterItem {
  matter_public_id: string
  matter_title: string
  matter_builtin: MatterBuiltin | null
  /** 最近一次派发，没派过为 null */
  latest_dispatch: MatterItemDispatch | null
  /** 有没做完的前置任务 */
  blocked: boolean
  source_kind: MatterTaskSourceKind
  waiting_on_name: string | null
  /** 从什么时候开始等这个人；不在等谁时为 null */
  waiting_since: number | null
}

/** `later` 是放到稍后、还没到时间的建议；没做完的超过上限时 `truncated` 为真 */
export type MatterTaskList = Pick<MatterTasksData, 'later' | 'truncated'> & {
  items: MatterTask[]
}

/** 全部进行中事项的任务（任务页）。同 `resumeDispatch`，不进 `MattersApi`。 */
export function listMatterTasks(baseUrl: string): Promise<MatterTaskList> {
  return request<MatterTaskList>(baseUrl, 'GET', '/matters/tasks')
}

/** 本事项里活着的前置依赖（阶段 3 契约 9.3）。同 `resumeDispatch`，不进 `MattersApi`。 */
export async function listItemDeps(
  baseUrl: string,
  matterId: string
): Promise<MatterItemDepsListData['items']> {
  const data = await request<MatterItemDepsListData>(
    baseUrl,
    'GET',
    `/matters/${segment(matterId)}/item-deps`
  )
  return data.items
}

/** 给行动项加一个前置；重复添加返回已有的那一行。 */
export function addItemDep(
  baseUrl: string,
  matterId: string,
  input: { itemId: number; dependsOnItemId: number },
  options: MatterUndoMutationOptions = {}
): Promise<MatterMutationResult & { dep?: MatterItemDepDto | null }> {
  return request(
    baseUrl,
    'POST',
    `/matters/${segment(matterId)}/item-deps`,
    mutationRequest(options, {
      item_id: input.itemId,
      depends_on_item_id: input.dependsOnItemId
    })
  )
}

/** 解除一条依赖（软删）。 */
export function removeItemDep(
  baseUrl: string,
  matterId: string,
  depId: number,
  options: MatterUndoMutationOptions = {}
): Promise<MatterMutationResult> {
  return request(
    baseUrl,
    'DELETE',
    `/matters/${segment(matterId)}/item-deps/${segment(depId)}`,
    mutationRequest(options)
  )
}

export function createMattersApi(baseUrl: string): MattersApi {
  return {
    async list(options: MatterListOptions = {}): Promise<MatterListResponse> {
      // `meta.total`（分页截断前的总行数）随 envelope 走，`request()` 会剥掉 —— 这里用
      // requestWithMeta 抬进返回值（V3-07 列表头「范围总数」）。meta 缺失（老服务端 /
      // 测试桩）落 null，读侧按「未知」处理，不硬造数字。
      const { data, meta } = await requestWithMeta<MatterListResponse>(baseUrl, 'GET', '/matters', {
        query: {
          q: options.q,
          status: options.status,
          health: options.health,
          priority: options.priority,
          type: options.type,
          tag: options.tag,
          view: options.view,
          archived: options.archived,
          deleted: options.deleted,
          cursor: options.cursor,
          limit: options.limit,
          sort: options.sort
        }
      })
      return { ...data, total: typeof meta.total === 'number' ? meta.total : null }
    },

    create(input, options = {}): Promise<MatterMutationResult> {
      return request(baseUrl, 'POST', '/matters', mutationRequest(options, input))
    },

    createDraft(
      input: MatterCreateDraftRequest,
      signal?: AbortSignal
    ): Promise<MatterCreateDraftResponse> {
      return request(baseUrl, 'POST', '/matters/create-draft', { body: input, signal })
    },

    async duplicateCandidates(input): Promise<MatterDuplicateCandidate[]> {
      const result = await request<{ items: MatterDuplicateCandidate[] }>(
        baseUrl,
        'POST',
        '/matters/duplicate-candidates',
        { body: input }
      )
      return result.items
    },

    listTags(): Promise<MatterTagListResponse> {
      return request(baseUrl, 'GET', '/matters/tags')
    },

    setTagStyle(name, input, options = {}): Promise<MatterTagMutationResult> {
      return request(
        baseUrl,
        'PUT',
        `/matters/tags/${segment(name)}`,
        mutationRequest(options, input)
      )
    },

    renameTag(name, nextName, options = {}): Promise<MatterTagMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/tags/${segment(name)}/rename`,
        mutationRequest(options, { name: nextName })
      )
    },

    deleteTag(name, options = {}): Promise<MatterTagMutationResult> {
      return request(baseUrl, 'DELETE', `/matters/tags/${segment(name)}`, {
        ...mutationRequest(options),
        keepalive: true
      })
    },

    get(matterId, include = []): Promise<MatterDetailResponse> {
      return request(baseUrl, 'GET', `/matters/${segment(matterId)}`, {
        query: { include: include.length > 0 ? include.join(',') : undefined }
      })
    },

    patch(matterId, input, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'PATCH',
        `/matters/${segment(matterId)}`,
        mutationRequest(options, input)
      )
    },

    archive(matterId, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/archive`,
        mutationRequest(options)
      )
    },

    reopen(matterId, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/reopen`,
        mutationRequest(options)
      )
    },

    trash(matterId, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/trash`,
        mutationRequest(options)
      )
    },

    restore(matterId, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/restore`,
        mutationRequest(options)
      )
    },

    permanentDelete(matterId, confirmation, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'DELETE',
        `/matters/${segment(matterId)}/trash`,
        mutationRequest(options, { confirmation })
      )
    },

    async listItems(matterId, options = {}): Promise<MatterItem[]> {
      const result = await request<{ items: MatterItem[] }>(
        baseUrl,
        'GET',
        `/matters/${segment(matterId)}/items`,
        {
          query: {
            kind: options.kind,
            status: options.status,
            include_deleted: options.includeDeleted
          }
        }
      )
      return result.items
    },

    createItem(matterId, input, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/items`,
        mutationRequest(options, input)
      )
    },

    patchItem(matterId, itemId, input, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'PATCH',
        `/matters/${segment(matterId)}/items/${segment(itemId)}`,
        mutationRequest(options, input)
      )
    },

    deleteItem(matterId, itemId, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'DELETE',
        `/matters/${segment(matterId)}/items/${segment(itemId)}`,
        mutationRequest(options)
      )
    },

    restoreItem(matterId, itemId, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/items/${segment(itemId)}/restore`,
        mutationRequest(options)
      )
    },

    // ── 行动项执行契约（task 08-25 批次 3）───────────────────────────────────────
    // 三个写动作**不传** `expectedVersion`：服务端对它们 `require_version=False`（例外面
    // 只认识派发行、拿不到事项版本号）。传 null 与省略在 wire 上等价，`mutationRequest`
    // 的默认值已经是 null。

    async listItemDispatches(matterId, options = {}): Promise<MatterItemDispatch[]> {
      const result = await request<{ items: MatterItemDispatch[] }>(
        baseUrl,
        'GET',
        `/matters/${segment(matterId)}/item-dispatches`,
        { query: { item_id: options.itemId } }
      )
      return result.items
    },

    listLiveItemDispatches(options = {}): Promise<MatterItemDispatchListResponse> {
      return request(baseUrl, 'GET', '/matters/item-dispatches', {
        // `state` 是逗号分隔的执行态；省略 = 服务端默认的「等我回答 / 挂了」两态。
        // 🔴 不在这里抄一份默认值：抄了就是第二处会漂的词表。
        query: {
          state: options.states && options.states.length > 0 ? options.states.join(',') : undefined,
          limit: options.limit
        }
      })
    },

    dispatchItem(matterId, itemId, input, options = {}): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/items/${segment(itemId)}/dispatch`,
        mutationRequest(options, input)
      )
    },

    answerItemDispatch(matterId, dispatchId, text, options = {}): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/item-dispatches/${segment(dispatchId)}/answer`,
        mutationRequest(options, { text })
      )
    },

    cancelItemDispatch(matterId, dispatchId, options = {}): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/item-dispatches/${segment(dispatchId)}/cancel`,
        // 取消走延迟提交，撤销窗口没过就关窗时请求在 pagehide 里发出。
        { ...mutationRequest(options), keepalive: true }
      )
    },

    async listProgress(matterId, options = {}): Promise<MatterProgress[]> {
      const result = await request<{ items: MatterProgress[] }>(
        baseUrl,
        'GET',
        `/matters/${segment(matterId)}/progress`,
        {
          query: {
            kind: options.kind,
            include_deleted: options.includeDeleted,
            limit: options.limit
          }
        }
      )
      return result.items
    },

    createProgress(matterId, input, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/progress`,
        mutationRequest(options, input)
      )
    },

    patchProgress(matterId, progressId, input, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'PATCH',
        `/matters/${segment(matterId)}/progress/${segment(progressId)}`,
        mutationRequest(options, input)
      )
    },

    deleteProgress(matterId, progressId, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'DELETE',
        `/matters/${segment(matterId)}/progress/${segment(progressId)}`,
        mutationRequest(options)
      )
    },

    restoreProgress(matterId, progressId, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/progress/${segment(progressId)}/restore`,
        mutationRequest(options)
      )
    },

    async listResources(matterId, options = {}): Promise<MatterResourceListItem[]> {
      const result = await request<{ items: MatterResourceListItem[] }>(
        baseUrl,
        'GET',
        `/matters/${segment(matterId)}/resources`,
        {
          query: {
            kind: options.kind,
            pinned: options.pinned,
            access_policy: options.accessPolicy,
            sub_state: options.subState,
            include_unavailable: options.includeUnavailable
          }
        }
      )
      return result.items
    },

    listResourceVersions(matterId, resourceId, options = {}): Promise<MatterResourceVersionTrail> {
      return request(
        baseUrl,
        'GET',
        `/matters/${segment(matterId)}/resources/${resourceId}/versions`,
        { query: { limit: options.limit } }
      )
    },

    linkResource(matterId, input, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/resources`,
        mutationRequest(options, input)
      )
    },

    patchResource(matterId, resourceId, input, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'PATCH',
        `/matters/${segment(matterId)}/resources/${segment(resourceId)}`,
        mutationRequest(options, input)
      )
    },

    unlinkResource(matterId, resourceId, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'DELETE',
        `/matters/${segment(matterId)}/resources/${segment(resourceId)}`,
        mutationRequest(options)
      )
    },

    restoreResource(matterId, resourceId, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/resources/${segment(resourceId)}/restore`,
        mutationRequest(options)
      )
    },

    bulkResolveResourceSuggestions(matterId, input, options): Promise<MatterSuggestionBulkResult> {
      return request(baseUrl, 'POST', `/matters/${segment(matterId)}/resource-suggestions/bulk`, {
        ...mutationRequest(options, { action: input.action, resource_ids: input.resourceIds }),
        // 忽略是延迟提交的，关窗时才发出也要送到。
        keepalive: true
      })
    },

    // `discoverResourceSuggestions`（关键词命中式外扩检索）已随 task 08-25 整条退役 ——
    // 端点 `POST /{id}/resource-suggestions/discover` 也没了。资料推荐现在只有两条来源：
    // 跟进 run 的提案 `resource` change、对话里 agent 检索后的 `matter_resource_mutate`。
    listResourceCandidates(matterId, options = {}): Promise<MatterResourceCandidateResult> {
      return request(baseUrl, 'GET', `/matters/${segment(matterId)}/resource-candidates`, {
        query: { limit: options.limit }
      })
    },

    async listResourceAttachments(matterId, options = {}): Promise<MatterResourceAttachment[]> {
      const result = await request<{ items: MatterResourceAttachment[] }>(
        baseUrl,
        'GET',
        `/matters/${segment(matterId)}/resource-attachments`,
        { query: { limit: options.limit } }
      )
      return result.items
    },

    async listRelations(matterId, options = {}): Promise<MatterRelation[]> {
      const result = await request<{ items: MatterRelation[] }>(
        baseUrl,
        'GET',
        `/matters/${segment(matterId)}/relations`,
        { query: { direction: options.direction } }
      )
      return result.items
    },

    createRelation(matterId, input, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/relations`,
        mutationRequest(options, input)
      )
    },

    deleteRelation(matterId, relationId, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'DELETE',
        `/matters/${segment(matterId)}/relations/${segment(relationId)}`,
        mutationRequest(options)
      )
    },

    async listStakeholders(matterId, options = {}): Promise<MatterStakeholder[]> {
      const result = await request<{ items: MatterStakeholder[] }>(
        baseUrl,
        'GET',
        `/matters/${segment(matterId)}/stakeholders`,
        {
          query: {
            waiting_only: options.waitingOnly,
            include_deleted: options.includeDeleted
          }
        }
      )
      return result.items
    },

    createStakeholder(matterId, input, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/stakeholders`,
        mutationRequest(options, input)
      )
    },

    patchStakeholder(matterId, stakeholderId, input, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'PATCH',
        `/matters/${segment(matterId)}/stakeholders/${segment(stakeholderId)}`,
        mutationRequest(options, input)
      )
    },

    deleteStakeholder(matterId, stakeholderId, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'DELETE',
        `/matters/${segment(matterId)}/stakeholders/${segment(stakeholderId)}`,
        mutationRequest(options)
      )
    },

    restoreStakeholder(matterId, stakeholderId, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/stakeholders/${segment(stakeholderId)}/restore`,
        mutationRequest(options)
      )
    },

    reorderStakeholders(matterId, items, options): Promise<MatterMutationResult> {
      // 🔴 一次拖拽 = 一个请求。逐条 patchStakeholder 的话第 2 个必撞 E_VERSION_CONFLICT
      //    （拖一行会同时改被拖的那行 + 让位的所有行）。
      return request(
        baseUrl,
        'PUT',
        `/matters/${segment(matterId)}/stakeholders/order`,
        mutationRequest(options, { items })
      )
    },

    // W-C 全局干系人库两个只读端点已随通讯录 WP3 退役（picker 改读 contactsApi.list）。

    lookupResourceLinks(provider, keys): Promise<MatterResourceLookupResponse> {
      return request(baseUrl, 'GET', '/matters/links/by-resource', {
        query: { provider, keys: keys.join(',') }
      })
    },

    timeline(matterId, cursor, limit = 50): Promise<MatterTimelineResponse> {
      return request(baseUrl, 'GET', `/matters/${segment(matterId)}/timeline`, {
        query: { cursor, limit }
      })
    },

    addNote(matterId, input, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/notes`,
        mutationRequest(options, input)
      )
    },
    listRuns(matterId): Promise<MatterRunListResponse> {
      return request(baseUrl, 'GET', `/matters/${segment(matterId)}/runs`)
    },
    async getRun(matterId, runId): Promise<MatterRun> {
      const result = await request<{ run: MatterRun }>(
        baseUrl,
        'GET',
        `/matters/${segment(matterId)}/runs/${segment(runId)}`
      )
      return result.run
    },
    startRun(matterId, options): Promise<MatterRunStartResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/runs`,
        mutationRequest(options)
      )
    },
    cancelRun(matterId, runId): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/runs/${segment(runId)}/cancel`,
        mutationRequest({ expectedVersion: null })
      )
    },
    listUpdates(matterId, reviewStatus): Promise<MatterUpdateListResponse> {
      return request(baseUrl, 'GET', `/matters/${segment(matterId)}/updates`, {
        query: { review_status: reviewStatus }
      })
    },
    async getUpdate(matterId, updateId): Promise<MatterUpdate> {
      const result = await request<{ update: MatterUpdate }>(
        baseUrl,
        'GET',
        `/matters/${segment(matterId)}/updates/${segment(updateId)}`
      )
      return result.update
    },
    listPendingUpdates(): Promise<MatterPendingUpdatesResponse> {
      return request(baseUrl, 'GET', '/matters/updates', {
        query: { review_status: 'pending' }
      })
    },
    acceptUpdate(matterId, updateId, input, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/updates/${segment(updateId)}/accept`,
        mutationRequest(options, input)
      )
    },
    rejectUpdate(matterId, updateId, reason, options): Promise<MatterMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/updates/${segment(updateId)}/reject`,
        mutationRequest(options, { reason })
      )
    },
    listAttention(state = 'open', kind): Promise<MatterAttentionListResponse> {
      return request(baseUrl, 'GET', '/matters/attention', { query: { state, kind } })
    },
    listMatterAttention(matterId, state = 'open', kind): Promise<MatterAttentionListResponse> {
      return request(baseUrl, 'GET', `/matters/${segment(matterId)}/attention`, {
        query: { state, kind }
      })
    },
    resolveAttention(matterId, signalId): Promise<MatterAttentionMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/attention/${segment(signalId)}/resolve`,
        mutationRequest({ expectedVersion: null })
      )
    },
    snoozeAttention(matterId, signalId, input): Promise<MatterAttentionMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/attention/${segment(signalId)}/snooze`,
        mutationRequest({ expectedVersion: null }, input)
      )
    },
    dismissAttention(matterId, signalId, reason): Promise<MatterAttentionMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/attention/${segment(signalId)}/dismiss`,
        mutationRequest({ expectedVersion: null }, reason ? { reason } : {})
      )
    },
    reopenAttention(matterId, signalId): Promise<MatterAttentionMutationResult> {
      return request(
        baseUrl,
        'POST',
        `/matters/${segment(matterId)}/attention/${segment(signalId)}/reopen`,
        mutationRequest({ expectedVersion: null })
      )
    },
    getNotifyLevel(): Promise<MatterNotifyLevelResponse> {
      return request(baseUrl, 'GET', '/matters/notify-level')
    },
    setNotifyLevel(level: MatterNotifyLevel): Promise<MatterNotifyLevelResponse> {
      return request(baseUrl, 'PUT', '/matters/notify-level', { body: { level } })
    }
  }
}

// ── Matter Chat (P3) ───────────────────────────────────────────────────────────────────────────
// The two endpoints the chat panel owns (lane ②: routers/matters.py :186 / :197) plus the undo
// executor remain a separate API surface because they serve Matter Chat rather than aggregate CRUD.

/** Bounded matter projection served by `GET /matters/{public_id}/context-snapshot` (D5). Fields
 *  mirror `MatterService.context_snapshot`; everything is already capped server-side (items ≤50,
 *  stakeholders ≤20, pinned resources ≤10 with ≤2000-char excerpts, events ≤30). */
export interface MatterContextSnapshotPayload {
  matter: {
    id: number
    public_id: string
    title: string
    type: string | null
    tags: string[]
    status: string
    health: string
    priority: string
    due_at: number | null
    waiting_context: Record<string, unknown> | null
    /** v61：背景与目标是两个独立字段。 */
    background: string
    goal: string
    /** 完成标志（0813 轮 3 O2）：owner 定义的「怎样算做完」。旧后端不发 ⇒ optional。 */
    goal_checks?: Array<{ t: string; done: boolean }>
    current_summary: string | null
    version: number
    summary_accepted_at: number | null
  }
  items: Array<Record<string, unknown>>
  stakeholders: Array<Record<string, unknown>>
  resources: Array<{
    id: number
    kind: string
    provider: string
    external_key: string
    title: string | null
    canonical_url: string | null
    revision: string | null
    access_policy: string
    metadata: Record<string, unknown>
    excerpt: string | null
  }>
  /** 🔴 `resources` 上面那个数组是**投影**（pinned 或未确认的 agent 建议），不是「这个事项
   *  有多少资料」。这里是不受该投影限制的真实计数 —— 判断「缺不缺上下文」必须用它，
   *  用 `resources.length === 0` 会形成自噬循环（把 agent 建议全确认掉 ⇒ 投影归零 ⇒
   *  弹缺上下文卡 ⇒ 外扩灌垃圾）。旧后端不发此字段 ⇒ optional。 */
  resource_counts?: {
    linked_resources: number
    confirmed_resources: number
    unconfirmed_suggestions: number
  }
  events: Array<{
    kind: string
    happened_at: number
    actor_kind: string
    summary: string
  }>
}

/** The `undo` descriptor a matter write tool returns (service.py `_undo_descriptor`). */
export interface MatterUndoDescriptor {
  tool: string
  input: Record<string, unknown>
  label: string
}

/** A resolved undo → one REST call. Split out from the executor so the tool→REST mapping is a
 *  pure function with its own unit test (the executor is just `request()` + envelope). */
export interface MatterUndoRequest {
  method: 'POST' | 'PATCH' | 'DELETE'
  /** Path relative to the api base (already URL-encoded). */
  path: string
  /** Body fields sent alongside the mutation envelope. */
  fields: Record<string, unknown>
  expectedVersion: number | null
  reversesEventId: number | null
}

export interface MatterChatApi {
  contextSnapshot(matterId: string): Promise<MatterContextSnapshotPayload>
  /** Execute one undo descriptor (renderer-direct REST, no LLM). Resolves to the mutation result;
   *  rejects with `Error & {code}` — `E_VERSION_CONFLICT` on a real conflict (matter-level writes
   *  are strict CAS; child-entity paths auto-rebase merely-stale versions server-side since 0813). */
  applyUndo(
    descriptor: MatterUndoDescriptor,
    options?: MatterMutationOptions
  ): Promise<MatterMutationResult>
}

function asRecord(value: unknown): Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function asPositiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null
}

/** child-entity undo shapes are structurally identical across item / resource / stakeholder /
 *  relation — one mapper, four collection names + four id/create-payload keys. */
function resolveChildUndo(
  publicId: string,
  collection: 'items' | 'progress' | 'resources' | 'stakeholders' | 'relations',
  idKey: string,
  createKey: string,
  createOperation: 'create' | 'link',
  deleteOperation: 'delete' | 'unlink',
  input: Record<string, unknown>
): Pick<MatterUndoRequest, 'method' | 'path' | 'fields'> | null {
  const base = `/matters/${segment(publicId)}/${collection}`
  const operation = input.operation
  if (operation === createOperation) {
    const fields = asRecord(input[createKey])
    // resource link may carry a bare resource_id instead of a full resource payload.
    const resourceId = asPositiveInt(input[idKey])
    return {
      method: 'POST',
      path: base,
      fields:
        Object.keys(fields).length > 0 ? fields : resourceId != null ? { [idKey]: resourceId } : {}
    }
  }
  const childId = asPositiveInt(input[idKey])
  if (childId == null) return null
  const childPath = `${base}/${segment(childId)}`
  if (operation === 'update')
    return { method: 'PATCH', path: childPath, fields: asRecord(input.patch) }
  if (operation === deleteOperation) return { method: 'DELETE', path: childPath, fields: {} }
  if (operation === 'restore') return { method: 'POST', path: `${childPath}/restore`, fields: {} }
  return null
}

/**
 * Map an undo descriptor onto the REST call that performs it. Returns null for a descriptor this
 * client cannot execute (unknown tool / operation / missing child id) — the caller surfaces that as
 * a plain failure rather than firing a half-understood write.
 *
 * 🔴 The tool→REST table mirrors `ai-gateway/python/domainClient.ts` (the gateway's own matter
 * methods); both talk to the SAME `/api/matters/*` routes, and the undo path deliberately does NOT
 * go through the model.
 */
export function resolveMatterUndoRequest(
  descriptor: MatterUndoDescriptor
): MatterUndoRequest | null {
  const input = asRecord(descriptor.input)
  const publicId = typeof input.public_id === 'string' ? input.public_id : ''
  if (publicId.length === 0) return null
  const expectedVersion = asPositiveInt(input.expected_version)
  const reversesEventId = asPositiveInt(input.reverses_event_id)
  const operation = input.operation

  let resolved: Pick<MatterUndoRequest, 'method' | 'path' | 'fields'> | null = null
  if (descriptor.tool === 'matter_update') {
    const path = `/matters/${segment(publicId)}`
    if (operation === 'patch') {
      resolved = { method: 'PATCH', path, fields: asRecord(input.patch) }
    } else if (
      operation === 'archive' ||
      operation === 'reopen' ||
      operation === 'trash' ||
      operation === 'restore'
    ) {
      resolved = { method: 'POST', path: `${path}/${operation}`, fields: {} }
    }
  } else if (descriptor.tool === 'matter_item_mutate' && operation === 'move') {
    resolved = {
      method: 'POST',
      path: `/matters/${segment(publicId)}/items/move`,
      fields: { item_ids: input.item_ids, target_public_id: input.target_public_id }
    }
  } else if (descriptor.tool === 'matter_item_mutate') {
    resolved = resolveChildUndo(publicId, 'items', 'item_id', 'item', 'create', 'delete', input)
  } else if (descriptor.tool === 'matter_progress_mutate') {
    // 进展的 undo 与 item 同形（create/update/delete/restore + 行 id），路径段就是 `progress`
    // （REST 是 `/matters/{id}/progress/{pid}`，没有复数变形）。
    resolved = resolveChildUndo(
      publicId,
      'progress',
      'progress_id',
      'progress',
      'create',
      'delete',
      input
    )
  } else if (descriptor.tool === 'matter_resource_mutate') {
    resolved = resolveChildUndo(
      publicId,
      'resources',
      'resource_id',
      'resource',
      'link',
      'unlink',
      input
    )
  } else if (descriptor.tool === 'matter_stakeholder_mutate') {
    resolved = resolveChildUndo(
      publicId,
      'stakeholders',
      'stakeholder_id',
      'stakeholder',
      'create',
      'delete',
      input
    )
  } else if (descriptor.tool === 'matter_relation_mutate') {
    resolved = resolveChildUndo(
      publicId,
      'relations',
      'relation_id',
      'relation',
      'create',
      'delete',
      input
    )
  }
  if (resolved === null) return null
  return { ...resolved, expectedVersion, reversesEventId }
}

/**
 * G-33 —— 从一次写操作的返回里读出 undo descriptor。
 *
 * 服务端 `_mutation(...)` 恒发 `undo` 键（没有反向操作时为 `null`），但 `MatterMutationResult`
 * 是跨语言契约镜像（parity gate: `tests/matters/test_matters_contract_parity.py`），P3 已经立过
 * 「本仓这一侧只做局部加宽、不改镜像文件」的先例（见本文件顶部 `MatterUndoMutationOptions`）。
 * 这里沿用同一条纪律：不改类型，改成运行时读 + 结构校验。
 *
 * 🔴 校验不是形式主义 —— 交出去的 descriptor 会被原样执行成一次真实写入。tool/label 必须是
 * 非空字符串、input 必须是对象，任何一项不符就当作"这次操作没有反向操作"（返回 null），
 * 而不是半懂不懂地发一个请求出去。
 */
export function readMatterUndoDescriptor(result: unknown): MatterUndoDescriptor | null {
  const undo = asRecord(result).undo
  if (undo == null) return null
  const record = asRecord(undo)
  const tool = typeof record.tool === 'string' ? record.tool : ''
  const label = typeof record.label === 'string' ? record.label : ''
  if (tool.length === 0 || label.length === 0) return null
  if (record.input == null || typeof record.input !== 'object' || Array.isArray(record.input)) {
    return null
  }
  const descriptor: MatterUndoDescriptor = {
    tool,
    label,
    input: record.input as Record<string, unknown>
  }
  // 🔴 「后端给了 descriptor」≠「这个客户端执行得了」：`resolveMatterUndoRequest` 认不出的
  // tool/operation 会在点下去那一刻才失败。宁可不显示撤销按钮，也不显示一个点了报错的。
  return resolveMatterUndoRequest(descriptor) === null ? null : descriptor
}

export function createMatterChatApi(baseUrl: string): MatterChatApi {
  return {
    contextSnapshot(matterId): Promise<MatterContextSnapshotPayload> {
      return request(baseUrl, 'GET', `/matters/${segment(matterId)}/context-snapshot`)
    },

    applyUndo(descriptor, options = {}): Promise<MatterMutationResult> {
      const resolved = resolveMatterUndoRequest(descriptor)
      if (resolved === null) {
        return Promise.reject(
          Object.assign(new Error(`unsupported undo descriptor: ${descriptor.tool}`), {
            code: 'E_INVALID_ARG'
          })
        )
      }
      return request(
        baseUrl,
        resolved.method,
        resolved.path,
        mutationRequest(
          {
            ...options,
            expectedVersion: resolved.expectedVersion,
            reversesEventId: resolved.reversesEventId
          },
          resolved.fields
        )
      )
    }
  }
}
