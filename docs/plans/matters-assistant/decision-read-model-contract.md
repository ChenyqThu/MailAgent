# 决策读模型契约：`GET /api/decisions`

**状态**：冻结 v1，供 0-6b 实现。改动本文件中的任何字段、取值或判据，需要编排者同意，并同步改 0-6b 的测试。
**代码基线**：`feat/matters-stage0-foundation` 的 `0de6a0e0`。文中的行号一律按这个提交（`git show 0de6a0e0:<路径>`）取；标了「HEAD」的也是指它。
**下游**：0-6b（后端实现）、阶段 1A `DecisionCard`、阶段 1B「今天」页切换、之后的 MCP 工具和托盘。
**上游**：`docs/plans/matters-assistant/design.md` 6.5、7.2、7.4、7.8 节；`docs/plans/matters-assistant/handoff.md` 第 4 节 0-6。

---

## 0. 结论

- 新增一个只读接口 `GET /api/decisions`。它把四类现有待办（待审提案、事项提醒、行动项派发的提问、工具审批）按统一形状一次返回，不写库，不触发任何对外动作。
- 四类的 `kind` 取原型里已有的英文标识：`review`、`reminder`、`answer`、`approve`。「批准动作」有两个来源，用 `approve.approval_source` 区分：`agent_run`（无人值守运行）和 `chat_session`（手动聊天会话，现在没有任何地方聚合它）。
- 卡片 `id` 沿用前端 `todayGroups.ts` 的 `{source}:{主键}`，只为手动聊天审批新增 `chat:{session_id}:{paused_at_ms}`。同一条待办多次请求 `id` 不变。
- 每条卡片有一个分桶 `bucket`：`waiting`（等你处理）或 `expired`（已过期）。这正好对应「今天」页「等你拍板」一节的两组。
- 是否还能作答用 `answerable`（`yes` / `no` / `unknown`）加原因码表示。手动聊天审批在 Gateway 不可达时一律是 `unknown`，既不表示成「可以批准」，也不表示成「已失效」。
- 返回里没有任何能直接完成审批或发送的东西：不带 `approvalId`、`toolCallId`、令牌、工具参数和参数预览。作答入口只说明「去调用现有哪个接口、带哪些标识」，现有接口的校验一条不变。
- 排序：先分桶，`waiting` 组内按紧急程度、等待时长、事项优先级、`id`；`expired` 组内按时刻倒序。
- 一次返回全部，`limit` 默认 200、上限 500；超出时 `has_more=true`。不做游标分页。
- 某一个来源读失败时，接口照常返回其余来源，并在 `sources` 里逐个标出状态。
- 本阶段不新增 SSE 事件。前端订阅四个现有事件重新请求；手动聊天审批没有后端事件，用 Electron 现有的 `chat:turn-persisted` 广播加 90 秒轮询兜底。

---

## 1. 范围

本阶段（0-6b）做：

- `GET /api/decisions` 只读接口，按第 4 节的形状返回四类待办。
- 后端聚合模块，实现第 3、5、6、7、8、10 节的判据。
- 补齐五道闸要求的登记（第 11 节）。

本阶段不做，以及留到哪个阶段：

| 不做的事 | 留到 | 依据 |
|---|---|---|
| 物理表 `matter_decision` | 读模型稳定之后（`design.md` 7.2「决策表分两步迁移」的第二步） | `design.md` 7.2 |
| 统一作答接口 `POST /api/decisions/{id}/answer`、`/aside` | 与物理表同一阶段 | `design.md` 7.4、7.8 |
| 块结构 `blocks_json`、`options_json`、`recommended` | 与物理表同一阶段 | `design.md` 7.2、7.4 |
| `decision.changed` SSE 事件 | 与物理表同一阶段 | `design.md` 7.8 |
| 按 `dedupe_key` 合并同一事项同一类型的卡片 | 与物理表同一阶段（现有来源没有 `dedupe_key`） | 第 7.2 节 |
| 「发送草稿」「开始建议」「确认关闭」三类卡片 | 这三类的来源还不存在 | `design.md` 6.5 |
| 「今天」页切换到本接口 | 阶段 1B | `handoff.md` 第 4 节 |
| MCP 工具 `mailagent_decision_list` | 之后的阶段，需另定密钥 scope | `design.md` 7.8 |
| 失败的运行和失败的派发 | 不进读模型（不是待你拍板的事），留在「今天」页「智能体产出」一节，仍走现有接口 | 第 13 节 R-09、R-13 |

---

## 2. 卡片身份

### 2.1 格式

`id` 是字符串，格式 `{source}:{key}`。

| `source` 前缀 | `key` | 对应来源主键 | 与前端现状 |
|---|---|---|---|
| `proposal` | `matter_update.id` | 待审提案 | 相同，`todayGroups.ts:320` |
| `signal` | `matter_attention.id` | 事项提醒 | 相同，`todayGroups.ts:351` |
| `dispatch` | `matter_item_dispatch.id` | 行动项派发 | 相同，`todayGroups.ts:412` |
| `run` | `async_jobs.job_id` | 无人值守运行 | 相同，`todayGroups.ts:277` |
| `chat` | `{session_id}:{paused_at_ms}` | 手动聊天审批：`ai_chat_sessions.id` 和暂停标记的 `pausedAt` | 新增，前端现在没有这一类 |

示例：`proposal:77`、`signal:501`、`dispatch:31`、`run:1204`、`chat:88:1766123456789`。

### 2.2 稳定性

- `id` 只由来源主键推出，不含时间、排序位置或请求参数。同一条待办多次请求，`id` 不变。
- 手动聊天的暂停标记是「保留最新」：同一会话再次暂停会覆盖标记并换一个 `pausedAt`（`frontend/src/ai-gateway/chatRunPersist.ts:193-213`，`frontend/src/electron/main/chat_db/sessions.ts:595-604`）。所以再次暂停得到新的 `id`，这是期望行为：那是另一次审批。
- `id` 里不放 `approvalId` 和 `toolCallId`。`approvalId` 能直接驱动 Gateway 的 `/api/ai/approval/decide`（`frontend/src/shared/assistant/approvalRecordClient.ts:163-180`），属于第 12 节禁止暴露的句柄。
- 消费方把 `id` 当不透明字符串，不解析。深链 `mailagent://decision/{id}` 需要对 `id` 做 URL 编码（含 `:`）。

### 2.3 与以后物理表的关系

物理表 `matter_decision` 建成后，表有自己的整数主键；本契约的 `id` 字符串存进该表的来源引用列（列名待物理表阶段定），作为「这张卡来自哪条现有待办」的唯一键。接口返回的 `id` 届时如何变化，由物理表阶段的契约定；本阶段的消费方不得假设 `id` 是整数。

---

## 3. 四种类型与来源

| `kind` | 中文名 | 来源 | 进入读模型的条件 | 代码依据 |
|---|---|---|---|---|
| `review` | 审阅改动 | `matter_update` | `review_status='pending'` 且 `is_stale=0`，所属事项 `deleted_at IS NULL AND archived_at IS NULL` | `src/matters/repository.py:451-457`（HEAD）；`todayGroups.ts:305-307` |
| `reminder` | 处理提醒 | `matter_attention` | `state='open'`，所属事项未删除、未归档 | `src/matters/attention.py:164-196`（HEAD，`184` 行）；`todayGroups.ts:345-346` |
| `answer` | 回答问题 | `matter_item_dispatch` | `state='awaiting_input'`；只取每条行动项最新的一次派发；事项未删除、未归档；行动项未删除 | `src/matters/repository.py:262-297`（HEAD，`294-296` 行）；`todayGroups.ts:160-161` |
| `approve` | 批准动作 | `async_jobs`（`approval_source='agent_run'`） | `job_type='agent_run'` 的最近 100 条中，派生读态为 `paused_pending` 或 `paused_expired` | `src/api/routers/agent_runs.py:1115`、`src/agents/run_state.py:55-108`；`useTodayData.ts:43,80-87`；`todayGroups.ts:132-138` |
| `approve` | 批准动作 | `ai_chat_sessions.paused_marker_json`（`approval_source='chat_session'`） | 见第 3.2 节 | `frontend/src/shared/chat_model.ts:241-254`；`src/chat/db.py:61-66` |

各来源的读取约束：

- 一律直接读库，不调用会写库的服务方法。不调用 `AttentionService.reconcile`（会写 `matter_attention`），不调用任何带幂等键的写方法。
- `review`、`answer` 需要所属事项的 `version`、`priority`、`title`，现有的 `list_live_matter_updates`、`list_live_item_dispatches` 不返回其中一部分。0-6b 在自己的读模块里写只读 SQL（`JOIN matter`），不修改这两个现有方法，以免改变现有接口的返回。
- `answer` 只取 `awaiting_input`，不取 `failed`。现有跨事项接口默认返回两态（`src/matters/service_dispatch.py:56-59`，HEAD），但 `failed` 在「今天」页归「需要留意」组，属于「智能体产出」一节，不是待你拍板的事（`todayGroups.ts:162-163`，`todaySections.ts:56-63`）。

### 3.1 `approve` / `agent_run`

- 读最近 100 条 `job_type='agent_run'` 任务（`created_at DESC, job_id DESC`，`src/sync/async_jobs.py:473-479`），对每条用 `derive_agent_run_state` 派生读态。不得自己解读 `status`、`outcome`、`approval_state` 的组合（`src/agents/run_state.py:1-13`、`src/api/routers/agent_runs.py:654-668`）。
- `paused_pending` 进 `bucket='waiting'`，`paused_expired` 进 `bucket='expired'`，其余七个读态不进读模型。
- 只看 `agent_run` 一种任务类型，不含事项跟进运行和 `agent_run_log` 行（`todayGroups.ts:181-183`，`useTodayData.ts:123-126`）。
- `custom_agents_enabled` 关闭时（`src/config.py:906-908`），本来源状态为 `disabled`，不报失败（第 10 节）。

### 3.2 `approve` / `chat_session`

读 `ai_chat.db`（路径同 `src/chat/db.py:266-274` 的 `resolve_ai_chat_db_path`），条件：

1. `paused_marker_json IS NOT NULL`；
2. `archived = 0`；
3. `COALESCE(origin, 'interactive') <> 'agent'` 且 `agent_job_id IS NULL`。无人值守运行的会话也会写暂停标记（`chatRunPersist.ts:612` 对所有有 `sessionId` 的轮次都写），它们已经由 `agent_run` 来源覆盖，不能再出现一次；
4. 标记是合法 JSON 对象，且 `toolCallId`、`approvalId`、`toolName` 是非空字符串，`destructive` 是布尔，`pausedAt` 是正数。不合法的行跳过，不算来源失败；
5. `now - pausedAt ≤ 7 天`（`CHAT_APPROVAL_LOOKBACK_MS = 604_800_000`）。标记只在下一轮正常结束时清除（`chatRunPersist.ts:215-224`），被放弃的会话会一直留着标记；不设窗口，这些会话会永久停在「已过期」。窗口值见待定问题 Q2。

列不存在时（旧库）按 `src/chat/db.py` 的 `_has_column` 惯例返回空，不算失败。

`bucket` 和 `answerable` 由第 5 节决定。会话锚定到事项（`anchor_type='matter'`）时，用 `anchor_id`（事项内部主键）查 `sync_store.db` 得到事项引用，查不到或已删除则 `matter` 为 `null`（先例：`src/matters/repository.py` 的 `fetch_matter_meta_by_ids`）。

---

## 4. 返回形状

接口：`GET /api/decisions`，鉴权 `verify_cf_access`，响应 `SuccessEnvelope[DecisionListData]`，由 `success_payload(...)` 构造（第 11 节）。

字段命名用蛇形，与 `/api/matters/*` 一致。所有字段恒出现，空值写 `null`，不省略键。时间字段一律毫秒整数，后缀 `_ms`；`async_jobs` 的秒级浮点在后端换算（`round(ts * 1000)`，同 `todayGroups.ts:113-116` 的 `epochToMs`）。

### 4.1 `DecisionListData`

| 字段 | 类型 | 可空 | 含义 |
|---|---|---|---|
| `items` | `DecisionItemDto[]` | 否 | 已排序（第 6 节）、已截断到 `limit` 的卡片 |
| `has_more` | `bool` | 否 | `total > limit`，或任一来源 `truncated=true` |
| `next_cursor` | `null` | 是 | 恒为 `null`，本阶段不做游标（第 8 节） |
| `total` | `int` | 否 | 过滤、去重之后，截断之前的条数 |
| `sources` | `DecisionSourceStatusDto[]` | 否 | 五个来源各一条，顺序固定：`proposal`、`attention`、`dispatch`、`agent_run`、`chat_session` |
| `gateway` | `'reachable' \| 'unreachable' \| 'not_probed'` | 否 | 本次请求对 Gateway 的探测结果；没有需要探测的条目时为 `not_probed` |
| `generated_at_ms` | `int` | 否 | 本次请求统一使用的「此刻」。所有按时长的判断（运行读态、7 天窗口、24 小时过期）都用这一个值 |

### 4.2 `DecisionSourceStatusDto`

| 字段 | 类型 | 可空 | 含义 |
|---|---|---|---|
| `source` | `'proposal' \| 'attention' \| 'dispatch' \| 'agent_run' \| 'chat_session'` | 否 | 来源 |
| `status` | `'ok' \| 'failed' \| 'disabled'` | 否 | 读取结果；`disabled` 只用于 `agent_run`（功能开关关闭） |
| `error_code` | `str` | 是 | `status='failed'` 时为 `E_SOURCE_READ_FAILED`，否则 `null`。不放异常原文和路径 |
| `truncated` | `bool` | 否 | 该来源读到了单来源上限（第 8 节） |

### 4.3 `DecisionItemDto`（所有类型共用）

| 字段 | 类型 | 可空 | 含义与取值来源 |
|---|---|---|---|
| `id` | `str` | 否 | 第 2 节 |
| `kind` | `'review' \| 'reminder' \| 'answer' \| 'approve'` | 否 | 第 3 节 |
| `bucket` | `'waiting' \| 'expired'` | 否 | 第 5.3 节 |
| `urgency` | `'critical' \| 'warn' \| 'info'` | 否 | 第 6.2 节 |
| `waiting_since_ms` | `int` | 否 | 等待时长的起点，第 6.3 节 |
| `answerable` | `'yes' \| 'no' \| 'unknown'` | 否 | 第 5 节 |
| `answerable_reason` | 枚举，见第 5.1 节 | 是 | `answerable='yes'` 时为 `null` |
| `matter` | `DecisionMatterRefDto` | 是 | 所属事项；`agent_run` 恒为 `null`，`chat_session` 只有锚定到事项的会话才有 |
| `basis` | `DecisionBasisDto` | 否 | 依据，第 4.6 节 |
| `answer_via` | `DecisionAnswerViaDto` | 否 | 作答入口，第 4.7 节 |
| `source_ref` | `DecisionSourceRefDto` | 否 | 来源引用，第 4.8 节 |
| `review` | `DecisionReviewDto` | 是 | `kind='review'` 时非空，否则 `null` |
| `reminder` | `DecisionReminderDto` | 是 | `kind='reminder'` 时非空，否则 `null` |
| `answer` | `DecisionAnswerDto` | 是 | `kind='answer'` 时非空，否则 `null` |
| `approve` | `DecisionApproveDto` | 是 | `kind='approve'` 时非空，否则 `null` |

四个明细对象恰有一个非空，与 `kind` 对应。没有通用的「标题」「摘要」字段：后端不拼给人看的句子（`tests/api/test_display_prose_contract.py` 的规则），标题和说明由前端用下列原始字段和代码按界面语言组织，组法沿用 `todayGroups.ts` 的 `build*Items`（见第 13 节）。

### 4.4 `DecisionMatterRefDto`

| 字段 | 类型 | 可空 | 来源 |
|---|---|---|---|
| `public_id` | `str` | 否 | `matter.public_id`，格式 `MAT-0001`（`src/matters/models.py:381-384`，`sync_store_schema.py:137`） |
| `title` | `str` | 否 | `matter.title`（`NOT NULL`，`sync_store_schema.py:138`） |
| `priority` | `'p0' \| 'p1' \| 'p2' \| 'p3'` | 否 | `matter.priority`（`NOT NULL DEFAULT 'p1'`，`sync_store_schema.py:146`） |
| `builtin` | `'inbox' \| null` | 是 | `matter.builtin`；`inbox` 是收集箱，界面按它显示本地化的名字，不用 `title` |

没有所属事项时，`matter` 整个为 `null`，不造空对象。

### 4.5 各类明细

`DecisionReviewDto`（`kind='review'`）

| 字段 | 类型 | 可空 | 来源 |
|---|---|---|---|
| `update_id` | `int` | 否 | `matter_update.id` |
| `summary` | `str` | 是 | `matter_update.summary`；空串归一为 `null`（前端此时用通用标题，`todayGroups.ts:323`） |
| `change_count` | `int` | 否 | `proposal_change_count(changes, summary)`，与 `src/matters/service_updates.py:114-156`（HEAD）同一函数 |
| `confidence` | `float` | 是 | `matter_update.confidence`，0 到 1 |
| `created_by_kind` | `'user' \| 'agent' \| 'system'` | 否 | `matter_update.created_by_kind` |
| `agent_run_id` | `int` | 是 | `matter_update.agent_run_id` |

`DecisionReminderDto`（`kind='reminder'`）

| 字段 | 类型 | 可空 | 来源 |
|---|---|---|---|
| `signal_id` | `int` | 否 | `matter_attention.id` |
| `attention_kind` | `'wait_overdue' \| 'action_overdue' \| 'deadline_near' \| 'health_down' \| 'needs_review' \| 'run_failed' \| 'context_gap'` | 否 | `matter_attention.kind`（`src/matters/models.py:134-141`，HEAD） |
| `reason` | `DecisionAttentionReasonDto` | 是 | `payload_json.reason`，`{code, params}`；老信号没有时为 `null`（`src/matters/attention.py:663-675`，HEAD） |
| `recurrence_no` | `int` | 否 | `matter_attention.recurrence_no` |
| `last_observed_at_ms` | `int` | 否 | `matter_attention.last_observed_at` |

`DecisionAttentionReasonDto`：`code: str`（取值为 `ATTENTION_REASON_CODES` 之一，`src/matters/attention.py:36-46`，HEAD）；`params: dict[str, Any]`（只含天数、次数、用户写的标题和行动项编号）。`reason` 的 `code` 不在已知集合内时整个 `reason` 置 `null`。

不返回 `matter_attention.why`：它是后端拼好的中文句子，已登记为只许删不许加的遗留字段（`tests/api/test_display_prose_contract.py:139-142`）。

`DecisionAnswerDto`（`kind='answer'`）

| 字段 | 类型 | 可空 | 来源 |
|---|---|---|---|
| `dispatch_id` | `int` | 否 | `matter_item_dispatch.id` |
| `item_id` | `int` | 否 | `matter_item_dispatch.item_id` |
| `item_title` | `str` | 否 | `matter_item.title` |
| `item_kind` | `str` | 否 | `matter_item.kind` |
| `question` | `str` | 是 | `question_json.question`；服务端写入时恒非空（`src/matters/service_dispatch.py:743-766`，HEAD），读到 `null` 时原样返回 `null` |
| `options` | `str[]` | 否 | `question_json.options`，缺省为 `[]` |
| `attempt_count` | `int` | 否 | `matter_item_dispatch.attempt_count` |
| `executor_id` | `str` | 否 | `matter_item_dispatch.executor_id` |

不返回 `answers`（历史回答，含用户原文）和 `error`。

`DecisionApproveDto`（`kind='approve'`）

| 字段 | 类型 | 可空 | `agent_run` 取值 | `chat_session` 取值 |
|---|---|---|---|---|
| `approval_source` | `'agent_run' \| 'chat_session'` | 否 | `agent_run` | `chat_session` |
| `session_id` | `int` | 是 | `result_json.sessionId`，缺失为 `null` | `ai_chat_sessions.id` |
| `tool_name` | `str` | 是 | 只在 Gateway 探测命中且一致时取探测返回的 `toolName`，否则 `null` | 标记的 `toolName` |
| `destructive` | `bool` | 是 | 只在探测命中且一致时取探测返回的 `destructive`，否则 `null` | 标记的 `destructive` |
| `paused_at_ms` | `int` | 否 | `finished_at`（秒）换算成毫秒；缺失回落 `created_at` | 标记的 `pausedAt` |
| `job_id` | `int` | 是 | `async_jobs.job_id` | `null` |
| `agent_id` | `str` | 是 | `async_jobs.target_key` | `null` |
| `agent_title` | `str` | 是 | 报告智能体配置的 `title`，取不到回落 `agent_id`（`src/api/routers/agent_runs.py:966-967`） | `null` |
| `run_state` | `'paused_pending' \| 'paused_expired'` | 是 | 派生读态 | `null` |
| `trigger_kind` | `str` | 是 | `params.trigger_kind`（`agent_runs.py:682-684`） | `null` |
| `trigger_fired_at_iso` | `str` | 是 | 同 `_run_history_item` 的 `triggerFiredAtIso`（`agent_runs.py:685-688`） | `null` |
| `session_title` | `str` | 是 | `null` | `ai_chat_sessions.title` |
| `session_origin` | `'interactive' \| 'im' \| 'team' \| 'group'` | 是 | `null` | `COALESCE(origin, 'interactive')` |

### 4.6 `DecisionBasisDto`（依据）

本阶段只返回依据，不做服务端比对；过期保护仍由各现有作答接口自己的校验完成（`is_stale` 硬拒、`expected_version` 乐观并发、派发状态 CAS、Gateway 的审批记录校验）。依据的用途是让 1A 在卡片打开期间判断「生成之后来源是否变了」，并在物理表阶段随作答一起提交。

| 字段 | 类型 | 可空 | `review` | `reminder` | `answer` | `approve` |
|---|---|---|---|---|---|---|
| `matter_version` | `int` | 是 | 读取时 `matter.version` | 同左 | 同左 | `null` |
| `anchored_matter_version` | `int` | 是 | `matter_update.anchored_matter_version` | `null` | `null` | `null` |
| `source_updated_at_ms` | `int` | 是 | `matter_update.created_at` | `last_observed_at` | `matter_item_dispatch.updated_at` | 同 `paused_at_ms` |
| `attempt` | `int` | 是 | `null` | `null` | `attempt_count` | `null` |

`design.md` 6.5 提到的「相关线程的最新消息时间」本阶段不提供：四个来源都不直接带线程时间，补它要跨库查资源，留到物理表阶段。

### 4.7 `DecisionAnswerViaDto`（作答入口）

只描述「去调用哪个现有接口、带哪些标识」，不携带任何能代替用户确认的值。

| 字段 | 类型 | 可空 | 含义 |
|---|---|---|---|
| `route` | `'matter_update_review' \| 'matter_attention_triage' \| 'matter_dispatch_answer' \| 'approval_session'` | 否 | 入口类别 |
| `matter_public_id` | `str` | 是 | 前三类必填；`approval_session` 为 `null` |
| `update_id` | `int` | 是 | 仅 `matter_update_review` |
| `signal_id` | `int` | 是 | 仅 `matter_attention_triage` |
| `dispatch_id` | `int` | 是 | 仅 `matter_dispatch_answer` |
| `session_id` | `int` | 是 | 仅 `approval_session`；运行没有会话时为 `null` |
| `expected_version` | `int` | 是 | 仅 `matter_update_review` 非空，值为读取时的 `matter.version` |

各入口对应的现有接口：

| `route` | 现有接口 | 请求要点 | 依据 |
|---|---|---|---|
| `matter_update_review` | `POST /api/matters/{matter_public_id}/updates/{update_id}/accept`、`.../reject` | `mutation.expected_version` 必填，等于**当前**事项版本（不是 `anchored_matter_version`）；`mutation.idempotency_key`、`mutation.source` 必填；`Idempotency-Key` 头如给出须与 `mutation.idempotency_key` 相同 | `src/api/routers/matters.py:1594-1648`、`150-175`；`src/matters/service_updates.py:197-204,440`（HEAD） |
| `matter_attention_triage` | `POST /api/matters/{matter_public_id}/attention/{signal_id}/resolve`、`/snooze`、`/dismiss`；撤销用 `/reopen` | `mutation.idempotency_key`、`mutation.source` 必填，不带 `expected_version`；`snooze` 另需 `until` 或 `preset='3d'` | `matters.py:1757-1880`；`src/matters/attention.py:260-323`（HEAD） |
| `matter_dispatch_answer` | `POST /api/matters/{matter_public_id}/item-dispatches/{dispatch_id}/answer`；取消用 `.../cancel` | body `{text, mutation}`；`expected_version` 可省略，省略时服务端以当前版本为锚 | `matters.py:976-1024`；`src/matters/service_dispatch.py:216-334,703-710`（HEAD） |
| `approval_session` | 打开 `session_id` 对应的会话或执行记录，由现有审批卡自己调用 Gateway：`GET /api/ai/approval/pending?sessionId=` 取活的审批，再 `POST /api/ai/approval/decide` | 读模型不返回 `approvalId`；作答方必须现场探测，拿到的才算数 | `TodayItemRow.tsx:127-142,359-369`；`approvalRecordClient.ts:62-101`；`frontend/src/ai-gateway/routes/approvalRoutes.ts:316-391` |

`review` 的 `expected_version` 是读取时刻的值。两次读取之间事项被改过，接受或拒绝会返回 `E_VERSION_CONFLICT`，消费方重新请求本接口再试，不在本接口里补救。

### 4.8 `DecisionSourceRefDto`（来源引用）

| 字段 | 类型 | 可空 | 含义 |
|---|---|---|---|
| `table` | `'matter_update' \| 'matter_attention' \| 'matter_item_dispatch' \| 'async_jobs' \| 'ai_chat_sessions'` | 否 | 来源表 |
| `row_id` | `int` | 否 | 来源行主键（`chat_session` 为会话 `id`） |

### 4.9 示例

```json
{
  "status": "success",
  "schema_version": 1,
  "data": {
    "items": [
      {
        "id": "dispatch:31",
        "kind": "answer",
        "bucket": "waiting",
        "urgency": "warn",
        "waiting_since_ms": 1766120000000,
        "answerable": "yes",
        "answerable_reason": null,
        "matter": { "public_id": "MAT-0012", "title": "供应商比价", "priority": "p1" },
        "basis": { "matter_version": 9, "anchored_matter_version": null, "source_updated_at_ms": 1766120000000, "attempt": 1 },
        "answer_via": { "route": "matter_dispatch_answer", "matter_public_id": "MAT-0012", "update_id": null, "signal_id": null, "dispatch_id": 31, "session_id": null, "expected_version": null },
        "source_ref": { "table": "matter_item_dispatch", "row_id": 31 },
        "review": null,
        "reminder": null,
        "answer": { "dispatch_id": 31, "item_id": 44, "item_title": "把报价单发给财务", "item_kind": "action", "question": "要按哪一版报价发？", "options": ["第 2 版", "第 3 版"], "attempt_count": 1, "executor_id": "matter_followup" },
        "approve": null
      },
      {
        "id": "chat:88:1766123456789",
        "kind": "approve",
        "bucket": "waiting",
        "urgency": "warn",
        "waiting_since_ms": 1766123456789,
        "answerable": "unknown",
        "answerable_reason": "gateway_unreachable",
        "matter": null,
        "basis": { "matter_version": null, "anchored_matter_version": null, "source_updated_at_ms": 1766123456789, "attempt": null },
        "answer_via": { "route": "approval_session", "matter_public_id": null, "update_id": null, "signal_id": null, "dispatch_id": null, "session_id": 88, "expected_version": null },
        "source_ref": { "table": "ai_chat_sessions", "row_id": 88 },
        "review": null,
        "reminder": null,
        "answer": null,
        "approve": { "approval_source": "chat_session", "session_id": 88, "tool_name": "email_draft_reply", "destructive": false, "paused_at_ms": 1766123456789, "job_id": null, "agent_id": null, "agent_title": null, "run_state": null, "trigger_kind": null, "trigger_fired_at_iso": null, "session_title": "回复供应商报价", "session_origin": "interactive" }
      }
    ],
    "has_more": false,
    "next_cursor": null,
    "total": 2,
    "sources": [
      { "source": "proposal", "status": "ok", "error_code": null, "truncated": false },
      { "source": "attention", "status": "ok", "error_code": null, "truncated": false },
      { "source": "dispatch", "status": "ok", "error_code": null, "truncated": false },
      { "source": "agent_run", "status": "ok", "error_code": null, "truncated": false },
      { "source": "chat_session", "status": "ok", "error_code": null, "truncated": false }
    ],
    "gateway": "unreachable",
    "generated_at_ms": 1766124000000
  },
  "error": null,
  "meta": { "limit": 200 }
}
```

---

## 5. 是否还能作答

### 5.1 取值

| `answerable` | `answerable_reason` | 含义 |
|---|---|---|
| `yes` | `null` | 现在可以通过 `answer_via` 作答 |
| `no` | `approval_expired` | 按时长已确定过期：运行读态为 `paused_expired`；或手动审批 `pausedAt` 已超过 24 小时 |
| `no` | `approval_gone` | Gateway 可达，但查不到这次审批（Gateway 重启过、已在别的表面处理、超时清理） |
| `unknown` | `gateway_unreachable` | 连接 Gateway 失败或超时 |
| `unknown` | `probe_failed` | Gateway 返回 200 和 404 以外的状态，或 200 的返回体不合格 |
| `unknown` | `approval_mismatch` | Gateway 返回的待批准动作不是本条那一次（见 5.2 第 4 步） |
| `unknown` | `session_missing` | 运行没有 `sessionId`，无法探测 |
| `unknown` | `probe_skipped` | 本次请求的探测次数已到上限（5.2 第 2 步） |

`review`、`reminder`、`answer` 三类恒为 `yes` / `null`：进入读模型的条件（第 3 节）就是它们可以作答的条件，作答接口自己的校验兜底。

### 5.2 `approve` 的判定步骤

对每条 `approve`，按顺序：

1. **按时长判定**，不探测：
   - `agent_run` 且读态 `paused_expired` → `no` / `approval_expired`。
   - `chat_session` 且 `generated_at_ms - pausedAt > 86_400_000` → `no` / `approval_expired`。依据：审批记录和暂存的最长有效期是 24 小时（`frontend/src/ai-gateway/security/approval.ts:147-149`，`frontend/src/electron/main/ai_gateway_lifecycle.ts:224-240`；开关关闭时只有 30 分钟，`approvalStash.ts:33`）。标记的 `pausedAt` 在暂存之后才写（`chatRunPersist.ts:609-612`），所以按它算出的过期时刻不早于真实过期时刻，不会把还能批的判成过期。
   - `agent_run` 且 `session_id` 为 `null` → `unknown` / `session_missing`。
2. **探测上限**：一次请求最多探测 20 次（`DECISION_PROBE_MAX = 20`）；超出的条目 → `unknown` / `probe_skipped`。
3. **探测**：`GET http://127.0.0.1:{port}/api/ai/approval/pending?sessionId={session_id}`，端口取法同 `src/im/gateway_client.py:56-66`。单次超时 2 秒（连接 0.5 秒）。
   - 连接失败或超时 → `unknown` / `gateway_unreachable`，并把本次请求的 `gateway` 置为 `unreachable`；**本次请求剩余的探测全部跳过，同样标 `gateway_unreachable`**，避免逐条等超时。
   - 404 → `no` / `approval_gone`（Gateway 的 fail-closed 真值，`approvalRoutes.ts:316-330,357-360`）。
   - 200 且 `pending === true`、`approvalId` 和 `toolName` 是字符串 → 进入第 4 步。
   - 其他状态，或 200 但返回体不满足上面条件 → `unknown` / `probe_failed`。
4. **一致性**：
   - `chat_session`：返回的 `approvalId` 等于标记的 `approvalId` → `yes`；不等 → `unknown` / `approval_mismatch`。
   - `agent_run`：返回的 `jobId` 是数字且不等于本条 `job_id` → `unknown` / `approval_mismatch`；否则 → `yes`，并用返回的 `toolName`、`destructive` 填 `approve.tool_name`、`approve.destructive`。
   - 比对在后端完成，`approvalId` 不进返回体。

不能复用 `GatewayClient.approval_pending`（`src/im/gateway_client.py:268-296`）：它把 404 和传输失败都归成 `None`，分不出「已失效」和「不知道」。0-6b 需要一个能区分 404、传输失败、其他失败三种结果的探测函数。（收尾批之后 `approval_pending` 也改成了分「查到、已失效、不知道」三种结果，读模型仍用自己的探测。）

### 5.3 分桶

| 类型 | `bucket='waiting'` | `bucket='expired'` |
|---|---|---|
| `review`、`reminder`、`answer` | 恒为 `waiting` | — |
| `approve` / `agent_run` | 读态 `paused_pending`（不论探测结果） | 读态 `paused_expired` |
| `approve` / `chat_session` | `answerable` 为 `yes` 或 `unknown` | `answerable='no'`（`approval_expired` 或 `approval_gone`） |

两个审批来源的分桶依据不同，是有意的：

- `agent_run` 的分组只认后端读态，这是现有红线（`todayGroups.ts:9-12`）。读态是 `paused_pending` 而探测落空时，前端现在把这一行留在「等你处理」组、行内写「已失效」（`TodayItemRow.tsx:14-16,139`）。读模型保持这个行为：`bucket='waiting'`，`answerable='no'`。
- `chat_session` 没有后端读态，Gateway 是唯一真值。Gateway 确认没有这次审批时归 `expired`；Gateway 不可达时**留在 `waiting`、`answerable='unknown'`**，界面不给批准按钮，提示「无法确认」并给重试（同 `TodayItemRow.tsx:141` 的 `probeFailed` 处理）。

是否让 `agent_run` 也在探测落空时归 `expired`，见待定问题 Q1。

---

## 6. 排序

### 6.1 总序

1. 先按 `bucket`：`waiting` 在前，`expired` 在后（同 `TODAY_GROUP_IDS` 的组序，`todayGroups.ts:35`；「等你拍板」一节组序为 `waiting`、`expired`，`todaySections.ts:56-63`）。
2. `waiting` 组内：
   1. `urgency` 降序：`critical`=3、`warn`=2、`info`=1（`todayGroups.ts:118-122,201-203`）；
   2. `waiting_since_ms` 升序，等得久的在前（`todayGroups.ts:204-205`）；
   3. 事项优先级：`p0` > `p1` > `p2` > `p3`；没有所属事项的条目按 `p1` 计（`matter.priority` 的列缺省值，`sync_store_schema.py:146`），既不插到前面也不压到最后；
   4. `id` 按码位升序（`todayGroups.ts:206`）。
3. `expired` 组内：`waiting_since_ms` 降序（新的在前），再按 `id` 升序（`todayGroups.ts:208-209`）。

第 2.3 级是 `design.md` 7.4「再按事项优先级」的落地。它排在等待时长之后、`id` 之前，只在紧急程度和等待时刻（毫秒）都相同时起作用，不改变现有「今天」页任何非并列的顺序。

### 6.2 `urgency` 的取值

| 类型 | 取值 | 依据 |
|---|---|---|
| `review` | `info` | `todayGroups.ts:326` |
| `reminder` | `matter_attention.severity`（`NOT NULL`） | `todayGroups.ts:359`；`sync_store_schema.py:403` |
| `answer` | `warn` | `todayGroups.ts:421-423` |
| `approve` / `agent_run` | `warn` | `todayGroups.ts:291-293`（`paused_pending` 记 `warn`） |
| `approve` / `chat_session` | `warn` | 推断：与 `agent_run` 的等审批同口径 |

`expired` 组不按 `urgency` 排序。前端现在对 `paused_expired` 行不设色调（`todayGroups.ts:291-293` 只给 `paused_pending` 和 `failed` 设），1B 渲染 `expired` 组时忽略 `urgency`。

### 6.3 `waiting_since_ms` 的取值

| 类型 | 取值 | 依据 |
|---|---|---|
| `review` | `matter_update.created_at` | `todayGroups.ts:325` |
| `reminder` | `matter_attention.first_opened_at`（`NOT NULL`） | `todayGroups.ts:358`；`sync_store_schema.py:406` |
| `answer` | `awaiting_since`，为 `null` 时回落 `updated_at` | `todayGroups.ts:407-410` |
| `approve` / `agent_run` | `finished_at`，为 `null` 时回落 `created_at`，秒换毫秒 | `todayGroups.ts:288` |
| `approve` / `chat_session` | 标记的 `pausedAt` | 新增 |

---

## 7. 去重和合并

### 7.1 去重规则

| 编号 | 规则 | 依据 |
|---|---|---|
| D1 | 某事项在本次读取中有至少一条 `review` 卡片（即有未过期的待审提案）时，丢掉该事项所有 `attention_kind='needs_review'` 的 `reminder`。提案落库会开一条 `needs_review` 提醒，两者说的是同一件事，留能审阅的那一条 | `todayGroups.ts:347-349,441-443`；测试 `frontend/tests/shared/todayGroups.test.ts:435-458`；提醒的产生 `src/matters/attention.py:566-575`（HEAD） |
| D2 | D1 的「有提案」集合只由 `is_stale=0` 的待审提案构成。事项只剩过期提案时，`needs_review` 提醒保留 | `todayGroups.ts:442-443`（集合取自已过滤的提案行） |
| D3 | D1 的集合在 `kind`、`bucket`、`matter` 过滤和 `limit` 截断**之前**计算。例如 `?kind=reminder` 时仍要读提案来源，用它去重 | 推断：前端在全量数据上去重；不这样做，按类型过滤会让被去掉的提醒重新出现 |
| D4 | 提案来源读取失败或被截断时，D1 照现有数据执行，宁可多显示 `needs_review` 提醒，不报错 | `useTodayData.ts:127`（提案查询失败时以空数组参与去重） |
| D5 | 同一行动项只取最新一次派发 | `src/matters/repository.py:280-283,294`（HEAD） |
| D6 | `proposed` 态的派发不进读模型（它已由提案覆盖） | `todayGroups.ts:82-85,166`；`service_dispatch.py:52-59`（HEAD） |
| D7 | 事项跟进运行不进读模型（失败由 `run_failed` 提醒覆盖，产出由提案覆盖） | `todayGroups.ts:181-183` |
| D8 | `agent_run_log` 行不进读模型 | `useTodayData.ts:123-126` |
| D9 | `chat_session` 来源排除 `origin='agent'` 和 `agent_job_id` 非空的会话，这些已由 `agent_run` 来源覆盖 | 新增；`chatRunPersist.ts:612`；`src/chat/db.py:99-102` |

### 7.2 `design.md` 7.4 的按 `dedupe_key` 合并

本阶段不做。理由：

- 四个来源都没有 `dedupe_key`。最接近的 `matter_attention.subject_key` 已经由 `reconcile` 保证同一事项、同一 `kind`、同一 `subject_key` 至多一条未关闭的提醒（`src/matters/attention.py:96-100`，HEAD）。
- 「新的替换旧的」需要写入来改变旧卡片的状态，读模型不能写。
- 合并会让两条各自可作答的现有待办只剩一个作答入口，另一条在原来的界面上仍然存在，两边对不上。

---

## 8. 过滤和分页

### 8.1 查询参数

| 参数 | 类型 | 缺省 | 说明 |
|---|---|---|---|
| `kind` | 逗号分隔的 `kind` 值 | 全部 | 同 `/api/matters/item-dispatches` 的 `state` 写法（`matters.py:482-497`）；出现未知值 → 400 `E_INVALID_ARG` |
| `bucket` | `waiting` \| `expired` | 全部 | 未知值 → 400 `E_INVALID_ARG` |
| `matter` | 事项公开编号 `MAT-xxxx` | 全部 | 只保留 `matter.public_id` 等于它的卡片；没有所属事项的卡片被排除。编号不存在时返回空列表，不报 404 |
| `limit` | `int`，1 到 500 | 200 | 同现有跨事项列表的上下限（`matters.py:459-466,482-488`） |

处理顺序：读五个来源 → 按第 3 节条件筛选 → 第 5 节判定 → 第 7 节去重 → 按参数过滤 → 第 6 节排序 → 截断到 `limit`。

### 8.2 一次返回全部，不做游标

结论：本阶段不做游标分页，`next_cursor` 恒为 `null`。理由：

- 五个来源在两个库里，排序键里有探测结果和「此刻」派生的值，两次请求之间同一条卡片的位置会变，任何游标都不稳定。
- 待办数量小：前端现在就是一次拉全量（提案和派发上限各 200，运行 100 条，提醒不封顶，`useTodayData.ts`、`matters.py:459-497`）。

截断的表示：

- `total` 是过滤、去重之后的总数；`has_more = total > limit`。
- 单来源上限：`proposal`、`attention`、`dispatch` 各读至多 500 行（与现有接口 `limit` 上限一致），`chat_session` 至多 200 行。按「上限 + 1」读，多出的那一行用于判断，命中时该来源 `truncated=true`，并使 `has_more=true`。
- `agent_run` 的「最近 100 条」是与前端相同的观察窗口（`useTodayData.ts:41-43`、`agent_runs.py:1114-1115`），不是截断，`truncated` 恒为 `false`。窗口的局限见第 15 节风险说明。

---

## 9. 实时失效

本阶段不新增 SSE 事件。1B 的前端查询（查询键建议 `qk.decisions.list(params)`）在下列时机重新请求：

| 现有通知 | 影响的类型 | 现在的接线 | 1B 的做法 |
|---|---|---|---|
| SSE `matter.changed` | `review`（新提案、接受、拒绝、版本推进导致过期）；所有带事项引用的卡片的事项标题、优先级、版本 | `useEventBridge.ts:315-325`，经 `refreshMatter` | 把本接口的查询键加进 `refreshMatter` 的失效清单 |
| SSE `matter.attention`、`matter.notify` | `reminder` | `useEventBridge.ts:192-231` | 同一分支里加失效 |
| SSE `matter.item.dispatch.changed` | `answer` | `useEventBridge.ts:246-259` | 同一分支里加失效 |
| SSE `agent.run.changed` | `approve` / `agent_run`（含审批结算，`agent_runs.py:625-635`） | `useEventBridge.ts:261-272` | 同一分支里加失效 |
| Electron IPC `chat:turn-persisted`（`status='paused'` 是新暂停；其他状态是一轮结束，标记被清） | `approve` / `chat_session` | `persistenceGlue.ts:410-418`；订阅点 `frontend/src/shared/api/ElectronApi.ts:417` | 订阅后失效本接口。这是 Electron 进程内广播，不是后端 SSE，远程网页收不到 |
| 无 | `chat_session` 在 Gateway 重启后变为不可批；`paused_pending` 随时长变为 `paused_expired`；手动审批超过 24 小时 | 前端现在靠 90 秒轮询（`useTodayData.ts:80-87`） | `refetchInterval: 90_000`，`refetchOnWindowFocus: 'always'`，`staleTime: 4_000`，与现有运行查询一致 |

所有失效走 `debounceInvalidate`，与现有分支同一纪律。

---

## 10. 部分失败

结论：某一个来源读取失败时，接口返回 200，其余来源照常返回，失败的来源在 `sources` 里标 `failed`。不因单个来源失败让整个接口失败。

理由：

- 前端现在就是这样降级的：四个查询各自失败，`useTodayData` 分别报 `isError`（事项三个来源）和 `runsError`（运行），`useTodaySections` 只把受影响的节标成失败（`useTodayData.ts:153-168`，`useTodaySections.ts:177-191`）。整体失败会让 1B 比现状更脆。
- 待办是「等你处理」的入口。一个来源读不出来就把其他三类也藏起来，代价大于显示一份标明不完整的列表。

细则：

- 每个来源的读取各自捕获异常，记日志（含异常类型），`error_code='E_SOURCE_READ_FAILED'`，返回体不带异常原文。
- 五个来源全部失败时仍返回 200 和空列表，由 `sources` 说明。参数校验失败返回 400，鉴权失败沿用 `verify_cf_access` 的行为。
- `agent_run` 的功能开关关闭时 `status='disabled'`，不是失败。
- `chat_session` 来源：`ai_chat.db` 不存在或缺列时 `status='ok'`、零条（`src/chat/db.py` 的读取惯例）。
- Gateway 不可达**不是**来源失败：`chat_session` 和 `agent_run` 来源仍是 `ok`，受影响的条目按第 5 节标 `unknown`，顶层 `gateway='unreachable'`。
- 提案来源失败时 D1 去重照现有数据执行（D4）。

---

## 11. 接口约定和 0-6b 必须通过的闸

### 11.1 约定

- 路由：`GET /api/decisions`，`dependencies=[Depends(verify_cf_access)]`，与 `/api/today`、`/api/matters` 同一鉴权（`src/api/routers/today.py:58-62`）。
- 响应模型：`response_model=SuccessEnvelope[DecisionListData]`；处理函数返回 `success_payload(data, request=request, meta_extra={"limit": limit})` 构造的字典（`src/api/app.py:117-131`）。
- 聚合和 Gateway 探测是同步阻塞操作，必须放进线程池执行（同 `matters.py` 的 `_acall`、`run_in_threadpool`），不能在事件循环上直接阻塞。原因见第 15 节风险 1。
- 建议的文件位置（推断，0-6b 可调整）：路由 `src/api/routers/decisions.py`，返回模型 `src/api/schemas/decisions.py`，聚合 `src/decisions/read_model.py`。

### 11.2 字符串字段的内容分类

`tests/api/test_display_prose_contract.py` 只扫描字段名完全等于 `why`、`reason`、`title`、`summary` 等的字符串字段（`:23-26`）。本契约里被扫描到的有两个，0-6b 必须在 `FIELD_CLASS` 里登记：

| 字段 | 分类 | 先例 |
|---|---|---|
| `DecisionMatterRefDto.title` | `user_content` | `MatterDto.title` |
| `DecisionReviewDto.summary` | `llm_output` | `MatterUpdateDto.summary` |

`DecisionReminderDto.reason` 是模型对象，不是字符串，不被扫描。其余字符串字段不被扫描，但它们的内容分类同样是契约的一部分（第 12 节据此定展示规则）：

| 字段 | 分类 |
|---|---|
| `DecisionAnswerDto.item_title` | `user_content` |
| `DecisionAnswerDto.question`、`options[]` | `llm_output` |
| `DecisionApproveDto.agent_title` | `user_content`（同 `ReportAgentConfigData.title`） |
| `DecisionApproveDto.session_title` | `user_content`（同 `ChatSessionData.title`；可能由模型自动生成） |
| `DecisionApproveDto.tool_name` | `proper_name`（连接器工具名来自第三方 MCP 服务） |
| `DecisionAttentionReasonDto.params` 中的 `title` | `user_content` |
| `DecisionSourceStatusDto.error_code`、`DecisionAttentionReasonDto.code`、`DecisionApproveDto.trigger_kind`、`DecisionAnswerDto.item_kind`、`executor_id`、`DecisionApproveDto.agent_id`、`trigger_fired_at_iso` | `enum_code` 或机器标识 |

不得新增 `LEGACY_BACKEND_PROSE` 条目，不得返回 `matter_attention.why`。

### 11.3 闸清单

| 闸 | 0-6b 必须满足的条件 |
|---|---|
| `tests/api/test_openapi_envelope_coverage.py` | 新路由在 OpenAPI 里引用 `SuccessEnvelope_*` 组件；路由模块不进 `NON_ENVELOPE_MODULES`，路径不进 `NON_ENVELOPE_ROUTES` |
| `tests/config/test_openapi_gen_in_sync.py` | 运行 `pnpm --dir frontend run gen:openapi`，把新的 `SuccessEnvelope_DecisionListData_` 写进 `frontend/src/shared/types/openapi.gen.ts` |
| `tests/config/test_response_model_no_jsonresponse.py` | 处理函数和它在同一模块里直接调用的辅助函数，都不调用 `JSONResponse` 或 `success_envelope` |
| `tests/api/test_display_prose_contract.py` | 按 11.2 登记两个字段；不加遗留名单 |
| `tests/api/test_list_coverage_contract.py` | 路由有 `limit` 参数，所以 `DecisionListData` 必须混入 `ListCoverageFields`（`src/api/schemas/envelope.py:44-52`）；不得加进 `tests/api/list_coverage_allowlist.json` |

另外按仓库要求跑：`./venv/bin/python -m pytest tests/config tests/agent_eval -q`。

### 11.4 0-6b 至少要覆盖的测试

每条判据一个用例，期望值手写：

- 第 3 节每个来源的进入条件，含过期提案、非 `open` 提醒、`failed` 派发、旧派发、归档事项、七个不进读模型的运行读态、`origin='agent'` 会话、不合法标记、7 天外的标记。
- 第 5 节每一个 `answerable_reason`，Gateway 用 `httpx.MockTransport` 模拟（先例 `src/im/gateway_client.py:157-176`）；验证一次连接失败后不再探测。
- 第 6 节排序：严重程度、等待时长、秒与毫秒混排（同 `todayGroups.test.ts:268-291` 的反向断言写法）、优先级并列、`expired` 倒序。
- 第 7 节 D1 到 D4，含 `?kind=reminder` 时的去重。
- 第 8 节 `total`、`has_more`、`truncated`。
- 第 10 节每个来源单独失败。
- 第 12 节：返回体里不出现 `approvalId`、`toolCallId`、`resumeToken`、`input`、`inputPreview`、`answers` 这些键（对整份 JSON 递归检查键名）；接口执行前后两个库的内容不变。

---

## 12. 安全条款

以下条款约束 0-6b，也约束之后所有消费本读模型的阶段（1A、1B、MCP、托盘）。

**S1 只读。** 读模型不写 `sync_store.db`、`ai_chat.db` 或任何其他存储，不发布 SSE，不确认通知，不调用 `reconcile`，不入队任务。对外只有一种调用：向本机 Gateway 发 `GET /api/ai/approval/pending`。这个接口只读，不消耗也不延长暂存（`approvalRoutes.ts:322`）；它会回调后端的 `POST /api/approval/preview` 生成预览，该服务也只读（`src/services/approval_preview.py`，未见写库语句）。

**S2 不带可执行的东西。** 返回体里不得出现：`approvalId`、`toolCallId`、`resumeToken`、发送令牌、被批准工具的参数（`input`）和参数预览（`inputPreview`）、派发的历史回答、现有行的幂等键。`approvalId` 只在后端内部用于一致性比对（5.2 第 4 步）。`answer_via` 只是「去调用哪个现有接口」的指引；现有接口的校验（`expected_version`、`is_stale` 硬拒、派发 CAS、审批记录的输入哈希和一次性消费、发送令牌）一条不变，读模型不提供任何绕过它们的路径。

**S3 手动聊天审批的暴露面不超过暂停标记。** 只暴露「有一个待批准的动作、是什么工具、是否破坏性、在哪个会话、何时暂停」。这些全部取自 `PausedApprovalMarker` 的 `toolName`、`destructive`、`pausedAt` 和会话本身（`chat_model.ts:241-254`），不新增暴露面。要看参数、要批准，由审批卡现场向 Gateway 取，取不到就不能批。

**S4 Gateway 不可达时不说谎。** 探测失败既不能表示成「可以批准」，也不能表示成「已失效」：一律 `answerable='unknown'`，手动审批留在 `waiting` 桶（第 5 节）。消费方在 `unknown` 时不得显示批准按钮。

**S5 正文是不可信内容。** 下列字段可能含有邮件或 Teams 原文、它们的摘要，或由模型基于它们生成的文字：`matter.title`、`review.summary`、`answer.item_title`、`answer.question`、`answer.options[]`、`reminder.reason.params.title`、`approve.session_title`、`approve.agent_title`、`approve.tool_name`。前端一律按纯文本渲染，不解析 Markdown 或 HTML，不自动打开其中的链接；MCP 把它们作为数据字段返回，不拼进给模型的指令，也不让它们决定调用什么工具。

**S6 数据不出本机。** 读模型不调用任何外部服务，不调用模型。Gateway 探测只连 `127.0.0.1`。返回只经现有鉴权（`verify_cf_access`）交给本人的客户端，与 `/api/matters/*` 同一口径。以后把它暴露给 MCP 时，必须单独设密钥 scope，不随现有 scope 自动开放。

**S7 不扩大现有接口的能力。** 0-6b 不修改作答接口、Gateway 路由、审批守卫和发送守卫。

---

## 13. 判据对照表

左列是 `todayGroups.ts` 及相关文件里现有的每条判据，右列是它在读模型里的对应条款。「留在前端」的条目在 1B 切换后仍由前端实现。

| 编号 | 现有判据 | 位置 | 读模型对应 |
|---|---|---|---|
| R-01 | 组序 `waiting`、`inProgress`、`expired`、`attention`、`recent` | `todayGroups.ts:35` | 只取 `waiting`、`expired` 两组，`bucket` 顺序同（6.1） |
| R-02 | 运行 `paused_pending` → `waiting` | `:132-133` | 3.1、5.3 |
| R-03 | 运行 `queued`、`running` → `inProgress` | `:134-136` | 不在读模型：进行中的运行不是待办，留在前端「智能体产出」一节 |
| R-04 | 运行 `paused_expired` → `expired`，单列一组 | `:137-138` | 3.1、5.3 |
| R-05 | 运行 `failed` → `attention` | `:139-140` | 不在读模型：失败不是待你拍板的事，留在前端 |
| R-06 | 运行终态在 24 小时内 → `recent`，之外不显示；`recent` 封顶 20 条 | `:106-109,141-145,227` | 不在读模型：回顾不是待办，留在前端 |
| R-07 | 提案、提醒恒进 `waiting` | `:189-191` | 5.3 |
| R-08 | 派发 `awaiting_input` → `waiting` | `:160-161` | 3、5.3 |
| R-09 | 派发 `failed` → `attention` | `:162-163` | 不在读模型（3 节末），留在前端 |
| R-10 | 派发 `queued`、`running`、`done`、`canceled` 不显示 | `:164-169` | 3 节条件只取 `awaiting_input` |
| R-11 | 派发 `proposed` 不显示 | `:166` | D6 |
| R-12 | 事项跟进运行不进表 | `:181-183` | D7 |
| R-13 | `agent_run_log` 行不进表 | `useTodayData.ts:123-126` | D8 |
| R-14 | 提案：`review_status !== 'pending'` 或 `is_stale` 时跳过 | `:305-307` | 3 节 `review` 条件 |
| R-15 | 提醒：缺 `signal.id` 或事项编号时跳过 | `:345` | 后端查询恒 `JOIN matter`，两者恒存在；读模型无需此条 |
| R-16 | 提醒：`state !== 'open'` 时跳过 | `:346` | 3 节 `reminder` 条件 |
| R-17 | 提醒：事项有提案时丢 `needs_review` | `:347-349` | D1、D2、D3、D4 |
| R-18 | 派发：缺 `matter_public_id` 时跳过 | `:405` | 后端查询恒 `JOIN matter`，恒存在；无需此条 |
| R-19 | 运行可审批性由行内现场探测决定；探测落空显示「已失效」，探测失败显示「无法确认」并给重试，探测未返回时不给主动作 | `TodayItemRow.tsx:127-174` | 5.1、5.2、5.3；「探测未返回」在读模型里不存在（探测在后端完成） |
| R-20 | `waiting` 组内：严重程度降序 | `:201-203` | 6.1 第 2.1 级 |
| R-21 | `waiting` 组内：等待时刻升序 | `:204-205` | 6.1 第 2.2 级 |
| R-22 | `waiting` 组内：`id` 升序兜底 | `:206` | 6.1 第 2.4 级（之前插入事项优先级，只影响并列） |
| R-23 | 其他组：时刻降序，`id` 升序 | `:208-209` | 6.1 第 3 条（`expired` 组） |
| R-24 | 空组不返回 | `:224-225` | 不在读模型：分组由消费方做，读模型返回平铺列表 |
| R-25 | 严重程度：提案 `info`、派发 `warn`、`paused_pending` 和 `failed` 运行 `warn`、提醒取自身 | `:291-293,326,359,423` | 6.2 |
| R-26 | 时刻：运行 `finishedAt ?? createdAt`（秒）、提案 `created_at`、提醒 `first_opened_at ?? last_observed_at`、派发等待取 `awaiting_since ?? updated_at` | `:288,325,358,407-410` | 6.3（提醒只取 `first_opened_at`，该列 `NOT NULL`） |
| R-27 | 秒与毫秒按量级换算 | `:111-116` | 4 节：后端统一换算成毫秒 |
| R-28 | 提案标题：`summary`，为空用通用文案；说明：变更数和置信度 | `:308-323` | 留在前端组句；读模型给 `review.summary`、`change_count`、`confidence` |
| R-29 | 提案的事项标题取自前端事项列表缓存，查不到为空串 | `:328`；`useTodayData.ts:95-108` | 读模型直接给 `matter.title`，前端不再需要事项列表缓存 |
| R-30 | 提醒标题：事项标题；说明：按原因码组句，回落 `why`，再回落类型文案 | `:355-357`；`attentionReason.ts:26-33` | 留在前端组句；读模型给 `reason` 和 `attention_kind`，**不给 `why`**。只有 `why`、没有原因码的老提醒，1B 会显示类型文案而不是旧句子（11.2；`run_failed` 等由程序打开的提醒都带原因码，`src/matters/worker.py:547-583`） |
| R-31 | 派发标题：行动项标题，回落事项标题；说明：反问原文，缺失时用兜底文案 | `:366-372,416` | 留在前端组句；读模型给 `item_title`、`question` |
| R-32 | 运行标题：智能体名，取不到用 `agentId`；说明：触发方式和触发时刻，认不出的触发方式放悬停 | `:236-270,281-287` | 留在前端组句；读模型给 `agent_title`（已回落）、`trigger_kind`、`trigger_fired_at_iso` |
| R-33 | 「临期事项」一节接走 `deadline_near`、`action_overdue`、`wait_overdue` 三种提醒，保持原顺序 | `todaySections.ts:77-118` | 留在前端：读模型给 `attention_kind`，1B 照 `isDueSignalKind` 拆分 |
| R-34 | 「等你拍板」= `waiting` + `expired` 两组 | `todaySections.ts:56-63` | 读模型的两个 `bucket` 正好对应 |
| R-35 | 「在那之前有几件必须拍板」= 拍板节 `waiting` 组条数 | `useTodaySections.ts:170-173` | 留在前端计数 |
| R-36 | 正在取消的派发不给回答入口 | `TodayItemRow.tsx:153-158` | 留在前端：撤销窗口是前端状态 |
| R-37 | 运行查询窗口 100 条 | `useTodayData.ts:41-43` | 3.1、8.2 |

---

## 14. 与设计方案不一致的地方

`design.md` 对现状的描述来自代码阅读，没有实测。以下各处以代码为准：

| 设计方案的说法 | 代码现状 | 本契约的处理 |
|---|---|---|
| 「审批存在内存里，30 分钟后丢失」（`design.md:28`、`:269`） | 默认配置下普通工具 24 小时、对外工具 2 小时；30 分钟只是开关关闭时和老数据的回退值（`approval.ts:147-149`、`ai_gateway_lifecycle.ts:216-240`、`run_state.py:21-23`） | 按 24 小时判定确定过期（5.2） |
| 「审批……App 重启即丢失」，没有提到持久化 | 手动会话另有持久的暂停标记 `paused_marker_json`，只证明暂停发生过，不能恢复审批（`chat_model.ts:241-254`、`connection.ts:167-173`） | 用它作为 `chat_session` 来源（3.2） |
| 过期保护记录「事项版本」作为依据（`design.md` 6.5） | 提案是否过期只认物化的 `is_stale`（按改动目标是否重叠写入）；代码有意去掉了「锚定版本不等于当前版本即作废」的判断（`service_updates.py:192-200`，HEAD）。版本号在接受和拒绝里只做乐观并发校验，且要求等于**当前**版本 | 过期提案不进读模型；`basis.matter_version` 只作并发令牌和变化提示，不作过期判据；`expected_version` 取当前版本（4.6、4.7） |
| 读模型聚合「待审批请求」，作为一类来源（`design.md` 7.2） | 有两个真值不同的来源：运行的读态存在 `async_jobs`，手动会话的真值只在 Gateway 内存 | 拆成 `agent_run`、`chat_session` 两个来源（3.1、3.2） |
| 同一事项同一类型按 `dedupe_key` 合并（`design.md` 7.4） | 现有四个来源都没有 `dedupe_key` | 本阶段不做（7.2） |
| 「回答问题」卡片的默认选项「带推荐」（`design.md` 6.5） | 派发的反问只有 `{question, options}`，没有推荐标记（`service_dispatch.py:743-766`，HEAD） | 读模型只返回 `options`，不返回推荐 |
| 「处理提醒」默认选项「让助手催一下 / 改期 / 忽略」（`design.md` 6.5） | 现有动作是 resolve、snooze、dismiss、reopen，没有「让助手催一下」 | `answer_via` 只指向现有四个动作（4.7） |

---

## 15. 待定问题

阶段 0 的实现按「决定」一列执行。Q2、Q3 会影响阶段 1B 的界面，1B 开工前向所有者确认；届时如果改动，按本文件开头的规则同步改测试。

| 编号 | 问题 | 选项 | 建议 | 决定（阶段 0） |
|---|---|---|---|---|
| Q1 | `agent_run` 读态为 `paused_pending`、但 Gateway 确认查不到这次审批时，归哪个桶 | A. 留在 `waiting`，`answerable='no'`（与现在的「今天」页一致）；B. 改归 `expired` | 阶段 0 选 A，保证 1B 能逐条复现现状；1B 切换后再评估 B。B 的好处是两个审批来源口径一致，代价是改变现有行为 | A |
| Q2 | 手动聊天审批的回看窗口 | A. 7 天；B. 24 小时（过期就不显示）；C. 不设窗口 | A。B 会让 Gateway 重启后的「已过期」只活一天，用户可能来不及看到；C 会让放弃的会话永久留在「已过期」 | A，7 天 |
| Q3 | `chat_session` 是否包含 `origin='im'`（飞书）会话 | A. 包含，返回 `session_origin` 供前端区分；B. 排除（飞书有自己的审批卡） | A。同一次审批在桌面上也能处理，排除会让它在桌面上看不见；是否在界面上区分交给 1B | A |
| Q4 | 事项跟进运行和行动项派发运行（会话 `origin='agent'`）如果在审批处暂停，现在任何地方都看不到，读模型也看不到（D7、D9） | A. 维持现状；B. 读模型补一个来源 | A，先确认这种暂停在现有执行配置下是否会发生（推断：派发默认 `propose_only` 配置不调用需审批的写工具，未核实） | A |
| Q5 | 每次请求都向 Gateway 探测；Gateway 处理探测时还会回调后端生成预览，成本偏高 | A. 维持（探测数有上限 20）；B. 给 Gateway 的 pending 接口加一个不生成预览的轻量模式 | 阶段 0 选 A。B 要改 Gateway 路由，超出 0-6b 范围；1B 切换后如果实测慢再做 | A |

0-6b 实现时风险最大的三处：

1. **探测的重入和阻塞。** Gateway 处理 `/api/ai/approval/pending` 时会回调后端 `POST /api/approval/preview`（`approvalRoutes.ts:372-374`、`chatRunPersist.ts:112-126`）。如果 `/api/decisions` 在事件循环上同步探测，后端腾不出手处理这个回调，每次探测都会等到超时，并把整个后端卡住。必须放进线程池；还要验证一次连接失败后不再逐条等超时。
2. **把「探测失败」和「已失效」混为一谈。** 现有 `GatewayClient.approval_pending` 正是这样做的（`gateway_client.py:268-296`）。照抄会把 Gateway 不可达的审批显示成「已失效」，违反 S4。
3. **去重的计算范围和会话排除。** D1 必须在过滤之前、基于未过期提案计算（D2、D3）；`chat_session` 必须排除无人值守运行的会话（D9），否则同一次审批会以 `run:` 和 `chat:` 两张卡出现。另外，运行来源只看最近 100 条，在 24 小时有效期内运行超过 100 次时，仍可批准的审批会掉出窗口；这是现状（`agent_runs.py:1104-1115` 的注释还按 30 分钟写），本契约没有修，0-6b 不要再缩小这个窗口。

---

## 16. 实现时补充的细则

前面各节没有写死、由 0-6b 的实现定下来的几处。消费方可以依赖；改动规则同本文件开头。

| 对应章节 | 细则 | 测试（`tests/decisions/`） |
|---|---|---|
| 3.2、S1 | 事项库和 `ai_chat.db` 都用普通连接加 `PRAGMA query_only = ON`，不用只读 URI。只读 URI 读不到前端还没合并进主库的 WAL（`src/chat/db.py` 的现有做法）。`ai_chat.db` 不存在时不建连接，避免在那个位置建出空库 | `test_build_does_not_change_either_database`、`test_request_leaves_both_databases_unchanged` |
| 4.5 | `session_origin` 遇到四个取值之外的 `origin` 时返回 `null`，卡片照常返回 | `test_chat_session_with_unrecognized_origin_keeps_the_card` |
| 4.5 | `trigger_fired_at_iso` 的算法在 `src/decisions/read_model.py` 里另有一份：导入 `agent_runs.py` 会在应用未加载时循环导入。两处的一致性由对照测试保证 | `test_fired_at_iso_matches_run_history_projection` |
| 5.2 第 2 步 | 需要探测的条目超过 20 条时，先探最近暂停的（`paused_at_ms` 降序，再按 `id`）；标 `probe_skipped` 的是暂停最久的 | `test_probe_cap_skips_the_oldest_pauses` |
| 5.2 第 3 步 | 连接中途断开等传输层错误与连接失败、超时同样处理：`gateway_unreachable`，并停止本次请求剩余的探测 | `test_transport_failures_are_unreachable_not_gone`、`test_unreachable_gateway_is_unknown_never_gone_and_stops_probing` |
| 8.1 | `kind` 过滤不影响探测：`?kind=reminder` 这类请求仍会探测审批，顶层 `gateway` 反映这次探测的结果 | 未单独测试 |
| 8.2 | 单来源读到上限时留下的行：提案按 `created_at` 升序，提醒按严重程度降序再按 `first_opened_at` 升序，派发按等待起点升序，聊天会话按 `id` 降序 | `test_source_cap_marks_truncated_and_has_more` 只验证条数和标记，不验证留下的是哪些 |

---

## 17. 阶段 2 的变更

阶段 2 加第六个来源 `suggestion`（助手建议，表 `matter_suggestion`）和第五种卡 `start`。依据是 `stage-2-contract.md` 9.3；前面各节的字段、取值和判据不变，下面只写增量。测试在 `tests/decisions/test_decision_read_model_suggestions.py`，现有测试只把来源数从五改成六、在完整形状里补上两个新键。

### 17.1 取值和形状的增量

| 项 | 增量 |
|---|---|
| `kind` | 加 `start`。参数缺省仍是全部，所以「今天」页和事项页两副牌堆不改参数就拿到建议卡（8.1 不改） |
| `sources` | 末尾加 `suggestion`，恒为六项。不论是否请求 `start` 都读（同 D3「先读后滤」） |
| 卡片 id | `suggestion:{id}` |
| `answer_via` | `route` 加 `matter_suggestion`；所有卡片都多一个可空字段 `suggestion_id`，只有建议卡非空；建议卡的 `expected_version` 恒为 `null` |
| `source_ref.table` | 加 `matter_suggestion` |
| `DecisionItemDto` | 加明细 `start: DecisionStartDto \| null`，六个明细键恒出现，恰有一个非空 |
| `bucket`、`answerable` | 建议卡恒为 `waiting`、`yes` |
| `urgency` | 建议的 `now` 对应 `warn`；`today`、`later` 对应 `info` |
| `waiting_since_ms` | 到期的 `later` 取 `later_until`，其余取 `created_at` |
| `matter` | `kind='task'` 为所属事项，`kind='organize'` 为收集箱；`kind='matter'` 为 `null`，所以 `?matter=` 过滤只留下这件事项的 `kind='task'` 建议 |
| `basis` | `matter_version` 取所属事项当前版本（没有所属事项为 `null`）；`source_updated_at_ms` 取建议的 `updated_at`；其余 `null` |

`DecisionStartDto` 的字段和内容分类见 `stage-2-contract.md` 9.3 的表。`source_resource` 只投影 `provider`、`kind`、`external_key` 三个键。`organize_items` 在读的时候按主题名现取，只有 `suggestion_kind='organize'` 非空。

### 17.2 进入条件

- `state='pending'`，或 `state='later' AND later_until <= now`（到期不改状态，读的时候当成待处理；`now` 是本次请求的 `now_ms`）。`started`、`declined`、`expired` 不进。
- `kind='task'` 的所属事项必须还在进行中：未删除、未归档，`status` 不是 `done`、`canceled`。口径同服务层「开始」的检查（`src/matters/suggestions.py` 的 `_is_open_matter`），所以列出来的建议卡不会因为事项已结束而在「开始」时得到 409。`kind='matter'` 没有所属事项，不看这一条。
- 单来源上限同事项三张表，500 条；超出时 `truncated=true`。读到上限时留下的行：`urgency='now'` 在前，再按等待起点升序、`id` 升序。

### 17.3 排序和去重

- `waiting` 组的排序元组改为 `(0, -紧急程度, 1 if kind == 'start' else 0, waiting_since_ms, 事项优先级, id)`：同等紧急程度内建议卡排在其余四种之后，其余四种之间的顺序不变；截断到 `limit` 时同等紧急程度里先截掉建议卡。没有所属事项的建议卡按 `p1` 计，同 6.1。
- 建议卡不参与 D1 到 D4：读出来的建议不带事项内部主键，不算「这件事项有待审提案」，也不被任何规则去掉。建议之间的合并在写入时由 `matter_suggestion` 的部分唯一索引完成。

### 17.4 只读和安全

- 读取同其余事项来源：普通连接加 `PRAGMA query_only = ON`，只有一条 `SELECT`（带 `LEFT JOIN matter`）。不调服务层，不写库，不发事件。
- 返回体里没有能直接完成动作的值：开始、稍后、不需要要另调 `/api/assistant/suggestions/{id}/start|organize|later|decline`，服务端再校验一次状态。
- `title`、`why`、`next_step`、`new_matter_title` 是模型输出或用户粘贴的原文，前端只按纯文本渲染（`stage-2-contract.md` S7），返回字段内容分类登记为 `llm_output`。
- 建议来源读取失败时只把 `sources` 里 `suggestion` 一项标为 `failed`，其余来源照常返回（第 10 节）。

## 18. 阶段 6 的变更

阶段 6 加第七个来源 `closure`（收尾提议，不对应一张表，从派发、行动项、事项、事件现算）和第六种卡 `close`（确认关闭）。依据是 `stage-6-contract.md` 3.1 到 3.3；前面各节的字段、取值和判据不变，下面只写增量。测试在 `tests/decisions/test_decision_read_model_closure.py` 和 `tests/decisions/test_closure_gate.py`，现有测试只把来源数从六改成七、在完整形状里补上 `close` 键。

### 18.1 取值和形状的增量

| 项 | 增量 |
|---|---|
| `kind` | 加 `close`。参数缺省仍是全部，「今天」页、事项页、托盘弹窗三副牌堆不改参数就拿到它 |
| `sources` | 末尾加 `closure`，恒为七项 |
| 卡片 id | `closure:{事项公开编号}:{卡内最大的派发编号}`。卡里编号最大的那条被关掉、被答「不用了」或有了新动静时，编号会跟着变成一张新卡 |
| `answer_via` | `route` 加 `matter_item_closure`；`matter_public_id` 有值，其余为 `null`，不加新键 |
| `source_ref` | `table='matter_item_dispatch'`，`row_id` 取卡内最大的派发编号 |
| `DecisionItemDto` | 加明细 `close: DecisionCloseDto \| null`，七个明细键恒出现，恰有一个非空 |
| `bucket`、`answerable`、`urgency` | 恒为 `waiting`、`yes`、`info` |
| `waiting_since_ms` | 卡内各条提议时刻的最小值 |
| `matter` | 所属事项，所以 `?matter=` 过滤会留下这件事项的确认关闭卡 |
| `basis` | `matter_version` 取事项当前版本，`source_updated_at_ms` 取卡内最大的 `seen_at`，其余 `null` |

`DecisionCloseDto` 是 `{items: [{item_id, item_title, dispatch_id, seen_at_ms}]}`，1 到 10 条，按 `seen_at_ms`、`item_id` 升序。`item_title` 的内容分类是 `user_content`。

### 18.2 进入条件

- 数据条件 C1 到 C6 在 `src/matters/closure.py` 的 `closure_candidates` 一处，读模型和作答接口共用：行动项未删除、状态是未开始或进行中；所属事项在进行中；最新一次派发是 `done`；这次派发的结算事件是用户在界面上采纳的；采纳之后没有针对这条行动项的事件；所属事项没有未过期的待审提案。
- 时间条件只在读模型里判：结果被采纳不超过 14 天；采纳满 24 小时之后的第一个收尾时刻（工作日 `work_end` 前 60 分钟，不早于 `work_start`，`src/proactive/clock.py` 的 `first_wrap_up_at_or_after`）已经到了。
- 设置里「全部暂停」时这个来源返回空。
- 单来源最多读 500 条候选，超出时 `truncated=true`；一张卡最多 10 条，多出的等这些处理完再出现。

### 18.3 排序和去重

- `waiting` 组排序元组的第三位改成：建议卡 1，确认关闭卡 2，其余 0。同等紧急程度内确认关闭卡排最后，截断到 `limit` 时先截它。
- 确认关闭卡不参与 D1 到 D4。进入条件已经保证有待审提案的事项不出这张卡。

### 18.4 只读和安全

- 读取同其余事项来源：`PRAGMA query_only = ON` 的连接，只有 `SELECT`，另读一次主动设置。不调模型，不发通知，不写库，不写 `proactive_run`。
- 返回体里没有能直接完成动作的值：关闭和「不用了」要另调 `POST /api/matters/{matter_id}/item-closures`，服务端按 C1 到 C6 逐条重新核对，卡片带来的编号不能让不符合条件的行动项被关闭。这个接口只有界面调用，没有 Gateway 工具和 MCP 工具。
- 这个来源读取失败时只把 `sources` 里 `closure` 一项标为 `failed`，其余来源照常返回。

## 19. 回信卡

第八个来源 `item_draft`（表 `matter_item_draft`）和第七种卡 `send`（发送草稿）。规则是 `stage-2-contract.md` 6.12，下面只写增量。测试在 `tests/decisions/test_decision_read_model_item_draft.py`。

| 项 | 增量 |
|---|---|
| `kind` | 加 `send` |
| `sources` | 末尾加 `item_draft`，恒为八项 |
| 卡片 id | `item_draft:{草稿编号}`。重写后是一张新卡 |
| `answer_via` | `route` 加 `matter_item_draft`；加键 `draft_id`，其他来源为 `null` |
| `source_ref` | `table='matter_item_draft'`，`row_id` 是草稿编号 |
| `DecisionItemDto` | 加明细 `send: DecisionSendDto \| null`，八个明细键恒出现，恰有一个非空 |
| `urgency` | 建议是「等不了」时 `warn`，否则 `info` |

- 只列 `ready` 的草稿。发送中、已发出、过时和作废的都不列。
- 同一个任务有回信卡时，它的待审卡和反问卡不出；确认关闭在 `closure_candidates` 里排除。
- `body` 是模型写的，其余是邮件或 Teams 里的原文，前端一律按纯文本渲染。
- `attachments` 是写的时候抄下的文件名和大小。邮件卡没有附件时也要写明「不带附件」。
- 读模型只读。发送、撤回、作废另调 `/api/assistant/item-drafts/{id}/…`，服务端再核对一次。
