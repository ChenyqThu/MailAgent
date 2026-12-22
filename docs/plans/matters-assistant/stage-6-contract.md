# 阶段 6 接入契约（收尾提议、例行任务概览）

- **状态**：冻结 v1（2026-12-21 编排者验收）。各工作包按本文实现；改动本文要经编排者同意。第 9 节「等所有者定」的各项按默认值实现，所有者还没有看过。实现中发现本文和代码对不上时，停下说明，由编排者改本文。
- **代码基线**：本地 `main` 的 `b99d0d63`（库版本 v82，聊天库 v35）。工作区里收尾批还有在途改动（`git status` 可见），本文不依赖它们；第 7 节的拆包假设它们已经提交。
- **上游**：`design.md`（下称「方案」）2.4、6.2、6.5、6.6、7.7；`handoff.md`；`decision-read-model-contract.md`（下称「读模型契约」）；`shared-layer-contract.md`；`stage-2-contract.md`；`stage-4-contract.md` 第 2.8、11 节（这两项从阶段 4 挪出的原因）；`stage-5-contract.md`。
- **验收门**：方案没有给这两项单独的验收门。第 6.3 节给出可以写成测试的定义，第 6.4 节列出只能装机后确认的部分。
- 行号写作 `路径:行号`，都在写作时的工作区里核对过（基线加收尾批的在途改动；在途改动没有落在被引用的行上）。没有代码依据的判断标「推断」。

---

## 0. 结论

1. **「结果已看过、之后没动静」用现有数据就能判断，不加表、不加列，库版本不动。** 「看过」取「这条行动项最新一次派发的结果被用户在界面上采纳，或者那次派发是自动采纳档、结果交付时已经采纳」，「没动静」取「采纳之后没有任何针对这条行动项的事件」。判据见第 3.1 节。
2. **主动循环不加作业。** 提议在读模型里按「此刻」和设置算出来：安静期满之后的第一个收尾时刻（工作日下班前 60 分钟）一到，卡片出现。不调模型，不发通知，不写 `proactive_run`，不占每日预算和通知上限。
3. **读模型加第七个来源 `closure` 和第六种卡 `close`。** 一件事项一张卡，列出这件事项里可以关闭的行动项（最多 10 条）。同等紧急程度内排在所有其他卡之后。
4. **牌面三个选项**：「全部关闭」（只有一条时写「关闭」）、「逐个看」（去事项页）、「不用了」。牌面和牌堆组件不改，只加映射和出口。
5. **作答走一个新接口** `POST /api/matters/{matter_id}/item-closures`。关闭就是把行动项的 `status` 改成 `done`、写上 `completed_at`，和在事项页手动标完成是同一条写路径；「不用了」只追加一条事件。服务端每次作答都重新核对候选条件。
6. **撤销**：牌堆现有的 5 秒窗口内可以撤销，请求还没发出。过后在事项页把行动项改回未完成。不删任何数据。
7. **关闭不触发任何对外动作**：不发信、不发消息、不入队运行、不派发后置任务（第 3.6 节）。
8. **例行任务只做一个只读的概览，放在「设置 → 事项」里**，把带触发条件的自定义助手和带跟进规则的事项列在一起，每行跳回原来的编辑界面。不合并数据模型，不迁移数据，不加后端接口；原有入口都留。
9. **三个包、两批**：P6-1 收尾后端、P6-3 例行任务概览并行；P6-2 确认关闭卡等 P6-1 合入后做（第 7 节）。
10. **不做**：在卡上勾选其中几条、服务端撤销、让模型判断做没做完、统一的运行历史和反馈、概览里启停或编辑、下次运行时间（第 8 节）。

---

## 1. 安全线

所有者原话见 `handoff.md` 第 7 节。落到本阶段：

| 编号 | 规则 | 守在哪里 | 涉及的包 |
|---|---|---|---|
| S1 | 收尾提议不调模型、不发通知、不写库。读模型这条来源只有 `SELECT` | P6-1：读取前后事项库内容不变；测试里模型桩和 `deliver` 的调用次数为 0；`src/proactive/worker.py` 不改 | P6-1 |
| S2 | 关闭和「不用了」只能由用户在界面上作答。没有 Gateway 工具、没有 MCP 工具、主动循环和后台进程都不调用 | P6-1：静态测试断言 `src/matters/closure.py` 的写函数在 `src/` 里只被新路由引用；`frontend/src/ai-gateway/` 不改 | P6-1 |
| S3 | 关闭只改 `status` 和 `completed_at`，不删行，不产生任何对外动作 | P6-1：关闭前后 `async_jobs`、`matter_item_dispatch`、`email_scheduled_send`、通知中心的行数不变；有后置任务时后置不被派发 | P6-1 |
| S4 | 服务端按候选条件重新核对，卡片带来的编号不能让不符合条件的行动项被关闭 | P6-1：别的事项的编号、已有新动静的编号、派发编号对不上的编号都被跳过；全部被跳过时返回冲突 | P6-1 |
| S5 | 行动项标题和事项名是不可信文本，只以文本节点显示，不进日志、通知和模型 | 复用牌面已有的做法（`toDecisionCard.ts:8`）；`closure.py` 的日志只写编号和计数 | P6-1、P6-2、P6-3 |
| S6 | 例行任务概览只读，点一行只跳转 | P6-3：模块源码里没有写请求；点击只调跳转函数 | P6-3 |
| S7 | 不新增对外网络调用，不加依赖，不改库表结构 | `DB_VERSION` 82、`CHAT_DB_VERSION` 35、`package.json`、`pyproject.toml` 不动 | 全部 |

`ai-gateway/security/`、`src/services/send_guard.py`、`src/teams/send_guard.py`、审批暂存和恢复一行不改。

---

## 2. 现状

### 2.1 任务、派发和「结果」

- 方案里的「任务」是 `matter_item` 里 `kind='action'` 的行。业务状态在 `matter_item.status`（`open`、`in_progress`、`waiting`、`blocked`、`done`、`canceled`，`src/matters/models.py:46-52`），执行状态在另一张表 `matter_item_dispatch`，两者有意不合成一列（`models.py:58-61`）。
- 派发的结果是一份提案。用户采纳后，派发在同一个事务里变成 `done` 并写 `ended_at`（`src/matters/service_dispatch.py:843-907`、`src/matters/service_updates.py:295-297`）。**行动项自己的 `status` 不会因此变成 `done`**，除非提案里正好有一条改它状态的改动。所以存在「结果已经采纳、行动项还开着」的行，这就是收尾提议要找的。
- 谁采纳的有记录：结算事件 `item_dispatch_settled` 的 `actor_kind` 和 `source`（`service_dispatch.py:891-907`）。界面的写请求 `source` 缺省是 `desktop_ui`（`frontend/src/shared/api/matters.ts:41`），接口层把操作者一律记成 `user`（`src/api/routers/matters.py:173`）；自动采纳档的操作者是 `system`（`src/matters/run_service.py:1151-1173`）；Gateway 的事项工具带 `ai_gateway`（`frontend/src/ai-gateway/tools/matters.ts:103-116`），操作者同样被记成 `user`，所以只看操作者分不出「用户点的」和「对话里助手代点的」。
- 采纳这一个事务里的所有事件用同一个时刻（`service_updates.py:179`、`:332`、`:350`），派发的 `ended_at`、`updated_at` 也是它（`service_dispatch.py:878-879`）。
- 手动把行动项标完成：界面发 `{status:'done', completed_at}`，改回发 `{status:'open', completed_at:null}`（`frontend/src/shared/components/matters/detail/useMatterDetailMutations.ts:244-281`），后端是 `update_item`（`src/matters/service_items.py:114-117`、`:155-278`）。

### 2.2 主动循环和读模型

- 主动循环每 60 秒一拍，依次是规则预筛、快速通道和事件直达、简报、日间查看、每日清理（`src/proactive/worker.py:96-110`）。没有「收尾」这一步。
- `proactive_run.kind` 有 `CHECK`，取值只有五种（`src/proactive/models.py:12`、`src/mail/sync_store_schema.py:1119`）。加一种作业要重建这张表。
- 读模型六个来源、五种卡（`src/decisions/read_model.py:38-47`），整条路径只读（`read_model.py:5-8`）。排序元组在 `read_model.py:738-752`。
- 界面层的视图模型已经有第七种卡 `close`（`frontend/src/shared/decisions/types.ts:37`），图标和「产出」块也有（`DecisionCardView.tsx:102`、`:810-839`），只有原型在用。读模型的映射遇到不认识的种类会落到批准卡的牌面（`toDecisionCard.ts:223-232`），所以后端和前端的映射要一起上。

### 2.3 牌堆和作答出口

- 普通作答先在牌堆里等 5 秒再交给出口，这 5 秒里可以撤销（`store.ts:84`、`:305-321`、`:357-359`；时长取 `motion-tokens.ts:106`）。牌堆卸载时没交出的作答立即交出（`types.ts:460`）。
- 产品出口 `createDecisionActions` 按 `answer_via.route` 分发（`decisionActions.ts:202-264`）。`E_INVALID_STATE` 等错误码算「已在别处处理」，卡片撤下（`decisionActions.ts:35-42`）。没有 `undo` 出口。「放一边」只对提醒和建议发请求，其余只在本地移走（`decisionActions.ts:272-289`）。
- 「打开」：「今天」页和托盘弹窗对有所属事项的卡都是打开事项页（`openDecisionTarget.ts:41-50`、`trayActions.ts:37-45`）。
- 用读模型计数的地方：托盘的 `needs_me` 和补课计数数全部等待中的卡（`src/proactive/presence.py` 的 `build_ambient`、`catch_up`）；「今天」页的「要拍板」不数建议卡（`useTodaySections.ts:213-214`）；简报自己数提案、提醒、派发三类，不经读模型（`src/proactive/brief.py:181`）。

### 2.4 两套触发器

| | 自定义助手的触发器 | 事项跟进的触发器 |
|---|---|---|
| 存在哪 | `report_agent.trigger_json`（`type='custom'` 的行） | `matter.schedule_json`（`src/matters/triggers.py:3-9`） |
| 形状 | v1 单条，或 v2 `{v:2, triggers:[{id:'trg_…', enabled, kind, …}]}`（`src/agents/trigger.py:454-518`；v2 缺省开，`:400-417`） | v2 `{v:2, triggers:[{id:'mtr_…', kind, enabled, …}], actions?, agent?}`，老的单对象读的时候兼容；最多 8 条（`triggers.py:62`） |
| 触发方式 | `cron`、`schedule`、`email_filter`、`calendar_event_change`、`calendar_before_start`（`trigger.py:6-9`、`:99-115`） | `schedule`、`event`（三种）、`condition`（三种）、`manual`（`triggers.py:10-15`、`:43-57`） |
| 共用的部分 | `schedule` 的规则求值 `src/agents/schedule_rule.py` | 同左（`triggers.py:12`） |
| 总开关 | `MAILAGENT_CUSTOM_AGENTS_ENABLED`（`src/config.py:907-908`）加每个助手的 `enabled` | 每件事项的 `agent_enabled` |
| 谁调度 | `src/agents/trigger_worker.py` 的 `tick_loop`（定时类，`:230-248`）；邮件类由新邮件钩子触发 | `MatterAgendaWorker`，只扫进行中、`agent_enabled=1`、有 `schedule_json` 的事项（`src/matters/worker.py:245-250`、`:263-264`） |
| 跑出来的东西 | 一次无界面运行，能用哪些工具由 `tool_policy_json` 定 | 一份提案，只提议不直接改（`triggers.py:67-69`） |
| 用量控制 | 每个助手每天次数和单次时长（`trigger.py:49-51`） | 没有每事项的上限（`worker.py`、`run_service.py` 里没有找到次数或预算的判断） |
| 运行记录 | `GET /api/agent-runs`，团队页的记录档 | 每件事项自己的 `matter_run`，没有跨事项的汇总（`teamMembers.ts:33-35`） |
| 缺省 | 可以没有触发条件（`src/api/routers/reports.py:226-228`） | 新建事项缺省「每 3 天 09:00」（`triggers.py:287-312`） |

### 2.5 现有的入口

- 自定义助手：团队页（`/agents`）的成员清单，每个成员的设置档里编辑触发条件（`agents/settings/CustomAgentSettings.tsx:634`、`CustomTriggerSection.tsx`）。从别处打开某个助手的设置有现成函数 `navigateToAgentSettings`（`agents/navigation.ts:99-105`）。
- 事项跟进：事项页上的跟进规则弹窗 `MatterAgentConfigModal`（`MatterDetail.tsx:602`、`:1460-1470`）。从别处打开某件事项有现成做法 `useMatterNavigation.getState().open(publicId)` 再跳到 `/matters`（`matters/navigation.ts:5-19`、`MattersWorkspace.tsx:606-620`）。
- 团队页里已经有一个合成的成员「事项跟进」，设置档里只有全局缺省，逐事项的规则只写了一句「在那件事自己的页面里」（`teamMembers.ts:152-164`、`MatterFollowupSettings.tsx:56-60`）。
- 日历的议程已经把自定义助手和报告类助手的定时排成未来的时刻（`src/calendar_sync/agenda.py:5-8`），不含事项跟进。
- 所以现在没有一个地方能同时看到两类。

---

## 3. 收尾提议的设计

### 3.1 候选条件

一条行动项同时满足下面各条才会被提议。C1 到 C6 是数据条件，写成 `src/matters/closure.py` 里的一个查询函数 `closure_candidates`，读模型和作答接口共用这一处；C7、C8 是时间条件，只在读模型里判。

| 编号 | 条件 | 说明 |
|---|---|---|
| C1 | `kind='action'`、未删除、`status` 是 `open` 或 `in_progress`（空按 `open`） | `waiting`、`blocked` 不提：它们在等人或被挡着，不是做完了 |
| C2 | 所属事项在进行中：未删除、未归档、`status` 不是 `done`、`canceled`。收集箱里的任务也算 | 口径同 `read_model.py:112-114` |
| C3 | 最新一次派发（`id` 最大，写法同 `read_model.py:89`）的 `state='done'` | 有更新的派发在排队、在跑、在等回答、等审阅时都不成立 |
| C4 | 这次派发的结算事件（`dedupe_key = 'item_dispatch:{id}:settled'`）满足其一：`actor_kind='user'` 且 `source='desktop_ui'`；`actor_kind='system'` 且派发的 `exec_profile='autonomous'` | 等人审的结果，用户在界面上点了采纳才算；自动采纳档没有这一步，交付时采纳就算。对话里让助手代为采纳的不算。两种都只是提议，关闭由用户在界面上点 |
| C5 | 没有 `item_id` 是这条行动项、`happened_at` 晚于派发 `ended_at` 的 `matter_event` | 「之后没动静」。采纳事务里的事件时刻等于 `ended_at`（2.1），不算在内 |
| C6 | 所属事项没有未过期的待审提案（`review_status='pending' AND is_stale=0`）；收集箱里只看这条任务自己的派发交付的提案 | 有改动在等审阅时不提关闭；也避免关闭让那份提案过期。收集箱里的任务互不相干，别的任务在等审不影响这一条 |
| C7 | `ended_at + 24 小时` 之后的第一个收尾时刻已经到了 | 3.2 |
| C8 | `ended_at` 在最近 14 天内 | 过了就不再提，和建议的 14 天过期同一个数 |

「看过的时刻」`seen_at` 取派发的 `ended_at`。常量 `CLOSE_QUIET_MS`、`CLOSE_WINDOW_MS`、`CLOSE_ITEMS_PER_CARD = 10` 放在 `closure.py`，不进设置。

查询只用现有索引：从 `idx_item_dispatch_state`（`state, updated_at`）按 `state='done'` 和时间范围进（`done` 的行 `updated_at` 等于 `ended_at`，2.1），结算事件走 `uq_matter_event_dedupe`，C5 走 `idx_matter_event_timeline`。不建新索引。

### 3.2 什么时候提议

**不在主动循环里加作业。** 理由：加作业种类要重建 `proactive_run`（2.2）；这件事不调模型、不发通知、没有要保存的产出；读的时候算不会留下过期的提议。

- 收尾时刻：`work_days` 里的每个本地日，`work_end` 前 60 分钟，不早于 `work_start`。缺省设置下是工作日 17:00。
- 新的纯函数加在 `src/proactive/clock.py`：`first_wrap_up_at_or_after(ms, settings) -> Optional[int]`，从 `ms` 所在的本地日起往后看 8 天，返回第一个不早于 `ms` 的收尾时刻；`work_days` 为空时返回 `None`。时区和夏令时的落点用该文件现有的 `settings_zone`、`_at_ms`。
- 一条候选的提议时刻 `proposed_at = first_wrap_up_at_or_after(seen_at + 24 小时)`。`proposed_at <= now` 才进卡片。所以白天看过的结果最早在第二个工作日的傍晚被提议；没答的卡留到答了或过了 14 天为止。
- 设置里「全部暂停」（`paused`）为真时，这个来源返回空。不加单独的开关。
- 应用整晚没开、第二天早上才开：卡片照样在（它是算出来的，没有「错过」）。

### 3.3 读模型的增量

写法照读模型契约第 17 节（阶段 2 加建议卡时的增量）。

| 项 | 增量 |
|---|---|
| `kind` | 加 `close`。`GET /api/decisions?kind=` 接受它 |
| `sources` | 末尾加 `closure`，恒为七项。读失败只把这一项标 `failed` |
| 卡片 | 一件事项一张。`id = 'closure:{事项公开编号}:{卡内最大的派发编号}'`：有新的行动项加进来时是一张新卡；卡里编号最大的那条离开（被关掉、被答「不用了」或有了新动静）时编号也会变（实现时更正） |
| `bucket`、`answerable`、`urgency` | 恒为 `waiting`、`yes`、`info` |
| `waiting_since_ms` | 卡内各条 `proposed_at` 的最小值 |
| `matter` | 所属事项，所以事项页的牌堆（`?matter=`）也会拿到它 |
| `basis` | `matter_version` 取事项当前版本，`source_updated_at_ms` 取卡内最大的 `seen_at`，其余 `null` |
| `answer_via` | `route` 加 `matter_item_closure`；`matter_public_id` 有值，其余 `null`。不加新键 |
| `source_ref` | `table='matter_item_dispatch'`，`row_id` 取卡内最大的派发编号 |
| 明细 | `DecisionItemDto` 加 `close: DecisionCloseDto \| null`，七个明细键恒出现，恰有一个非空 |
| 排序 | 排序元组第三位改成：建议卡 1，确认关闭卡 2，其余 0。同等紧急程度内确认关闭卡排最后，截断时先截它 |
| 去重 | 不参与 D1 到 D4（不带事项内部主键）。C6 已经保证有待审提案的任务不出这张卡 |
| 上限 | 单来源最多读 500 条候选，超出标 `truncated`；一张卡最多 10 条，按 `seen_at` 升序取，多出的等这些处理完再出现 |

```text
DecisionCloseDto     { items: DecisionCloseItemDto[] }          # 1 到 10 条，按 seen_at_ms、item_id 升序
DecisionCloseItemDto { item_id: int, item_title: str, dispatch_id: int, seen_at_ms: int }
```

字段名用 `item_title`，不用 `title`，同 `DecisionAnswerDto.item_title`：它不在 `tests/api/test_display_prose_contract.py` 扫描的名字里，内容分类是 `user_content`。

读取方式同其余事项来源：`PRAGMA query_only = ON` 的连接，另读一次设置（`load_proactive_settings`，只有 `SELECT`）。

### 3.4 牌面和选项（P6-2）

| | 只有一条 | 多条 |
|---|---|---|
| 标题 | 「{行动项标题}」可以关闭了吗？ | 这 {n} 件任务可以关闭了吗？ |
| 背景行 | 「结果已经看过，之后没有新动静」 | 前三条的标题各一行，超过三条加一行「还有 {m} 件」 |
| 来源行 | 事项名 ·「助手提议关闭」· 多久之前 | 同左 |
| 选项 1（推荐） | 「关闭」 | 「全部关闭」 |
| 选项 2 | 「不用了」 | 「不用了」 |
| 选项 3 | 「去事项页」 | 「逐个看」 |

- 选项 1、2 的 `role` 是 `commit`，`verb` 复用现有的 `accept`、`decline`，不给 `DecisionVerb` 加新值。选项 3 的 `role` 是 `open`，只在「今天」页和托盘弹窗出；事项页的牌堆不出（人已经在这件事项里，同提醒卡的做法，`toDecisionCard.ts:67`）。
- 「逐个看」不新做界面：打开事项页，在那里用现有的勾选逐条标完成。标完成的那条有了新事件，自己从卡里消失。
- 没有自由输入。「放一边」沿用现有行为，只在本地移走，不发请求。
- 不填 `outputs`、`links` 等可选块，牌面走通用的标题加背景行。
- 「今天」页的「要拍板」计数把 `close` 和 `start` 一样排除（`useTodaySections.ts:214` 改一行）。
- 动效不新增：出牌、抛出、撤销都是牌堆现有的。

### 3.5 作答接口（P6-1）

`POST /api/matters/{matter_id}/item-closures`，鉴权同 `/api/matters` 其余接口。新路由文件 `src/api/routers/matter_closure.py`，写法照 `matter_deps.py`。

```text
请求  { decision: 'close' | 'decline',
        items: [{ item_id: int, dispatch_id: int }],      # 1 到 10 条，item_id 不重复
        mutation: MutationEnvelope }                      # expected_version 可省略
返回  { closed: int[], declined: int[],
        skipped: [{ item_id: int, code: 'not_candidate' | 'conflict' }],
        version: int | null }
```

- 先查重放：同一条行动项对同一次派发已经关过或答过「不用了」的（按下面两个幂等键查得到事件），按原结果计入 `closed` 或 `declined`，不再写。
- 其余的逐条核对：这条行动项此刻满足 C1 到 C6，并且它最新的派发就是请求里的 `dispatch_id`。不满足的进 `skipped`（`not_candidate`），不报错。C7、C8 不在这里判。
- `close`：对通过核对的每一条调现有的 `update_item`，补丁是 `{status:'done', completed_at: 此刻}`，幂等键 `item_close:{item_id}:{dispatch_id}`，`source` 和操作者取请求里的。逐条各自一个事务；某一条撞版本冲突时进 `skipped`（`conflict`），其余照做。
- `decline`：在一个事务里给每一条追加一条事件，种类是新的 `item_close_declined`，`item_id` 是这条行动项，`dedupe_key = 'item_close_declined:{item_id}:{dispatch_id}'`，载荷只有 `dispatch_id`。不改事项版本，不改 `last_activity_at`。这条事件让 C5 不再成立，所以这条行动项不会再被提议，直到它有新的被采纳的结果。
- 一条都没处理成（全部在 `skipped`）时返回 `E_INVALID_STATE`；事项不存在返回 `E_MATTER_NOT_FOUND`；`items` 为空、超过 10 条或有重复返回 `E_INVALID_ARG`。前两种在牌堆里显示「已在别处处理」并撤下卡片（`decisionActions.ts:35-42`）。
- `closure.py` 里不写 `source="…"` 字面量（时间线的来源标签闸会把它抽走，`src/matters/service.py:178-181`、`frontend/tests/shared/matterTimelineModel.test.ts:1135-1140`）；写事务只用 `service._transaction()`（闸在 `tests/matters/test_matter_changed_event.py:206-227`）。
- 新事件种类要登记的地方：`src/matters/events.py:75-128` 的常量和清单；文案 `matters.events.item_close_declined`、`matters.narrative.item_close_declined`（中英文）；`matterTimelineModel.ts` 加一个分支（照 `:860-863`）；`frontend/tests/shared/matterTimelineModel.test.ts` 的样例表。时间线上的句子写「没有同意关闭这条行动项」。
- 前端客户端 `answerItemClosures(matterId, decision, items)` 加在 `frontend/src/shared/api/assistant.ts`，类型取自重新生成的 `openapi.gen.ts`。
- 出口（P6-2）：`decisionActions.ts` 加 `matter_item_closure` 分支，`accept` 发 `close`，`decline` 发 `decline`，`items` 取卡片的 `close.items`；成功或冲突后 `refreshMatter`。部分被跳过仍算成功。

### 3.6 撤销，以及关闭不会触发什么

- 撤销窗口：牌堆现有的 5 秒。窗口内撤销时请求没有发出。
- 窗口过后：「关闭」可以在事项页把行动项改回未完成，数据一条不少（关闭只改了两列，事件照常留痕）。「不用了」没有撤销，代价只是这一轮不再提。
- 关闭之后会发生的只有：事项页和牌堆刷新（`matter.changed`，`service.py:165-187`）；依赖它的后置任务解除阻塞，**不会自动派发**（`src/matters/item_deps.py:6-8`）；它的超期提醒随下一次提醒核对收掉（推断）。
- 不会发生的：`update_item` 这条路径里没有通知、没有入队（`service_items.py:155-278`、`service.py:1259-1308`）；事项的事件类触发器只认 `resource_linked`、`resource_updated` 两种事件和会议结束（`triggers.py:43-50`、`worker.py:322-341`），条件类触发器只认三种打开着的提醒（`triggers.py:55-57`），`item_updated` 和 `item_close_declined` 都不在其中；后端没有订阅 `matter.changed` 去做对外动作的代码。
- 关闭不发信、不发消息、不调模型、不碰发送令牌和两个发送守卫。

### 3.7 不可信内容

卡面上的任务标题来自 `matter_item.title`，事项名来自 `matter.title`。它们可能是用户写的，也可能来自被采纳的提案或建议，源头是邮件、Teams 内容或模型输出。处理：后端原样返回，不拼句子；前端只放进文本节点（`toDecisionCard.ts:8-9` 的现有规则）；这条链路上没有模型调用、没有通知，标题不会被当成指令。

---

## 4. 例行任务概览的设计（P6-3）

**放在哪**：「设置 → 事项」页，「助手主动」一节之后加一节「例行任务」（`settings/tabs/MattersTab.tsx:103` 之后挂一行）。这一页本来的定位就是「只做深链，不复制配置面」（`MattersTab.tsx:4-6`）。新组件放新目录 `frontend/src/shared/components/settings/routines/`。原有的团队页、事项页、日历三处入口都不动。

**数据**：全部用现有接口，不加后端。

- 自定义助手：`useReportConfig()`（`agents/hooks.ts:158-178`，即 `GET /api/report-agents`），取 `type='custom'` 的行。`useCustomAgentsEnabled()`（`agents/hooks.ts:328-336`）为假时不列这一类。
- 事项：`useInfiniteQuery(matterLiveListOptions(api))`（`matters/hooks.ts:48-50`），和事项清单页共用缓存；有下一页就自动取完，写法照 `useMatterListRows.ts:136-152`。触发条件用 `parseTriggerEntries(matter.schedule_json)` 解析（`matterSchedule.ts:83-96`）。`useMatterFlags()` 的 `mattersEnabled` 为假时不发这个请求、不列这一类（同 `MattersTab.tsx:30-37`）。

**哪些算一行**（一个助手或一件事项一行，不是一条触发条件一行）：

| 类 | 进列表的条件 | 「生效中」的条件 | 依据 |
|---|---|---|---|
| 自定义助手 | 至少有一条触发条件 | 助手 `enabled`，且至少一条触发条件启用（v1 单条视为启用） | `trigger_worker.py:230-248` |
| 事项跟进 | 事项 `status` 不是 `done`、`canceled`，且至少有一条不是 `manual` 的触发条件 | `agent_enabled` 为真，且至少一条非 `manual` 的触发条件启用 | `worker.py:245-250`、`:263-264` |

不满足「生效中」的显示「已停用」。只有手动触发的、没有触发条件的不进列表。

**每行显示**：类别（「自定义助手」或「事项跟进」）、名称（助手标题或事项名，纯文本）、触发方式摘要、状态、一个「打开」按钮。

- 摘要用现有文案键，不新写：助手侧 `agents.custom.card.triggerCron`、`triggerSchedule`、`triggerEmail`、`triggerCalendarChange`、`triggerCalendarBefore`（`calendar/detail/AgentEntryDetail.tsx:39-98` 的同一批）；事项侧定时类用 `sentenceText`，事件和条件类用 `matters.trigger.event.*`、`matters.trigger.condition.*`。只写启用的触发条件，最多两条，多的写「等 {n} 条」。不在前端算下一次运行的时刻（`teamMembers.ts:8-10` 的既有取舍）。
- 排序：生效中在前；同状态内自定义助手在前、事项在后；再按名称。事项行超过 10 行时其余收起，一个按钮展开。
- 「打开」：助手行调 `navigateToAgentSettings(navigate, agentId)`；事项行调 `useMatterNavigation.getState().open(publicId)` 再跳 `/matters`。跟进规则弹窗由用户在事项页上自己点开。
- 状态：读取中写一行说明；某一类读失败时只在那一类的位置写「读不到」加重试，另一类照常；都没有时写「没有会自己开跑的任务」。
- 文案加在 `settings.json` 的 `settings.routines` 下，中英文都有。没有动画。按钮可以用键盘操作。

---

## 5. 接口与事件（冻结）

| 名称 | 方向 | 形状 | 包 |
|---|---|---|---|
| `GET /api/decisions` | — | `kind` 加 `close`，`sources` 加 `closure`，`answer_via.route` 加 `matter_item_closure`，条目加 `close` 明细（3.3） | P6-1 |
| `POST /api/matters/{matter_id}/item-closures` | 渲染进程 → 后端 | 3.5 | P6-1 |
| `matter_event.kind` 新值 `item_close_declined` | — | 3.5 | P6-1 |
| `first_wrap_up_at_or_after(ms, settings)` | 后端内部 | 3.2 | P6-1 |
| 前端客户端 `answerItemClosures` 和类型 | — | 3.5 | P6-1 |

不新增 SSE 事件：作答后的刷新靠现有的 `matter.changed`；到了收尾时刻卡片出现靠牌堆现有的 90 秒轮询和窗口获得焦点时的重读。不新增 IPC、设置键、Gateway 路由、MCP 工具。

---

## 6. 测试要求

### 6.1 每包必须有的测试

- **P6-1**：C1 到 C6 每条各一个「差这一条就不是候选」的用例（含 `waiting`、`blocked`、最新派发在跑、来源是 `ai_gateway`、采纳后改过标题、采纳后又派发、事项已归档、事项有待审提案）；采纳之后立刻读，C5 成立（钉住 2.1 的「同一个时刻」）；`first_wrap_up_at_or_after` 的周末、夏令时、`work_days` 为空、`work_end - 60 分钟` 早于 `work_start`；C7、C8 的边界；`paused` 时为空；卡片的完整形状、`id`、排序排在建议卡之后、`?matter=` 过滤、每卡 10 条上限、单来源上限；来源读失败时其余来源照常。作答接口：关闭后状态和 `completed_at`、事件、返回体；S3、S4 的断言；「不用了」之后不再是候选，新的被采纳结果之后又是；重放；全部被跳过返回冲突；部分被跳过返回成功。S2 的静态测试。读模型现有测试只把来源数从六改成七、在完整形状里补上 `close` 键；`frontend/tests/shared/decisions/fixtures.ts` 的基础形状补 `close: null`。
- **P6-2**：单条和多条的牌面（标题、背景行、选项和顺序、推荐项）；事项页牌堆不出「逐个看」；标题里带 Markdown、链接、`<img>` 的按字面显示；出口对 `accept`、`decline` 发的请求体；`E_INVALID_STATE` 归为冲突；「要拍板」不数这张卡；托盘门测试（`frontend/tests/components/tray/trayGate.test.tsx`）把确认关闭卡加进去，变成六种。
- **P6-3**：行的推导（两类各自的进列表条件和「生效中」条件，逐条对照第 4 节的表）；摘要对每种触发方式的文字；排序和收起；两种「打开」各调对的函数；一类读失败时另一类照常；模块源码里没有写请求。

### 6.2 变异检查（主会话验收时做）

至少：C4 去掉 `source` 的判断；C5 的 `>` 改成 `>=`；C3 不取最新派发；作答接口不重新核对候选；`decline` 不写事件；关闭时顺手调了派发；排序里确认关闭卡不排最后；概览把只有手动触发的事项列进去；概览的「生效中」不看 `agent_enabled`。

### 6.3 验收门的自动化定义

> **门 1（收尾提议）**：一条行动项的派发结果被用户在界面上采纳，此后 24 小时没有针对它的任何事件。到下一个收尾时刻之后，读模型返回一张含它的确认关闭卡，之前不返回。对这张卡答「关闭」后，它的状态是已完成，卡不再返回，库里没有新增任何派发、任务、延迟发送和通知。换一条同样的行动项答「不用了」，卡不再返回；它再被派发、结果再被采纳并满足时间条件后，卡重新返回。

写成一条后端测试（P6-1，`tests/decisions/` 下新文件），用假时钟走完上面的时间线，库里的行数前后对比。

> **门 2（例行任务概览）**：每个带触发条件的自定义助手、每件进行中且带非手动触发条件的事项，在概览里恰有一行；「生效中」和两个调度器各自扫描的条件一致；点任何一行只发生跳转。

写成一条前端测试（P6-3），数据用虚构的助手和事项各若干，覆盖第 4 节表里的每个分支。

### 6.4 只能装机后由所有者确认

1. 真实的一天里，傍晚 17:00 之后牌堆里是否出现确认关闭卡，数量是否合理。真实数据里有多少行动项满足候选条件没有估过。
2. 牌面在「今天」页、事项页、托盘弹窗三处的样子；只有一条和有多条时的留白（固定牌高，`handoff.md` 第 9 节）。
3. 关闭后事项页上那条行动项的样子，改回未完成是否顺手。
4. 托盘圆点在有确认关闭卡时亮起，是否嫌打扰（第 9 节 Q9）。
5. 概览里事项行的数量和顺序是否可用；两种「打开」落到的位置。

「今天」页、事项页和设置页可以用隔离后端加网页版前端走查；托盘弹窗不能（`stage-5-contract.md` 6.4）。

---

## 7. 工作包和批次

| 包 | 内容 | 只许改的文件 | 依赖 | 建议档位 | 批次 |
|---|---|---|---|---|---|
| **P6-1 收尾后端** | 3.1、3.2、3.3、3.5、3.6；门 1 | 新建 `src/matters/closure.py`、`src/api/routers/matter_closure.py`、`src/api/schemas/matter_closure.py`；改 `src/matters/events.py`（加一个种类）、`src/proactive/clock.py`（加一个函数）、`src/decisions/read_model.py`、`src/api/schemas/decisions.py`、`src/api/routers/decisions.py`（只改参数说明）、`src/api/app.py`（只加登记的两行）；`frontend/src/shared/api/assistant.ts`（加一个函数）、`frontend/src/shared/types/openapi.gen.ts`（脚本生成）、`frontend/src/shared/components/matters/matterTimelineModel.ts`（加一个分支）、文案 `matters.json` 中英文（各加两个键）；测试：`tests/decisions/`、`tests/matters/`、`tests/proactive/test_proactive_clock.py`、`tests/api/` 下新文件或追加，`frontend/tests/shared/matterTimelineModel.test.ts`（加一条样例）、`frontend/tests/shared/decisions/fixtures.ts`（补一个键） | 无 | 复杂档 | 1 |
| **P6-3 例行任务概览** | 第 4 节；门 2 | 新建 `frontend/src/shared/components/settings/routines/` 下的文件；改 `settings/tabs/MattersTab.tsx`（只挂一行）、文案 `settings.json` 中英文（加 `settings.routines`）；`frontend/tests/` 下新文件 | 无 | 常规档 | 1 |
| **P6-2 确认关闭卡** | 3.4、3.5 的出口 | 改 `frontend/src/shared/decisions/toDecisionCard.ts`、`frontend/src/shared/components/matters/decisions/decisionActions.ts`、`frontend/src/shared/components/today/useTodaySections.ts`（一行）、文案 `decisions.json` 中英文（加键）；测试：`frontend/tests/shared/decisions/` 和 `frontend/tests/components/matters/decisions/` 下新文件，`fixtures.ts`（加一张虚构卡）、`tests/components/tray/trayGate.test.tsx`、`tests/components/today/pendingDecisionsCount.test.tsx` | P6-1 合入 | 常规档 | 2 |

- **都不许改**：`src/proactive/worker.py`、`runs.py`、`deliver.py`、`presence.py`、`settings.py`、`models.py`；`src/mail/sync_store*.py`；`src/matters/service*.py`、`item_deps.py`、`triggers.py`、`worker.py`；`src/agents/`；`src/api/routers/assistant.py`、`matters.py`；`frontend/src/shared/decisions/` 里除 `toDecisionCard.ts` 以外的文件；`frontend/src/electron/`；`frontend/src/ai-gateway/`；团队页、事项页、日历的现有组件；第 1 节末尾列的安全文件。
- 更正（实现时发现）：P6-1 重新生成类型后，`decisionActions.ts` 里按 `answer_via.route` 分发的 `switch` 不再穷尽，类型检查报错。这个文件归 P6-2，P6-1 只在那里加一个返回失败的占位分支让类型检查通过，真分支由 P6-2 补。
- 批 1 两包文件不重叠。P6-1 要动的 `read_model.py`、`frontend/src/shared/api/assistant.ts` 和 P6-2 要动的 `toDecisionCard.ts`、`decisionActions.ts` 此刻有别的包在改，开工前确认工作区里它们没有在途改动。
- P6-1 做完后、P6-2 合入前，后端已经会返回 `close` 卡，而前端会把它画成批准卡（2.2）。两包之间不要装机，也不要把 P6-1 单独发出去。
- 读模型契约要补一节「阶段 6 的变更」（照它的第 17 节，内容取本文 3.3）。它不放进工作包，由主会话在 P6-1 验收后补。
- 做完的标准：各包 6.1 的测试、后端 `tests/config tests/agent_eval` 和改动相关的目录、ruff、前端类型检查、lint、`tests/shared`、`tests/outbound-exits.test.ts`、`check:openapi` 都看到退出码为 0；主会话做 6.2 的变异检查。

---

## 8. 范围之外

- **收尾**：在卡上勾选其中几条再关；服务端的撤销出口；让模型判断任务做没做完；对没有派发过的任务（用户自己做的）提议关闭；提议关闭整件事项；提议的通知；采纳率之类的度量；牌面上列出产出。
- **例行任务**：合并两套触发器的数据模型、迁移数据；统一的运行历史、「有帮助吗」的反馈、用量控制（方案 2.6、5.1）；在概览里启停或编辑；下次运行时间和上次运行结果；把内置的报告类助手列进来；在团队页的「事项跟进」成员下列出逐事项的规则；把例行任务记成任务的来源（方案 2.3）。
- 外部 Agent 通过 MCP 读取或作答确认关闭卡（同 `stage-5-contract.md` 第 8 节）。
- 改库的表结构。

---

## 9. 等所有者定（都按默认值做）

| 编号 | 问题 | 默认值 | 代价和备选 |
|---|---|---|---|
| Q1 | 「结果已看过」算什么 | 用户在界面上采纳了结果，或者派发是自动采纳档（C4） | 自动采纳的结果用户不一定看过，靠结果通知和 24 小时安静期兜底。在对话里让助手代为采纳的任务不会被提议关闭 |
| Q2 | 安静期多长 | 24 小时 | 当天看过的结果最早第二个工作日傍晚才提。备选：当天傍晚就提 |
| Q3 | 收尾时刻 | 工作日，下班前 60 分钟；不进设置 | 不能单独调。备选：跟着当天最后一次日间查看 |
| Q4 | 提议留多久 | 结果被采纳后 14 天内 | 过了不再提，任务留着由用户自己关 |
| Q5 | 哪些状态的任务会被提议 | `open`、`in_progress` | 等人的、被挡着的不提 |
| Q6 | 卡的粒度 | 一件事项一张，最多列 10 条 | 几件事项各有一条时会有几张卡。备选：全部事项合成一张，那样「逐个看」没有落点，要新做界面 |
| Q7 | 推荐项 | 「全部关闭」是推荐项，按回车就选它 | 一次按键关掉多条，靠 5 秒窗口兜底。备选：不设推荐项 |
| Q8 | 撤销 | 只有牌堆的 5 秒；过后去事项页改回 | 备选：做服务端撤销出口，要给牌堆的产品出口加 `undo` |
| Q9 | 这张卡算不算「需要我」 | 算：托盘圆点、状态句、补课计数都包含它；「今天」页的「要拍板」和简报的计数不包含 | 傍晚有提议时托盘圆点会亮。备选：从托盘计数里排除，要改 `presence.py` |
| Q10 | 事项有待审提案时 | 不提议关闭它下面的任务（C6） | 提案一直不审的事项收不到提议 |
| Q11 | 开关 | 没有单独的开关，「全部暂停」时不出卡 | 备选：在「助手主动」里加一个开关，要加设置键 |
| Q12 | 概览放在哪 | 「设置 → 事项」里「助手主动」之后 | 备选：团队页。那里要动成员清单的结构 |
| Q13 | 概览列什么 | 带触发条件的自定义助手、进行中且带非手动触发条件的事项 | 新建事项缺省就有「每 3 天」的跟进，事项行可能很多，所以超过 10 行收起。内置报告类助手不列 |
| Q14 | 点事项行 | 只打开事项页 | 备选：直接弹出跟进规则弹窗，要给 `useMatterNavigation` 加一个参数并动 `MattersWorkspace.tsx` |

---

## 10. 方案前提的更正

| 方案或前几份契约的原文 | 实际 | 本文的处理 |
|---|---|---|
| 「新增三种作业：晨间简报、日间查看、收尾」（方案 7.7） | 作业种类有 `CHECK`，加一种要重建表；收尾不调模型、不发通知、没有产出要存 | 不加作业，读的时候算（3.2） |
| 「『结果已看过』没有数据（推断）」（`stage-4-contract.md` 2.8） | 结算事件记了谁、从哪个入口采纳的 | 用它判断，不加列（3.1 的 C4） |
| 确认关闭卡的选项是「关闭 / 再看看」，一个任务一张（方案 6.5、原型） | 方案 2.4、6.6 同时说「批量关闭」 | 一件事项一张，三个选项（3.4） |
| 「待审阅：步骤全部完成，有结果」「已解决：确认结果，或同意助手的关闭提议」（方案 6.3） | 代码里没有「待审阅」这个任务状态；派发结束和行动项完成是两回事（2.1） | 关闭就是把行动项标成已完成 |
| 「自定义助手的触发器……设置里管」（`stage-4-contract.md` 2.8） | 在团队页的成员设置档里管，不在设置页；团队页还有一个合成的「事项跟进」成员；日历里也有助手的定时 | 2.5；概览另放一处，不动这三处 |
| 「合并事项触发器与自定义 Agent 触发器的入口」（方案 6.2） | 两套的触发方式、产出、用量控制都不同（2.4） | 只做只读概览，不合并（第 4 节） |
| 「读模型能产出的五种卡」（`stage-5-contract.md` 6.3） | 加了第六种 | 托盘门测试扩到六种（6.1 的 P6-2） |
| `sources` 恒为六项（读模型契约 17.1） | 加了第七个来源 | 3.3 |
