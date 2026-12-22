# 阶段 4 接入契约（规则与缓冲）

- **状态**：冻结 v1（2026-12-20，初稿经编排者两轮审阅后冻结）。改动本文要经编排者同意；第 16 节「等所有者定」的各项先按默认值实现，所有者答复后改本文再改代码。实现中发现本文和代码对不上时，停下说明，由编排者改本文。
- **代码基线**：`main` 的 `11a45fb5`（库版本 v81）。
- **上游**：`design.md`（设计方案，下称「方案」）；`handoff.md`；`decision-read-model-contract.md`（下称「读模型契约」）；`stage-1b-contract.md`（下称「1B 契约」）；`stage-2-contract.md`（下称「阶段 2 契约」）；`stage-3-contract.md`（下称「阶段 3 契约」）。
- **验收门**（所有者定，不能改）：每次规则放行在活动记录可查；撤销窗口内撤销后没有任何外发。第 13.3 节给出两条门各自的自动化测试，第 13.5 节列出只能真机确认的部分。
- 行号依据写作 `路径:行号`，都在基线上核实过。没有写目录前缀的前端文件相对 `frontend/src/shared/`，Gateway 文件相对 `frontend/src/ai-gateway/`；后端写全 `src/...`。没有代码依据的判断标「推断」，没有跑过的行为标「未实测」。
- **本阶段的特殊性**：前三个阶段没有放宽过任何对外动作的门槛，阶段 4 是第一次引入「不问就做」。本文把每一处改动标成「收紧」或「放宽」两类，工作包也按这两类分批（第 14 节）。**放宽类的包在所有者看过第 16 节的安全默认值之后才开。**

---

## 0. 结论

1. **规则只决定「问不问」，不决定「有没有」。** 阶段 4 不改语境模式矩阵、不改各运行的腰带、不往任何无人值守的运行里加工具。发送类工具（`outbound` 类）仍然只在手动对话里注册（`tools/policy.ts:587-588`），所以「不问直接做」在结构上只可能发生在手动对话里（第 2.1 节、第 4 节）。
2. **出厂零放行。** 迁移不播种任何规则；收紧批交付后，规则只有「不做」和「先问我」两档；「不问直接做」和「通常不问」两档在放宽批才被服务层接受（第 3 节、第 14 节）。
3. **能被规则放行的动作只有一种：手动对话里经 `email_prepare_send` 发出的邮件。** 理由是它是唯一同时具备四样东西的出口：Gateway 和后端的双重守卫、后端延迟队列、到点前能撤回、内容哈希能把放行记录和实际发出的内容绑在一起（第 2.4 节）。Teams 发送、日历回复和改期、删除、Notion 助手、网页提交一律不能被放行，规则对它们只能是「不做」或「先问我」（第 4.3 节）。
4. **硬性清单落成七条结构化的判据**（第 4.4 节）：动作类别不在可放行集合；不是手动对话；会话不是人在本机界面里开的普通会话；这个会话里出现过外部内容（会话级、粘性，记忆文档也算）；有本人从没发过信的外部收件人；正文或主题命中敏感词、有密送，或有解析不出的收件人；一小时内放行次数超限。任何规则和「本任务内」授权都盖不过它们。按默认值，能放行的只有「从头到尾没读过任何东西、没开记忆的对话里，直接说发给谁、说什么」这一种情形。
5. **判定的权威在后端。** 新接口 `POST /api/standing-rules/evaluate`（只收本地令牌）读规则、做硬性清单、写命中记录，再回答 Gateway。Gateway 只决定什么时候去问、拿到回答后怎么走现有的审批阶梯；接口失败、超时、回答不合法一律出卡（第 5 节）。
6. **先留痕再放行。** 后端先只读地找匹配的规则和授权，一条都没有就直接回答「没有规则」、不开写事务；要写记录时才开写事务，在事务里重读再判，提交之后才回答。Gateway 收到的「放行」不带命中编号就当「出卡」处理（第 6 节）。
7. **令牌照旧由 Gateway 在 `guard.verify` 和 `guard.consume` 之后签发，签名格式不变。** 放行的依据是命中记录：Gateway 判定时把审批记录的幂等键和内容哈希交给后端存进命中记录；凡是因放行免卡的发送，`send-approved` 请求必须带 `releaseHitId`，后端按这个编号取记录，核对幂等键、内容哈希、规则仍有效、记录没被用过，再在一个事务里标记用掉并排队。不带 `releaseHitId` 的请求完全照现状走，不查命中记录。发送令牌和 `src/services/send_guard.py` 一行不改（第 10.6 节）。
8. **撤销窗口是收紧。** 被放行的邮件在后端队列里等「放行窗口」（默认 60 秒，可设 30 到 300 秒）；窗口内可以在聊天卡片、全局待发提示、设置里的放行记录三处撤回。和现有 10 秒队列共用一张表、一个发送线程，按新列 `release_basis` 分两种语义：被放行的那一种在进程重启、应用退出、到点后没能及时发出、规则或授权被撤销时一律**不发**；人亲手批准的发送保持现状（第 10 节）。
9. **「本任务内」授权只在手动对话里、只对发信。** 「任务」就是这一个对话会话；授权只覆盖批准时那组收件人的子集，4 小时有效，Gateway 重启即失效。授权记录落盘，但只存会话、动作类别、收件人和 Gateway 的启动编号，不存任何被批准的参数（第 9 节）。
10. **规则只能从界面建。** 设置页和聊天审批卡上的「以后这类……」两处入口，都调 `POST /api/standing-rules`。没有任何 Gateway 工具、对外 MCP 工具、飞书指令、技能能调它，由闸测试守着。人批准过的 `run_command` 和电脑操作是现有的已知边界，阶段 4 不扩大也不缩小（第 7.4 节）。
11. **撤销规则立即生效，含正在排队的。** 撤销和取消这条规则放行过、还在排队的邮件在同一个事务里；Gateway 那边已经拿到「放行」但还没交给后端的，`send-approved` 时会因规则已撤销被拒（第 8 节）。
12. **待审批请求重启后仍然失效，被批准的参数不落盘**（三问之二的默认值）。「曾经暂停过、因重启失效」的无参数记录已经存在（`chat_model.ts:104-107` 的 `paused_marker_json`），阶段 4 不新增。方案 7.6 的 `approval_request` 表不建（第 2.7 节、第 17 节）。
13. **「收尾提议」和「例行任务入口合并」不在阶段 4 做。** 两者和验收门无关；现有代码里没有收尾作业，也没有「结果已看过」的数据；例行任务是自定义助手触发器和事项跟进触发器两套，合并是一次独立的界面改造（第 11 节）。
14. **库升级到 v82**：三张新表、延迟发送表加三列，纯增量；聊天库升到 v35，会话表加两列粘性标记：「出现过外部内容」和「注入过记忆」，原因分开记（第 3 节）。
15. **十个包、七批。** 前四批是收紧类：P4-1 单独先做（建表和词表），然后 P4-3 ∥ P4-4（Gateway 判定接线、撤销窗口机制），P4-2（规则服务），P4-5 ∥ P4-6（设置页、从卡建规则）。后三批是放宽类，单独成批：P4-7 ∥ P4-8a（放行判定和发送绑定、会话外部内容标记），P4-8b（Gateway 放行路径），P4-9（前端放行入口）（第 14 节）。

---

## 1. 安全线

阶段 4 的每一处都要满足下面十四条。每条后面标「收紧」「放宽」或「不变」，验收逐条核对（第 13.1 节有对应的检查和变异）。

- **S1 不削弱发送令牌、Teams 发送守卫、审批校验。**（不变）`ai-gateway/security/approval.ts`、`security/sendToken.ts`、`src/services/send_guard.py`、`src/teams/send_guard.py` 不改。`approvalStash.ts`、`approvalResume.ts` 不改。审批阶梯只在现有阶梯之上加判定，`guard.register` 在任何判定之前照常执行（`tools/types.ts:548`、`:829`），`guard.verify`、`guard.consume` 在执行时照常执行（`:643-653`、`:870-878`）。
- **S2 规则只决定问不问。**（不变）阶段 4 不改 `isToolClassAllowedInMode`、`applyContextModePolicy`、`wrapCfgForAgentRun` 的腰带、`GATEWAY_TOOL_CLASSES`。工具在某个语境里注册不注册，和阶段 4 无关。
- **S3 硬性清单盖不过。**（不变）第 4.4 节的七条判据由后端在任何放行之前判定；命中任何一条时，规则和授权都不能放行，只记一条「被挡住」的命中记录。
- **S4 外部内容催生的任务，对外动作一律出卡。**（不变）判据见第 2.6 节和第 4.4 节的 F2、F3、F4：不是手动对话、会话不是人开的普通会话、这个会话里出现过外部内容（会话级、粘性，后端自己查一层、Gateway 报当轮一层，判断不了时算有），三者任一成立就不放行。分诊建议首派只提议档、行动项运行没有发送类工具，这两条现状不动。
- **S5 出厂零放行。**（收紧）迁移不播种规则；收紧批里服务层拒收「不问直接做」「通常不问」两档；测试断言新库和升级后的老库里 `standing_rule` 为空。
- **S6 模型和外部内容没有专门的路径建规则。**（收紧）建规则的接口只由界面调用；Gateway 的域客户端、对外 MCP 的技能、飞书指令里没有任何调用它的代码路径。已知边界：人批准过的 `run_command` 是任意执行，电脑操作没有排除本应用的窗口；这两条是现有边界，阶段 4 不扩大也不缩小（第 7.4 节）。
- **S7 先留痕再放行。**（放宽批引入放行，留痕在收紧批就有）要写记录的判定在后端同一个写事务里提交，提交成功才回答；零规则时不开写事务。同一个工具调用重复判定不重复记（5.6）。Gateway 不认没有命中编号的「放行」，放行的发送必须带 `releaseHitId`。
- **S8 撤销立即生效。**（收紧）撤销规则、撤销授权都在同一个事务里取消它们放行过、还在排队的邮件。
- **S9 撤销窗口内撤销后零外发。**（收紧）队列的认领和撤回都是 `WHERE status='pending'` 的条件更新（`src/services/scheduled_send.py:182-210`、`:212-245`），阶段 4 新增的系统撤回走同一种条件更新。
- **S10 被放行的邮件重启不补发。**（收紧）进程启动、应用退出、到点后超过 20 秒没被认领（休眠或发送线程排队），三种情形下被放行的排队行一律撤回，不发。人亲手批准的发送保持现状（第 16 节 Q11）。
- **S11 「本任务内」授权不跨任务、不跨重启。**（放宽）授权键是对话会话编号加 Gateway 启动编号；Gateway 重启换新编号，旧授权全部失效；授权只覆盖批准时那组收件人的子集。
- **S12 无人值守不回复 Teams。**（不变）`teams.send` 不在可放行集合（F1），也不是手动对话的一律不放行（F2）；`teams_prepare_send` 本来就只在手动对话注册（`tools/policy.ts:405`、`:587-588`）。
- **S13 模型写的文字不进规则。**（不变）规则只存结构化字段（动作类别、档位、范围、收件人清单）；规则的说明句由界面按固定文案从字段拼出；命中原因只存代码。收件人来自模型的工具参数，按地址格式严格校验，界面一律以文本节点显示。
- **S14 日志和通知里只有编号、代码和收件人。**（不变）不写主题、正文、会话标题。数据留在本机，新接口都走本机回环，不加依赖。

---

## 2. 现状

本节是写契约时对照代码核实的事实，后面各节的设计都建在它上面。

### 2.1 审批阶梯

**语境模式**有六种（`tools/policy.ts:116-123`）：`manual_chat`、`untrusted_trigger`、`cron_headless`、`im_chat`、`matter_followup`、`contact_governance`。模式由服务端认定，缺省或不认识的值一律归到 `untrusted_trigger`（`:420-424`）。无界面运行的模式从服务端拉到的规格推出：邮件过滤和日历触发是 `untrusted_trigger`，定时是 `cron_headless`，事项跟进和行动项运行都是 `matter_followup`（`agentRun.ts:202-224`）。

**工具类别**由 `GATEWAY_TOOL_CLASSES` 单一来源决定（`tools/policy.ts:134-406`），不在表里的工具按 `exec` 处理。**矩阵**（`isToolClassAllowedInMode`，`:515-589`）：

| 模式 | 注册的类别 |
|---|---|
| `manual_chat` | 全部（`:527`） |
| `matter_followup` | 只读类；`artifact` 类只认点名的三个；网页类按服务端规格（`:541-547`）。另有电脑操作的草稿授权，和主动档行动项运行的 `email_draft_reply`（`tools/policyEval.ts` 的 `evaluateToolAllowedInContext`） |
| `contact_governance` | 只读类；`artifact` 类只认三个提议工具（`:559-564`） |
| `untrusted_trigger`、`cron_headless` | 读、本域写、`artifact`（`:565`）；`exec`、网页、连接器写按每个助手的授权（`:575-586`）；电脑操作按助手授权（`tools/policyEval.ts:260-262`）；`capability_change` 和 `outbound` 永远不给（`:587-588`） |
| `im_chat` | 读、本域写、`artifact`；连接器写；网页按场地开关；其余不给（`:570-574`） |

无界面运行在矩阵之外还有第二道腰带（`agentRun.ts:567-711`），事项跟进和行动项运行的腰带只认只读类和点名的几个输出工具（`:656-684`）。

**审批的免卡阶梯**（`auditedWriteTool` 的 `needsApproval`，`tools/types.ts:541-612`），按顺序：

1. 语境不允许或所有者把工具设成「禁用」：不出卡，执行时直接拒（`:547`、`:619-636`）。
2. 先登记审批记录（`:548`），单次调用的强制升级 `forceApproval`（`:549`）。
3. 只在 `manual_chat`：完全授权模式 `bypass` 免卡（`:561-564`）；所有者显式设置的每工具档位，「自动」免卡、「询问」强制出卡（`:568-574`）。
4. 带 `policyEvaluate` 的工具问后端白名单，命中免卡，出错出卡（`:579-593`）。
5. 「可逆操作免确认」：只限 `manual_chat` 里的本域写、预览档（`:595-602`；`tools/policyEval.ts:205-207`）。
6. 出厂默认档位为「自动」的免卡（`:607-610`）。
7. 其余出卡。

**发送工具的阶梯**（`auditedSendTool`，`tools/types.ts:828-847`）只有三步：登记；只在 `manual_chat` 时，完全授权免卡、收件人全在所有者的发送白名单里免卡；其余一律出卡。Teams 发送不接完全授权和白名单（`tools/teams.ts:10`）。

**审批记录存在哪、多久、怎样校验。** `ApprovalGuard` 是 Gateway 进程内的一个 `Map`（`security/approval.ts:179`），Gateway 重启后记录全部丢失、执行时报 `E_APPROVAL_NOT_FOUND`（`:27-33`）。记录在第一次判定时登记，只登记一次，之后的重新判定不刷新有效期也不改哈希（`:208-237`）。执行时校验记录存在、未过期、未被拒绝、输入哈希一致，界面编辑只能经 `applyEdit` 改可编辑字段（`:303-347`）；阻断档（发送）另有一次性的 `consume`（`:358-380`）。有效期：普通工具 24 小时、`outbound` 类 2 小时（`:148-149`；按工具配置在 `frontend/src/electron/main/ai_gateway_lifecycle.ts:224-240`）。暂停的运行另有暂存 `ApprovalRunStash`，同样只在内存里，重启即失效（`approvalStash.ts:15-18`），有效期和记录一致，最多 200 条（`:37`）。

**审计**：每次执行写一条 `chat_tool_call`，`approval_status` 区分人批准（`approved`、`edited`）和十种免卡来源（`tools/types.ts:93-108`），这一列是自由文本，加值不用迁移。

### 2.2 发送令牌和 Teams 发送守卫

**邮件。** Gateway 侧：`email_prepare_send` 执行时先 `guard.verify`、`guard.consume`（`tools/types.ts:870-878`），再在实际的（可能被编辑过的）内容上算内容哈希、用本地接口令牌做密钥签 HMAC，签名覆盖内容哈希、幂等键、过期时刻三项（`security/sendToken.ts:69-81`；`tools/send.ts:159-166`），然后调 `POST /api/email/send-approved`，恒带 `delaySeconds: 10`（`tools/send.ts:168-183`）。后端：校验签名、过期、按收到的内容重算哈希（`src/services/send_guard.py:117-158`），再在发送账本里原子占用幂等键（`:188-201`），通过后排进延迟队列或立即发送（`src/api/routers/email.py:1640-1760`）。不带附件（`:1686-1693`）。签发者只有 Gateway：密钥是只有主进程持有的本地接口令牌（`src/services/send_guard.py:111-114`）。

**Teams。** `teams_prepare_send` 同样走 `auditedSendTool`，没有完全授权和白名单两条免卡路径（`tools/teams.ts:1-11`、`:868`）。后端 `verify_and_enqueue_teams_send` 在一个写事务里做 HMAC、十道结构性安全地板、配额、账本和入队（`src/teams/send_guard.py:777-860`），助手发送必须带审批语境哈希（`:833-838`）。**第 3 道地板「明确显示发送目标的审批卡」由 Gateway 和 `TeamsSendApprovalCard.tsx` 保证**（`src/teams/send_guard.py:539-541`）——跳过这张卡就是削弱 Teams 发送守卫，所以 Teams 发送在阶段 4 不能被放行（第 4.3 节）。

### 2.3 现有的「不问就做」

阶段 4 不改下表任何一项。规则和它们的关系写在最后一列。

| 免卡来源 | 范围 | 审计值 | 位置 | 和阶段 4 规则的关系 |
|---|---|---|---|---|
| 完全授权模式 | 只限手动对话，全部写工具含发送 | `auto_bypass` | `tools/types.ts:561-564`、`:831-834` | 「不做」规则和放行都在它之上：拿到放行就走放行路径（审计、`releaseHitId`、放行窗口）；「先问我」在它之下，完全授权打开时后端不记「先问我」（第 5.2 节、Q10） |
| 每工具档位（所有者设置或出厂默认「自动」） | 只限手动对话；发送不能设为裸「自动」（`src/agent_config/tool_prefs.py:32-33`）；删除会议可以设「自动」（`:113`） | `auto_tool_pref` | `tools/types.ts:568-574`、`:607-610` | 「先问我」「不做」规则在它之上 |
| 发送收件人白名单 | 只限手动对话的邮件发送 | `auto_tool_pref` | `tools/send.ts:52-89`、`:144-149` | 放行规则排在它之前判定；两者都免卡时按规则走更长的撤销窗口（第 5.2 节） |
| 可逆操作免确认 | 只限手动对话的本域写预览档 | `auto_reversible` | `tools/types.ts:595-602` | 不涉及对外动作，阶段 4 不映射 |
| 执行、文件、网页、本域写、电脑操作的结构化白名单（`policy_rule`，存在 `agent_config.db`） | 手动对话和每个助手的无界面运行（`src/agent_config/policy.py:51-52`） | `auto_whitelist`、`auto_scope_grant` | `tools/types.ts:579-593`；`src/api/routers/agent_policy.py:691-749` | 不重叠：阶段 4 的动作类别不含执行、文件、网页、本域写；电脑操作只映射「在网页上提交」，规则只能收紧 |
| 连接器每工具档位 | 手动和飞书对话 | `auto_tool_mode` | `tools/types.ts:452` | 阶段 4 不映射连接器（第 15 节） |
| 助手的网页授权、连接器授权 | 无界面运行 | `auto_whitelist` | `tools/policyEval.ts:12-23`、`:31-54` | 不映射 |
| 自定义助手的电脑操作授权，含 `allow_submit` | `untrusted_trigger`、`cron_headless` | `auto_scope_grant` | `tools/computer_use.ts:782-803`；`src/agents/trigger.py:170`、`:766-771` | 「在网页上提交」只能被「不做」「先问我」收紧；见第 16 节 Q14 和交回里的安全问题 |
| 行动项运行的电脑操作草稿授权 | `matter_followup`，只能停在提交前 | `auto_scope_grant` | `tools/computer_use.ts:766-780` | 停在提交前不算「提交」，不映射 |
| 主动档（设置 `autonomy`） | 自定义助手的无界面运行，只有 `email_flag`、`email_archive`、`email_pin`、`email_resync`、`email_draft_reply`，且在这个助手的可用工具里；行动项运行只有 `email_draft_reply` | `auto_autonomy` | `src/agent_config/policy.py` 的 `AUTONOMY_UNATTENDED_TOOLS`；`tools/write.ts` | 不涉及对外动作，不映射 |
| 审批卡上「记住」勾选 | 只限手动对话，写每工具档位为「自动」 | — | `assistant/PendingApprovalPanel.tsx:30-34` | 发送不能这样记住；阶段 4 的「以后这类……」是另一个入口，不取代它 |
| 群聊法官和点名调用 | 群工具 | `auto_judge_scope`、`auto_user_requested_verified` | `tools/types.ts:87-92` | 不映射 |

结论：「本任务内」这一类按任务范围的授权现在没有；常设规则只存在于执行、文件、网页、本域写、电脑操作这几类工具的白名单里，没有任何一种能放行邮件或 Teams 发送，除了手动对话里的完全授权和发送白名单。

### 2.4 对外动作的出口和现在的门槛

邮件和日历的后端调用点由快照测试 `tests/contracts/test_outbound_exits.py:56-103` 登记，新增调用点会让它变红。

| 出口 | 入口 | 现在的门槛 | 撤销窗口 |
|---|---|---|---|
| AI 代发邮件 | `email_prepare_send` → `POST /api/email/send-approved` | 手动对话；审批卡（或完全授权、白名单）；双重守卫 | 10 秒后端队列（`tools/send.ts:180`） |
| 撰写窗口发信 | `POST /api/email/send`（`src/api/routers/email.py:1492`） | 人点发送 | 10 秒后端队列；不带秒数的立即分支仍开放（快照登记为待所有者定，`tests/contracts/test_outbound_exits.py:60-61`） |
| AI 发 Teams | `teams_prepare_send` → `POST /api/teams/send-approved`（`src/api/routers/teams.py:4355`） | 手动对话；审批卡；十道地板 | 后端队列 10 秒（`tools/teams.ts:1025`）；聊天卡上没有撤销按钮，只有「N 秒后发出」的提示（`assistant/tools/teams/TeamsSendApprovalCard.tsx:270-285`） |
| 无人值守的 Teams 回复提议 | `teams_reply_propose` 写提议，人在界面上批准（`src/api/routers/teams.py:4236`） | 人批准 | 后端队列 |
| Teams 手动发送 | `POST /api/teams/send`（`src/api/routers/teams.py:3290`） | 人点发送 | 缺省 10 秒（`:3359`） |
| AI 日历回复、改期、删除 | `calendar_event_rsvp` / `reschedule` / `delete`（`tools/calendar.ts:541`、`:610`、`:651`） | 编辑档恒出卡；手动对话里删除可设「自动」（`src/agent_config/tool_prefs.py:111-113`） | 批准后立即执行，没有窗口（`tests/contracts/test_outbound_exits.py:67-78`） |
| AI 交给 Notion 助手 | `notion_agent_chat`（`tools/notion_agent.ts:74`） | 手动对话；出卡（可设「自动」） | 无 |
| 反馈、生成图片 | `submit_feedback`、`generate_image`（`tools/feedback.ts:71`、`tools/image.ts:442`） | 手动对话；按每工具档位 | 无 |
| 电脑操作提交 | `computer_use_run` 且 `stop_before_submit=false` | 手动对话出卡（停在提交前的有限范围可免卡）；自定义助手按授权，`allow_submit` 时免卡 | 无 |
| 连接器写 | `mcp__*` 写工具（`tools/connector.ts:984`） | 按每工具档位或助手授权 | 无 |
| 对外 MCP 发信 | `mailagent_email_send`（`src/skills/builtin/email.py:155-185`） | 密钥 scope 加 `confirm: true` 参数，每小时 10 封 | 无，SMTP 立即发出（`tests/contracts/test_outbound_exits.py:80-81`） |
| 对外 MCP 发 Teams | `teams_send_message`（`src/skills/builtin/teams.py:1157-1267`） | 密钥 scope，十道地板，每小时 10 条 | 后端队列 |
| 对外 MCP 日历写 | `src/skills/builtin/calendar.py` 三个工具 | 密钥 scope | 无（`tests/contracts/test_outbound_exits.py:82-89`） |
| 命令行 | `mailagent email send --yes` 等 | 显式确认 | 无 |

### 2.5 现有的撤销队列

**邮件**（`src/services/scheduled_send.py`，v77 表 `email_scheduled_send`，`src/mail/sync_store_migrations.py:3709-3729`）：

- 状态机 pending → sending → sent | failed，或 pending → cancelled；认领和撤回都是 `WHERE status='pending'` 的条件更新，同一行只有一方成功（`scheduled_send.py:182-210`、`:212-245`）。
- 等待秒数 1 到 30（`:40`；`src/api/routers/email.py:1312-1328`）。
- **进程退出时还没到点的行留在 pending，下次进程启动立刻补发**（`scheduled_send.py:11`）。启动时卡在 sending 的行标成「结果未知」、不重发，并发一条通知（`:262-276`、`:309-320`、`:413-447`）。
- **应用退出时主进程会等排队的信发完**：先查还没有结果的行，一直等到最晚的到点时刻再加 15 秒（`frontend/src/electron/main/quit_drain.ts:13-15`、`:42-60`）。
- 前端：撰写窗口和 AI 代发共用 `components/email/compose/pendingSends.ts`（全局的「N 秒后发出 · 撤销」提示，内容记在本机存储里，`:1-8`、`:346`、`:369`）；AI 代发的聊天卡在排队后显示倒计时和「撤销」，撤销后内容回到撰写窗口（`assistant/tools/mail/SendApprovalCard.tsx:274-420`，可撤销的判定在 `:376`）。
- 窗口长度的单一来源是 `lib/outbound.ts:3-4` 的 `SEND_UNDO_SECONDS = 10`。

**Teams**（`src/teams/outbound.py`）：同样的条件更新（`:798-827`、`:960-1001`），启动时卡在 sending 的行标「结果未知」再做会话尾部核对（`:1132-1154`），排队中的行重启后照常发出（推断：`claim_due` 不区分启动前后入队的行）。

**覆盖面**：邮件的 AI 代发和撰写窗口、Teams 的全部发送有队列；日历、Notion、连接器、电脑操作没有。

### 2.6 「外部内容催生」在现有数据里怎样判定

| 判据 | 在哪里 | 规则判定时怎样拿到 |
|---|---|---|
| 语境模式 | Gateway 从服务端规格推出（`agentRun.ts:202-224`）；手动对话由入口断言 | Gateway 在判定请求里带上；后端只信这一项来自 Gateway |
| 触发来源 | 自定义助手的 `trigger.kind`：`email_filter`、日历触发是外部内容（`agentRun.ts:218-220`） | 已经体现在语境模式里（`untrusted_trigger`） |
| 行动项和建议的 `found_by` | `triage`（来自邮件和 Teams 的分诊）或 `quick_add`（`src/matters/models.py:343-347`） | 行动项运行是 `matter_followup`，没有发送工具，规则判定不会发生在那里；不需要读它 |
| 会话的来源和锚点 | `ai_chat_sessions.origin`（`interactive`、`agent`、`im`、`team`、`group` 等）和 `anchor_type`（`email`、`general`、`matter`，`frontend/src/electron/main/chat_db/connection.ts:1351`） | 后端只读 `ai_chat.db`（先例：`src/chat/db.py:1-3`；读模型 `src/decisions/read_model.py:95-103`） |
| 这个会话里有没有出现过外部内容 | 现有代码没有这个判据 | 阶段 4 新增，会话级、粘性，分两层（第 5.4 节）：后端自己查会话的粘性标记、持久化的工具调用审计和记忆文档；Gateway 报当轮还没落盘的事实 |

判断「外部内容」时要知道的几条现状：

- **提及的邮件和附件不留痕。** 渲染端把提及和附件的内容放在请求体的 `injectedContext` 里，Gateway 只把它拼到当轮发给模型的最后一条用户消息上，`rawMessages` 和持久化保持原样（`chatRun.ts:232-237`、`:732-736`）。下一轮请求里既没有注入内容，历史里也没有工具结果，但模型上一轮写下的文字是照着那封邮件写的。
- **工具调用审计落在聊天库。** `chat_tool_call` 一行一次调用，挂在助手消息上（`message_id REFERENCES ai_chat_messages(id) ON DELETE CASCADE`，`frontend/src/electron/main/chat_db/connection.ts:475-492`），由主进程在一轮结束持久化时写入（`frontend/src/electron/main/ai_gateway/persistenceGlue.ts:187-215`）。**编辑一条用户消息会删掉它之后的全部消息**（`chat_db/messages.ts:287-293`），审计行随之级联删除。所以只查审计会被编辑消息洗掉。
- **历史压缩。** 压缩把边界之前的消息压成一段摘要，作为一条带元数据的消息存进会话（`compact.ts:34-43`）；之后的请求只把最后一个有效摘要之后的消息交给模型，摘要拼进系统提示（`compactSelect.ts:64-91`；`chatRun.ts:695-700`）。摘要本身来自之前读到的内容。
- **记忆文档。** 手动对话的系统提示里恒注入 `memorySummary`（`prompts/stable_prompt.ts:282-301`），它是 mem0 从以前的对话里自动整理出的 MEMORY 文档；后端在 `MAILAGENT_MEM0_RETRIEVAL` 打开且文档非空时给出（`src/api/routers/chat.py:329-360`）。
- **会话没有复制或分叉的函数**（`chat_db/sessions.ts` 的导出函数里没有），会话级标记不会被「复制出一个干净会话」绕过。渲染端是否分页加载历史没有核实；会话级标记不依赖它。

### 2.7 待审批请求的落盘现状（三问之二）

- 被批准的参数只在 Gateway 内存（2.1）。重启后待审批的请求一律失效，是代码里写明的取舍（`approvalStash.ts:15-18`；`security/approval.ts:27-33`）。
- 「曾经在审批处暂停过」的无参数记录**已经落盘**：`ai_chat_sessions.paused_marker_json` 只存工具调用编号、审批编号、工具名、是否破坏性、暂停时刻（`chat_model.ts:104-107`、`:247-254`）；审批面板据此在重启后显示「已失效」的说明而不是可批准的卡（`assistant/PendingApprovalPanel.tsx:11-17`）；读模型把它归到「已失效」（`src/decisions/read_model.py:52`、`:95-103`）。
- 所以三问之二的默认值「可以落盘的只有不含参数的失效记录，用来解释并让人重新发起」现状已经满足前半句；「让人重新发起」现在没有一键入口，只能在对话里再说一遍。阶段 4 不新增，备选做法列进第 16 节 Q2。

### 2.8 「例行任务」「收尾提议」对应什么

- **例行任务**在代码里是两套互不相干的东西：自定义助手的触发器（`src/agents/trigger.py:1-15`：定时、结构化排程、邮件过滤、日历触发），设置里管；事项跟进的触发器（`src/matters/triggers.py:1-15`：排程、事件、条件、手动），事项页里管。方案说的「入口合并」是把这两处的列表和编辑放到一个入口。
- **收尾提议**在代码里没有对应物。主动循环每个 tick 只有规则预筛、分诊、简报、日间查看和每日清理（`src/proactive/worker.py:1-11`）；读模型的决策种类没有「确认关闭」（`src/decisions/read_model.py:38`）；「结果已看过」没有数据（推断：没有找到记录派发结果被查看时刻的列）。

---

## 3. 数据模型

本节冻结 v82 的三张新表、`email_scheduled_send` 的三列、一个设置键、迁移和回退。所有时刻是 epoch 毫秒，`email_scheduled_send` 沿用它自己的 epoch 秒（`src/services/scheduled_send.py:66-67`）。

### 3.1 `standing_rule`（收紧批建）

| 列 | 类型和约束 | 说明 |
|---|---|---|
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | |
| `action_class` | `TEXT NOT NULL CHECK (action_class {sql_check_clause(STANDING_ACTION_CLASSES)})` | 第 4.1 节的八个值 |
| `level` | `TEXT NOT NULL CHECK (level IN ('deny','ask','allow','allow_if'))` | 依次是「不做」「先问我」「不问直接做」「通常不问」。表上四个值都允许，免得放宽批重建表；服务层在收紧批只接受前两个 |
| `scope_kind` | `TEXT NOT NULL CHECK (scope_kind IN ('global','matter','agent'))` | |
| `scope_matter_id` | `INTEGER NULL` | 不挂外键：事项被删后规则留着、不再命中 |
| `scope_agent_id` | `TEXT NULL CHECK (scope_agent_id IS NULL OR length(scope_agent_id) BETWEEN 1 AND 128)` | 自定义助手编号（同 `AgentRunContext.agentId`） |
| `recipients_json` | `TEXT NULL CHECK (recipients_json IS NULL OR json_valid(recipients_json))` | 规范化后的完整地址数组，最多 20 个；为空表示不限收件人（只对邮件类有意义） |
| `digest` | `TEXT NOT NULL CHECK (length(digest) = 64)` | 前五项规范化后的 sha256，去重用 |
| `created_via` | `TEXT NOT NULL CHECK (created_via IN ('settings','approval_card'))` | |
| `created_ref` | `TEXT NULL CHECK (created_ref IS NULL OR length(created_ref) <= 128)` | 从卡建时的工具调用编号，只作审计 |
| `hit_count` | `INTEGER NOT NULL DEFAULT 0 CHECK (hit_count >= 0)` | |
| `last_hit_at` | `INTEGER NULL` | |
| `created_at`、`updated_at` | `INTEGER NOT NULL` | |
| `revoked_at` | `INTEGER NULL` | 撤销是软删 |
| 表级 | `CHECK ((scope_kind='global' AND scope_matter_id IS NULL AND scope_agent_id IS NULL) OR (scope_kind='matter' AND scope_matter_id IS NOT NULL AND scope_agent_id IS NULL) OR (scope_kind='agent' AND scope_agent_id IS NOT NULL AND scope_matter_id IS NULL))` | |
| 表级 | `CHECK (level <> 'allow_if' OR recipients_json IS NOT NULL)` | 「通常不问」必须带收件人清单 |

索引：`CREATE UNIQUE INDEX uq_standing_rule_live ON standing_rule(digest) WHERE revoked_at IS NULL`；`CREATE INDEX idx_standing_rule_class ON standing_rule(action_class) WHERE revoked_at IS NULL`。

不存规则名和说明：界面按 `action_class`、`level`、范围、收件人用固定文案拼句子（S13）。

### 3.2 `standing_rule_hit`（收紧批建）

一行是一次「规则或授权起了作用」：放行、拒绝、强制出卡，或想放行但被硬性清单挡住。没有规则匹配时不写。

| 列 | 类型和约束 | 说明 |
|---|---|---|
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | 对外的命中编号 |
| `basis` | `TEXT NOT NULL CHECK (basis IN ('rule','task_grant'))` | |
| `rule_id` | `INTEGER NULL` | 不挂外键 |
| `grant_id` | `INTEGER NULL` | 不挂外键 |
| `outcome` | `TEXT NOT NULL CHECK (outcome IN ('allowed','denied','asked','floored'))` | |
| `floor_code` | `TEXT NULL CHECK (floor_code IS NULL OR floor_code {sql_check_clause(STANDING_FLOOR_CODES)})` | 只在 `floored` 时有值，第 4.4 节的代码 |
| `action_class` | `TEXT NOT NULL` | 值由服务层校验 |
| `tool_name` | `TEXT NOT NULL CHECK (length(tool_name) BETWEEN 1 AND 128)` | |
| `context_mode` | `TEXT NOT NULL` | |
| `session_id` | `INTEGER NULL` | `ai_chat_sessions.id` |
| `agent_id` | `TEXT NULL` | |
| `job_id` | `INTEGER NULL` | |
| `tool_call_id` | `TEXT NOT NULL CHECK (length(tool_call_id) BETWEEN 1 AND 128)` | |
| `recipients_json` | `TEXT NULL CHECK (recipients_json IS NULL OR json_valid(recipients_json))` | 邮件类才有 |
| `content_hash` | `TEXT NULL CHECK (content_hash IS NULL OR length(content_hash) = 64)` | |
| `idempotency_key` | `TEXT NULL CHECK (idempotency_key IS NULL OR length(idempotency_key) <= 128)` | 审批记录的幂等键 |
| `consumed_at` | `INTEGER NULL` | `send-approved` 用掉它的时刻 |
| `schedule_id` | `TEXT NULL` | 用掉后排进队列的那一行 |
| `created_at` | `INTEGER NOT NULL` | |
| 表级 | `CHECK ((basis='rule' AND rule_id IS NOT NULL AND grant_id IS NULL) OR (basis='task_grant' AND grant_id IS NOT NULL AND rule_id IS NULL))` | |
| 表级 | `CHECK (outcome <> 'allowed' OR (content_hash IS NOT NULL AND idempotency_key IS NOT NULL))` | 放行必须能和实际发出的内容绑定 |

索引：`CREATE UNIQUE INDEX uq_standing_rule_hit_release ON standing_rule_hit(idempotency_key) WHERE outcome = 'allowed'`；`CREATE UNIQUE INDEX uq_standing_rule_hit_once ON standing_rule_hit(tool_call_id, outcome, IFNULL(session_id, -1), IFNULL(job_id, -1)) WHERE outcome IN ('denied','asked','floored')`；`CREATE INDEX idx_standing_rule_hit_rule ON standing_rule_hit(rule_id, created_at DESC) WHERE rule_id IS NOT NULL`；`CREATE INDEX idx_standing_rule_hit_grant ON standing_rule_hit(grant_id) WHERE grant_id IS NOT NULL`；`CREATE INDEX idx_standing_rule_hit_recent ON standing_rule_hit(created_at DESC)`。

两个唯一索引是 5.6「同一次调用重复判定不重复记」的库层保证。工具调用编号由模型服务方生成，不同会话理论上可能撞号，所以去重键带上会话和作业，撞号的两次调用各记各的。服务层先查后插，撞索引时按已有那一行回答，不报错。

不存主题和正文（S14）。放行记录要显示主题时，界面从队列行的 `request_json` 取（第 6.3 节）。

### 3.3 `standing_task_grant`（收紧批建表，放宽批才写入）

| 列 | 类型和约束 | 说明 |
|---|---|---|
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | |
| `session_id` | `INTEGER NOT NULL` | 「任务」就是这个对话会话 |
| `action_class` | `TEXT NOT NULL CHECK (action_class IN ('email.send.internal','email.send.external'))` | 只有可放行的两类 |
| `recipients_json` | `TEXT NOT NULL CHECK (json_valid(recipients_json))` | 批准时实际发出的那组收件人（含界面编辑后的），规范化 |
| `gateway_boot_id` | `TEXT NOT NULL CHECK (length(gateway_boot_id) = 36)` | 授权只对同一次 Gateway 启动有效 |
| `source_tool_call_id` | `TEXT NOT NULL CHECK (length(source_tool_call_id) BETWEEN 1 AND 128)` | 人批准的那一次调用 |
| `created_at`、`expires_at` | `INTEGER NOT NULL` | `expires_at = created_at + 4 小时` |
| `use_count` | `INTEGER NOT NULL DEFAULT 0 CHECK (use_count >= 0)` | |
| `last_used_at` | `INTEGER NULL` | |
| `revoked_at` | `INTEGER NULL` | |

索引：`CREATE INDEX idx_standing_task_grant_session ON standing_task_grant(session_id, action_class) WHERE revoked_at IS NULL`。

### 3.4 `email_scheduled_send` 加三列（收紧批）

| 列 | 定义 | 说明 |
|---|---|---|
| `release_basis` | `TEXT NOT NULL DEFAULT 'human' CHECK (release_basis IN ('human','rule','task_grant'))` | 存量行取缺省值 `human`，语义不变 |
| `release_hit_id` | `INTEGER NULL` | 非 `human` 时必有，由服务层保证（加列时不写跨列 `CHECK`） |
| `cancel_reason` | `TEXT NULL CHECK (cancel_reason IS NULL OR cancel_reason IN ('user','rule_revoked','grant_revoked','restart','app_quit','stale'))` | 系统撤回时写原因；人点撤销写 `user`；存量行为空 |

新索引：`CREATE INDEX idx_email_scheduled_send_release ON email_scheduled_send(release_hit_id) WHERE release_hit_id IS NOT NULL`。

### 3.5 设置键

加在 `assistant.proactive.v1` 里（`src/proactive/settings.py:18-38`），沿用它的读写和 `GET/PUT /api/assistant/settings`：

| 键 | 类型 | 缺省 | 取值 |
|---|---|---|---|
| `rule_send_window_seconds` | `integer` | `60` | 30 到 300，步长 10 |

「全部暂停」（`paused`）不影响规则：规则不是主动调度。

### 3.6 枚举和常量的单一来源

- 新的零依赖叶子模块 `src/standing_rules/models.py`：`STANDING_ACTION_CLASSES`（第 4.1 节八个值）、`RELEASABLE_ACTION_CLASSES = ('email.send.internal','email.send.external')`、`STANDING_RULE_LEVELS`、`STANDING_SCOPE_KINDS`、`STANDING_FLOOR_CODES`（第 4.4 节）、`STANDING_HIT_OUTCOMES`、`STANDING_RULE_TOOLS`（第 4.2 节表：工具名到这个工具可能映射到的动作类别；具体落到哪一类由 `classify.derive_action_class` 按参数算，结果必须在这个元组里）、`EVALUATED_CONTEXT_MODES = ('manual_chat','untrusted_trigger','cron_headless','im_chat')`、常量 `MAX_ACTIVE_RULES = 200`、`MAX_RULE_RECIPIENTS = 20`、`TASK_GRANT_TTL_MS = 4 * 3600 * 1000`、`HIT_MAX_AGE_MS = 5 * 60 * 1000`、`RELEASE_RATE_PER_HOUR = 10`、`STALE_GRACE_SECONDS = 20`、`HIT_RETENTION_DAYS = 90`。另有只给建表语句用的几组取值：`STANDING_RULE_CREATED_VIA`、`STANDING_HIT_BASES`、`SCHEDULED_SEND_RELEASE_BASES`、`SCHEDULED_SEND_CANCEL_REASONS`。`sync_store_schema.py` 从它取值拼 `CHECK`（同阶段 3 的 `src/agents/cost_models.py`），不另抄字面量。
- 公共邮箱域的 Python 镜像 `PERSONAL_EMAIL_DOMAINS`，和 `assistant/tools/security/hashOutboundPayload.ts:76` 的 TS 列表由一条一致性测试锁住。
- 「不算外部内容的工具」白名单 `RULE_CLEAN_TOOLS`（5.4）两边各一份，由 P4-1 放进 `src/standing_rules/models.py` 和 TS 词表叶子：Gateway 判当轮和写标记、后端扫审计都要用，同样由一致性测试锁住。
- TS 侧新叶子 `frontend/src/shared/lib/standingRuleVocab.ts`：动作类别、可放行集合、档位、范围、硬性清单代码、`STANDING_RULE_TOOLS`（只有工具名集合）、`EVALUATED_CONTEXT_MODES`、`RULE_CLEAN_TOOLS`，Gateway 和界面都从它取。一致性测试 `tests/config/test_standing_rule_vocab_parity.py`（照 `tests/api/test_context_mode_consistency.py` 抽字面量的写法）。
- 新错误码登记在 `src/api/app.py:225-245` 那张表：`E_RULE_LEVEL_NOT_ALLOWED` 400、`E_RULE_DUPLICATE` 409、`E_RULE_LIMIT` 409、`E_RULE_HIT_INVALID` 409、`E_RULE_REVOKED` 409。Gateway 工具错误 `E_RULE_DENIED` 只在工具结果里，不是 HTTP 码。
- 新审计值加进 `tools/types.ts:93-108` 的联合类型：`auto_standing_rule`、`auto_task_grant`（放宽批）；拒绝写 `rejected` 加错误码 `E_RULE_DENIED`。

### 3.7 迁移

- `src/mail/sync_store.py:126` 的 `DB_VERSION` 改 82；`frontend/src/electron/main/backend_lifecycle.ts:107` 的 `EXPECTED_DB_VERSION` 改 82，注释写「v82: 规则与缓冲（standing_rule / standing_rule_hit / standing_task_grant；email_scheduled_send 加三列）」。
- `sync_store_schema.py` 新增 `STANDING_RULE_TABLE_DDLS`（顺序：`standing_rule`、`standing_rule_hit`、`standing_task_grant`）、`STANDING_RULE_INDEX_DDLS`、`EMAIL_SCHEDULED_SEND_V82_COLUMNS`。**只从 v82 块执行**。
- `sync_store_migrations.py` 加 `if current_version < 82:` 块（接在 `:3772-3800` 的 v81 块之后）：建三张表和索引；探 `email_scheduled_send` 的列，缺哪列 `ALTER TABLE … ADD COLUMN` 哪列，列定义与 3.4 一字不差；探列为空集时跳过（同 v81 的写法）；整块一个 `try`，`sqlite3.Error` 包成 `SyncStoreMigrationError(f"v82 migration (standing rules): {exc}")`。新库先由 v77 块建 `email_scheduled_send`（`:3709-3729`），再由 v82 块加列。
- 迁移说明（`sync_store_migrations.py:576-625` 那一段，v77 那条在 `:585`）加 v82 一条：三张表和三列的语义、无播种数据、幂等、回退办法。
- 数据：不回填，不播种。测试断言升级后 `standing_rule`、`standing_task_grant` 为空，存量队列行 `release_basis = 'human'`。

### 3.8 回退

- 纯增量。回退到 v81 的代码不读不写三张新表；`ScheduledSendStore.enqueue` 只插点名的列（`scheduled_send.py:124-148`），新列取缺省值；`_from_row` 按列名取（`:84-97`），多出的列不报错。
- **回退前必须先撤回被放行、还在排队的信**，否则 v81 的启动恢复会把它们补发（`scheduled_send.py:11`）：`UPDATE email_scheduled_send SET status='cancelled', updated_at=strftime('%s','now') WHERE status='pending' AND release_basis <> 'human';`。这一句写进迁移说明。
- 要清干净：`DROP TABLE standing_rule; DROP TABLE standing_rule_hit; DROP TABLE standing_task_grant;`；三列留着无害（`DROP COLUMN` 需要 SQLite 3.35 以上，迁移测试里跑一遍，不支持时留着）。设置键不用手删：v81 读设置只取已知键（`src/proactive/settings.py:92-102`）。

### 3.9 谁写、谁读、留多久

| 表 | 写者 | 读者 | 保留 |
|---|---|---|---|
| `standing_rule` | 只有 `src/standing_rules/service.py` | 判定、设置页、放行记录 | 撤销的保留 30 天后删 |
| `standing_rule_hit` | 判定（插入）、`src/standing_rules/release.py`（`consumed_at`、`schedule_id`）、清理 | 放行记录、设置页的计数 | 90 天；清理挂在规则服务自己的写事务里（建、撤、写命中记录），每个库一天最多一次，不另挂启动流程 |
| `standing_task_grant` | `service.py`（建、用、撤） | 判定、设置页 | 过期或撤销 7 天后删 |
| `email_scheduled_send` 新列 | 只有 `src/services/scheduled_send.py` 的函数（撤销规则时由服务层把连接交给它） | 队列、放行记录 | 随队列行（30 天，`scheduled_send.py:46-47`） |
| `ai_chat_sessions.external_content_at`、`memory_context_at`（聊天库） | 只有主进程的 `chat_db/sessions.ts` 两个新函数，由 Gateway 经配置回调调用；只写不清 | 后端判定（只读打开聊天库） | 随会话 |

三张表不以 `matter` 开头，不在事项表写入闸里（`tests/matters/test_matter_table_write_gate.py`）。唯一写者由 `grep` 核对（13.1）。

### 3.10 聊天库：会话的外部内容标记和记忆标记（放宽批，P4-8a）

聊天库归前端主进程（`frontend/src/electron/main/chat_db/connection.ts:260` 的 `CHAT_DB_VERSION = 34`），后端只读。F4 要一个编辑消息、压缩、重新生成都洗不掉的会话级标记，持久化的用户消息里又没有「这一轮带过提及或附件」的痕迹（2.6），所以要动聊天库的版本：

- `CHAT_DB_VERSION` 改 35。`ai_chat_sessions` 加两列，原因分开记，都是写了就不再清空：
  - `external_content_at INTEGER NULL`：第一次出现**读不回来的**外部内容的时刻。来源是注入内容、文件片、不在白名单的工具、压缩。
  - `memory_context_at INTEGER NULL`：第一次有一轮注入了非空记忆文档的时刻。
  - 分两列是为了第 16 节 Q23：所有者以后如果答复「记忆不算外部内容」，只去掉记忆那一支，已有会话的第一列不受影响。记在同一列的话，记忆缺省开着，几乎每个会话第一轮就被永久标记，分不出原因，放不开。
- **回填**：迁移时对已有至少一条消息的会话，两列一律写当前时刻（证明不了它们是干净的）；没有消息的会话留空。
- 写者：新函数 `markSessionExternalContent(sessionId)` 和 `markSessionMemoryContext(sessionId)`（`chat_db/sessions.ts`），各只做 `UPDATE ai_chat_sessions SET <列> = ? WHERE id = ? AND <列> IS NULL`。Gateway 经配置回调调用它们（第 5.4 节的写入时机）。
- 后端读这两列时用只读连接（先例：`src/decisions/read_model.py:146-155` 的 `PRAGMA query_only`）。列不存在（老聊天库）或读失败：按「有外部内容」处理。
- 回退：v34 的代码不读这两列，留着无害。

---

## 4. 动作类别与硬性清单

### 4.1 动作类别

| 值 | 界面叫法 | 可放行 |
|---|---|---|
| `email.send.internal` | 发信给内部收件人 | 是（放宽批） |
| `email.send.external` | 发信给外部收件人 | 是，只接受「通常不问」（放宽批） |
| `teams.send` | 发 Teams 消息 | 否 |
| `calendar.rsvp` | 回复会议邀请 | 否 |
| `calendar.reschedule` | 改会议时间 | 否 |
| `calendar.delete` | 删除会议 | 否 |
| `notion.agent` | 交给 Notion 助手 | 否 |
| `browser.submit` | 在网页上提交 | 否 |

方案 7.6 的 `matter.field_update`、`notion.write` 不在词表（第 17 节）。

### 4.2 由工具和参数映射

映射的权威在后端 `src/standing_rules/classify.py` 的 `derive_action_class(tool_name, payload, self_domains)`。Gateway 只持有工具名集合 `STANDING_RULE_TOOLS`，决定「这次调用要不要去问」，不自己算类别。

| 工具 | 类别 | 判据（只看结构化参数） |
|---|---|---|
| `email_prepare_send` | `email.send.internal` 或 `email.send.external` | 收件人为 `to ∪ cc ∪ bcc` 去空白、按 `<…>` 取裸地址、转小写（同 `tools/send.ts:35-59`）。全部收件人的域都在「内部域」里为 internal，否则 external。内部域 = 本人地址集合（`src/contacts/service.py:65-92` 的 `resolve_self_addresses`）的域，去掉公共邮箱域；集合为空时一律 external |
| `teams_prepare_send` | `teams.send` | 恒定 |
| `calendar_event_rsvp` | `calendar.rsvp` | 恒定 |
| `calendar_event_reschedule` | `calendar.reschedule` | 恒定 |
| `calendar_event_delete` | `calendar.delete` | 恒定 |
| `notion_agent_chat` | `notion.agent` | 恒定 |
| `computer_use_run` | `browser.submit` | 只在 `stop_before_submit === false` 时；否则不映射，判定回答 `none`。这个参数缺省为真（`tools/computer_use.ts:17`；执行时 `input.stop_before_submit !== false` 才算真，`:1989-1994`），所以只有模型显式传 `false` 才会映射。被宿主强制为真、实际不会提交的情形也会映射，多问一次无害 |

不在表里的工具不去问，阶梯和现在一字不差。

### 4.3 为什么只有发信能放行

| 类别 | 不能放行的理由 |
|---|---|
| `teams.send` | Teams 第 3 道地板就是审批卡（2.2）；跳过它等于削弱 Teams 发送守卫 |
| `calendar.*` | 批准后立即执行，没有队列（2.4），做不到「撤销窗口内撤销后零外发」；删除在硬性清单里 |
| `notion.agent` | 数据立即交给外部的 AI，没有队列 |
| `browser.submit` | 付款和签署从参数上分辨不出来，整类挡住；没有队列 |

这四条也是第 4.4 节 F1 的内容。以后某一类有了队列和撤回，要放进可放行集合时按放宽类重新过一遍第 16 节。

### 4.4 硬性清单的判据（放行之前判定）

只在「有放行规则或授权匹配」时判定；命中任何一条，就记一条 `floored` 命中记录，判定回答 `none`（交回现有阶梯，通常是出卡）。

| 代码 | 判据 | 覆盖方案的哪一条 |
|---|---|---|
| `F1 class_not_releasable` | 类别不在 `RELEASABLE_ACTION_CLASSES` | 付款、签署、删除；Teams；所有没有队列的出口 |
| `F2 not_owner_present` | `contextMode ≠ 'manual_chat'` | 无人值守时回复 Teams；任何无人值守的放行；飞书对话 |
| `F3 external_origin` | 没有会话编号；或会话 `origin` 不是空也不是 `interactive`；或 `anchor_type` 是 `email` 或 `matter` | 外部内容催生的会话、助手和群的会话 |
| `F4 external_content` | 这个会话里出现过外部内容：会话级、粘性，后端自己查的一层和 Gateway 报当轮的一层任一为真即为真，判断不了时为真（第 5.4 节）。记忆文档非空也算 | 外部内容催生的动作；提示注入 |
| `F5 first_time_external` | 任一收件人的域不在内部域，并且**本人从没给这个地址发过信**。只收到过对方来信不算：来信对方自己就能制造。`contact_email` 里没有这个地址、或已标为旧地址（`former_at` 非空），也算没发过（`src/mail/sync_store_schema.py:565-586` 的 `contact_email`、`contact_email_link`）。语义定死；用哪几列判「本人发过」在 P4-7 落实，推断可用本人为发件人的邮件在 `contact_email_link` 里的 `to`、`cc` 行，或 `contact.sent_to_count`（`:551`），实现时要先确认这一列只由本人发出的信累加 | 向首次出现的外部收件人自动发送 |
| `F6 risky_content` | Gateway 报告主题或正文命中敏感词（`detectSensitiveTerms`，`assistant/tools/security/hashOutboundPayload.ts:140-165`）；或有密送；或收件人里有解析不出的地址 | 签署、付款类措辞；隐藏收件人 |
| `F7 release_rate` | 过去一小时内 `outcome='allowed'` 的命中记录已有 10 条 | 被注入后的批量外发 |

### 4.5 规则的匹配：收紧类按「任一」，放行按「全部」

- **「不做」「先问我」（收紧类）对邮件按「任一」匹配。** 有任一收件人是内部地址，内部类的规则对上；有任一外部地址、有解析不出的地址、或没有收件人，外部类的规则对上；规则带收件人清单时，任一收件人在清单里就对上，有解析不出的地址或没有收件人也算对上（拿不准时从严）。一封混合收件人的信，两类规则都可能命中，命中记录记命中的那条规则的类别。理由：「不给某人发信」不能因为抄送里多加一个人就失效。
- **放行按「全部」匹配**（下面三条）：全部收件人都是内部地址才算内部类，全部收件人都在清单里才放行。两种语义方向相反，不能合并。


- `allow`（不问直接做）：只接受 `email.send.internal`；收件人清单为空表示不限，否则全部收件人都要在清单里。
- `allow_if`（通常不问）：接受两类邮件；必须带收件人清单，全部收件人都要在清单里；建立和每次判定时清单里每个地址都要过 F5。
- 放行规则只接受全局范围（第 16 节 Q5）：在默认的 F3 下，锚定事项的会话和助手的运行本来就不会放行，开放事项范围和助手范围的放行规则只会是不会生效的配置。

---

## 5. 判定

### 5.1 权威在后端

方案 7.6 的六级判定落在后端 `src/standing_rules/service.py` 的 `evaluate()`，由 `POST /api/standing-rules/evaluate` 暴露，只收本地令牌（`verify_local_token`，先例 `src/api/routers/agent_policy.py:691-700`）。理由：规则、命中记录、收件人的通信历史、会话来源都在后端的库里；放行和留痕要在同一个事务里；`send-approved` 也在后端，绑定要能跨进程核对。

Gateway 一侧只做三件事：决定哪些调用去问（`STANDING_RULE_TOOLS` 且模式在 `EVALUATED_CONTEXT_MODES`）；在审批阶梯的固定位置插入这次判定；按回答走既有的出卡或免卡路径。两边的一致由第 3.6 节的一致性测试和第 13.2 节的接口契约测试保证。

### 5.2 判定顺序

后端 `evaluate()` 的顺序：

1. 模式不在 `EVALUATED_CONTEXT_MODES`，或工具不在 `STANDING_RULE_TOOLS`：回答 `none`，不写记录。
2. 算类别（4.2）。算不出（如 `computer_use_run` 停在提交前）：`none`。
3. **只读**地找匹配的有效规则和授权：全局；会话锚定事项时该事项范围（后端从 `ai_chat.db` 读会话的 `anchor_type`、`anchor_id`）；带助手编号时该助手范围（无界面运行取 `AgentRunContext.agentId`，团队会话取会话的助手编号）；同会话的有效授权（放宽批）。一条都没有：回答 `none`，**不开写事务**（6.2）。
4. 有「不做」：写 `denied` 记录，回答 `deny`。
5. 有「先问我」：请求里 `fullAccess` 为真时不写记录、不计数，跳到第 6 步（完全授权打开时「先问我」不生效，Q10）；否则写 `asked` 记录，回答 `ask`。
6. 有放行规则（放宽批）或有效授权（放宽批）匹配：判第 4.4 节的硬性清单。命中写 `floored` 记录（规则优先于授权，只写一条），回答 `none`；不命中写 `allowed` 记录，回答 `allow`，带命中编号和放行窗口秒数。规则和授权都匹配时记规则。
7. 其余 `none`。

第 4 到 6 步在写事务里重读规则和授权再判（6.2）。请求的 `phase` 是 `resume` 时只做第 1 到 4 步，第 5、6 步一律回答 `none`（5.6）。

「不做」「先问我」排在硬性清单之前：它们不放行任何东西，排在前面只会更严。方案的「硬性禁止 → 不做 → 先问我 → 不问直接做 → 通常不问 → 默认阶梯」在这里等价成：收紧类规则先判，放行之前判硬性清单，最后交回现有阶梯。

Gateway 在审批阶梯里的位置（`auditedWriteTool` 和 `auditedSendTool` 共用，新参数 `standingRuleGate`，不传时字节不变）：

```
register 之前先看审批记录是否已存在（guard.peek）：已存在 = 重新判定（5.6）
register（现有） → forceApproval（现有，只在 auditedWriteTool）
→ 判定（新；重新判定时 phase=resume）
   deny  → 记下这次调用；不出卡；执行时直接拒，错误码 E_RULE_DENIED，审计 rejected
   失败  → 出卡（即使开着完全授权，Q17）
   allow → 免卡，走放行路径：审计 auto_standing_rule 或 auto_task_grant，
           send-approved 带 releaseHitId，用放行窗口（放宽批）
→ 完全授权（现有，只限手动对话）
→ ask   → 出卡
→ none  → 现有阶梯原样往下走（发送白名单、每工具档位、白名单、可逆操作、出厂默认、出卡）
```

「不做」和放行都在完全授权之上。「不做」同每工具「禁用」的先例（`tools/types.ts:547`）。放行在完全授权之上，是为了让记录说真话：后端已经写了 `allowed`，Gateway 就必须走放行路径，不能再落到完全授权、审计成 `auto_bypass`、不带 `releaseHitId`。发送白名单同理排在放行之后。「先问我」在完全授权之下，同所有者显式「询问」档位在完全授权之下的先例（`:557-573`，所有者 08-05 的「完全授权无例外」），后端靠请求里的 `fullAccess` 不记这条记录（第 5 步）。两处都列进第 16 节 Q10。界面上建「先问我」时写明「完全授权打开时不生效」。

`fullAccess` 是 Gateway 服务端解析出的完全授权（`approvalMode === 'bypass'`，只在手动对话可能为真，`tools/types.ts:556-564`），不来自请求体。Teams 发送不接完全授权（`tools/teams.ts:10`），对它恒传 `false`。

### 5.3 判定请求和回答（冻结）

`POST /api/standing-rules/evaluate`，请求体（驼峰，同 `/api/agent/policy/evaluate`）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `toolName` | `string` | |
| `contextMode` | `string` | Gateway 认定的模式；不认识的值按 `untrusted_trigger` |
| `phase` | `'first' \| 'resume'` | 这个工具调用的审批记录在判定前是否已存在（5.6） |
| `toolCallId` | `string` 1 到 128 | |
| `sessionId` | `int \| null` | 手动对话的会话编号；没有保存的会话为空 |
| `agentId` | `string \| null` | |
| `jobId` | `int \| null` | |
| `gatewayBootId` | `string` 36 | Gateway 每次启动生成一次（`crypto.randomUUID()`） |
| `fullAccess` | `boolean` | 见 5.2 |
| `facts` | `{ turnExternalContent: boolean, memoryPresent: boolean, compacted: boolean, riskyContent: boolean }` | 第 5.4 节；收紧批可以恒为 `false`，后端在收紧批不读 |
| `payload` | 见下 | 只带收件人和开关，不带主题和正文 |
| `contentHash` | `string \| null` | 邮件发送必带（Gateway 用 `hashOutbound` 在原始输入上算，`security/sendToken.ts:41-43`） |
| `idempotencyKey` | `string \| null` | 邮件和 Teams 发送必带（审批记录的 `idempotencyKey`，`security/approval.ts:231`） |

`payload`：邮件 `{ to: string[], cc: string[], bcc: string[], internalId: number \| null }`；电脑操作 `{ stopBeforeSubmit: boolean }`；其余 `null`。

回答 `data`：

| 字段 | 类型 | 说明 |
|---|---|---|
| `decision` | `'deny' \| 'ask' \| 'allow' \| 'none'` | |
| `basis` | `'rule' \| 'task_grant' \| null` | |
| `ruleId`、`grantId`、`hitId` | `int \| null` | `allow` 时 `hitId` 必有 |
| `floor` | `string \| null` | 被硬性清单挡住时的代码 |
| `windowSeconds` | `int \| null` | `allow` 时的放行窗口 |

Gateway 的处理：回答里除 `decision` 外的字段缺省时当空，出现了但类型不对算形状不合法；请求里的 `fullAccess` 是「语境里服务端解析的完全授权」和「这个包装函数这一次真的会走完全授权」两者取与（所以 Teams 发送、非手动对话恒为假）；超时 2500 毫秒；非 2xx、超时、不合法的形状、`allow` 不带 `hitId`、收紧批收到 `allow`、`phase=resume` 时收到 `allow` 或 `ask`，一律当「失败」出卡。

### 5.4 「这个会话里出现过外部内容」怎样算（放宽批）

F4 是**会话级、粘性**的：这个会话里任何一轮出现过外部内容，此后一直为真；压缩、编辑消息、重新生成、分页加载都不能把它洗掉；判断不了时为真。2.6 列了只看「这一次请求能看到的东西」会被绕过的三条路（提及不留痕、编辑消息删掉审计、压缩），所以判据分两层，任一为真即为真，两层互不依赖。

**白名单 `RULE_CLEAN_TOOLS`** = `{plan_update, suggest_followups, email_prepare_send}`：只有这三个工具的结果不算外部内容，各自的理由：

| 工具 | 为什么结果里没有外部内容 |
|---|---|
| `plan_update` | 结果是模型自己写的计划规整后的样子（`tools/plan.ts:28-37`，`run` 只调 `normalizePlan(input)`），不读任何数据 |
| `suggest_followups` | 不读任何数据，只返回模型自己给的追问建议清洗后的文字和条数（`tools/followups.ts:40-67`） |
| `email_prepare_send` | 结果回显这次发出的收件人、主题、正文（模型写的或人在卡上改的）和后端的排队状态（`tools/send.ts:184-206`），不含收到的邮件 |

核实后从白名单里拿掉了两个：`tool_search` 的结果带每个工具描述的摘要（`tools/tool_search.ts:245-262`、`:350-362`），连接器工具的描述是外部 MCP 服务的作者写的；`discover_skills` 的结果带每个技能的描述（`tools/self_mount.ts:191-214`），装进来的技能可能是第三方写的。

新工具默认算外部内容，执行类工具（`run_command`、`file_read`、`file_write`、`computer_use_run`）也算。认不出名字的工具结果（没有工具名、形状不对）算外部内容。两边各一份，一致性测试锁住（3.6）。

**后端自己查的一层**（不依赖 Gateway 报的值）：下面任一成立即为真。

1. 会话的 `external_content_at` 非空（3.10）。
2. 这个会话的 `chat_tool_call` 里有任何一行工具名不在白名单（按 `ai_chat_messages.session_id` 关联）。
3. 「记忆算外部内容」（Q23 的默认值）时，下面任一成立：会话的 `memory_context_at` 非空；记忆文档当前非空（和 `/chat/config` 给 `memorySummary` 的条件相同：`MAILAGENT_MEM0_RETRIEVAL` 打开且 MEMORY 文档非空，`src/api/routers/chat.py:345-360`，抽成一个共用函数）。Q23 放宽时整条第 3 项去掉，前两项不动。
4. 没有会话编号、读聊天库失败、聊天库里没有这两列：为真。

**Gateway 报当轮的一层**（`facts`，随判定请求带上）。当轮已经发生的工具结果以 SDK 传给 `needsApproval` 的 `messages` 为准，按工具名判；审计收集器和 `rawMessages` 作补充，三者任一为真即为真：

- `turnExternalContent`，下面任一成立即为真：
  1. **`needsApproval` 收到的消息里**有任何一条工具结果不在白名单、或认不出工具名。核实结果：AI SDK 7.0.113 调 `needsApproval` 时第二个参数是 `{ toolCallId, messages, context }`（`frontend/node_modules/ai/dist/index.js:4922-4930`，`messages` 在 `:4924-4927`）；`streamText` 里这份 `messages` 就是这一步交给模型的消息（`:11248-11252` 把 `stepMessages` 交给工具执行，`:8980-8987` 再交给判定），由「起始消息加前面各步的回复」组成（`:10969-10972`、`:11019-11022`）。所以当轮前面各步已经返回的工具结果、拼进最后一条用户消息的注入内容，都在这份消息里。这是主判据。
  2. 本轮审计收集器里已有不在白名单的工具（读工具执行时写入，`tools/types.ts:322-345`），作补充。
  3. 本轮请求带了 `injectedContext`，或用户消息里有文件片。
  3a. 本轮请求带的语境快照 `contextSnapshot`（渲染端把当前打开的邮件、事项、选中的文字、引用、附件放在里面，进系统提示；`shared/assistant/context/contextSnapshot.ts:28-40`）里 `activeEmail`、`activeMatter`、`selection` 任一不为空，或 `references`、`attachments` 任一非空。这种情形同样写会话的 `external_content_at`。初稿漏了这个来源，P4-8a 做的时候发现，由 P4-8b 补上。
  3b. 这个会话在本次 Gateway 启动里有过一次标记没写成（回调抛错）：此后恒为真。写标记失败不打断对话，但也不能当成没发生过。
  4. `rawMessages`（压缩边界之后会被截掉的那部分也在里面）里有不在白名单的工具结果。

  同一步里并行发出的读取和发送：发送的判定可能早于读取的结果，消息和收集器里都还没有它。这种情形不算漏：发送的参数是模型在看到读取结果之前写出来的，结果影响不了它；下一步起结果就在消息里了。
- `memoryPresent`：本轮系统提示注入了非空的 `memorySummary`。和后端第 3 项一样，只在「记忆算外部内容」时让 F4 为真。
- `compacted`：本轮的上下文选择用到了压缩摘要（`chatRun.ts:695-700` 的 `selectedContext.summary` 非空）。
- `riskyContent`：给 F6 用，Gateway 对实际输入跑 `detectSensitiveTerms`，并检查密送非空、收件人能否解析。

**粘性标记什么时候写**（P4-8a，Gateway 经配置回调写聊天库）：

- `prepareChatRun` 时：请求带 `injectedContext`、用户消息里有文件片、上下文用到了压缩摘要，任一成立就写 `external_content_at`；本轮注入了非空的记忆，写 `memory_context_at`（不写第一列）。
- 工具执行时：组装好工具集之后，给每个不在白名单的工具的 `execute` 包一层，**开始执行之前**同步写 `external_content_at`。这样即使这一轮在持久化之前中断，标记也已经在。
- 压缩完成、写入压缩消息时（`ai_gateway_lifecycle.ts:398` 的 `appendCompactMessage`），写 `external_content_at`。

没有会话编号的请求（没保存的会话）不写，F3 本来就挡住它。

**按默认值的实际效果**：能放行的只有「从头到尾没读过任何东西、没开记忆的对话里，直接说发给谁、说什么」。开着记忆（缺省开）的用户几乎触发不了放行。是否放宽列在第 16 节 Q7、Q23。

### 5.5 Gateway 要传的语境

**会话编号的来路。** 渲染端的聊天运行时在请求体里带 `sessionId`（`shared/assistant/runtime/useMailAgentAiSdkRuntime.ts:129`、`:200-203`，新对话先建会话再带上）；Gateway 在 `prepareChatRun` 里只接受整数，否则为空（`chatRun.ts:354-355`）；再交给 `buildGatewayTools`（`:592-605`），进 `standingRuleCtx`，最后原样放进判定请求。服务端恢复用的是暂停时存下的原请求体，会话编号不变（`approvalResume.ts:172-176`）。模型和工具参数影响不了它：它不在任何工具的入参里，也不在模型能写的消息里。

后端拿到会话编号后用只读连接读聊天库（沿用 `src/decisions/read_model.py:95-103`、`:146-155` 的写法，`PRAGMA query_only`）：会话在聊天库里查不到、读库失败、来源或锚点读不出，一律按 F3 挡住，不重试。

`buildGatewayTools` 已经拿到会话编号（`chatRun.ts:592-605`）。新增一个 `standingRuleCtx` 参数对象：`sessionId`、`agentId`（无界面运行从 `AgentRunContext`，团队会话从会话助手编号）、`jobId`、`gatewayBootId`、`fullAccess`、`getFacts()`（放宽批）。`wrapCfgForAgentRun` 的三参包装只转发 `agentRunContext`（`agentRun.ts:567-593`），无界面运行的 `standingRuleCtx` 由包装器从 `agentRunContext` 组出，不从请求体取。审批恢复（`approvalResume.ts:191`）重建的工具同样带它。

### 5.6 同一次调用会被判定两次

**核实结果**：会。AI SDK 7.0.113 的 `streamText` 在恢复那一轮，对每个已批准的工具调用跑 `validateApprovedToolApprovals`（`frontend/node_modules/ai/dist/index.js:10747-10763`），里面调 `resolveToolApproval`（`:5988`），后者再调一次工具的 `needsApproval`（`:4919-4931`）。返回值只在用户自定义的 `toolApproval` 回答 `denied` 时才改变结局；`needsApproval` 返回布尔值，不会把已批准的调用改回待审批。渲染端第二次请求和服务端恢复（`approvalResume.ts`）走的是同一个 `streamText`。`security/approval.ts:201-207` 的注释也写明会重新判定。

只会在恢复的那一轮判定第二次，以后的轮次不会对历史上的调用再判定：`collectToolApprovals` 只处理最后一条消息里的审批回答——最后一条不是 `tool` 消息就直接返回空，工具结果也只从最后一条消息里取（`frontend/node_modules/ai/dist/index.js:3077-3086`、`:3117-3119`）。所以不会出现「几轮之后给老调用补记一条命中」。

规定：

- Gateway 在登记审批记录之前用 `guard.peek(toolCallId)` 看记录是否已存在，已存在就以 `phase: 'resume'` 判定。
- `phase=resume` 时后端只认「不做」：有就回答 `deny`（这次调用会在执行时被拒，规则在暂停期间新建也立即生效）；其余一律 `none`，不写 `asked`、`floored`、`allowed`。人已经看过卡、批准了，不会因为新建的放行规则改成放行路径。
- 同一个调用（`toolCallId` 加会话和作业）的 `denied`、`asked`、`floored` 各只记一条、只计一次数（3.2 的 `uq_standing_rule_hit_once`）；重复判定按当前规则重新算回答，但不新写。
- 同一个幂等键已有仍然有效（未用、未过 5 分钟、规则或授权仍有效）的 `allowed` 记录时，返回同一个 `hitId`，不新插（3.2 的 `uq_standing_rule_hit_release`）。

---

## 6. 留痕与活动记录

### 6.1 存什么

每次判定的 `deny`、`ask`、`allow`、`floored` 各写一条 `standing_rule_hit`（3.2），同一次调用不重复（5.6）。`allow` 必带内容哈希和幂等键。规则的 `hit_count`、`last_hit_at` 在同一个事务里更新；授权的 `use_count`、`last_used_at` 同理。

### 6.2 先留痕再放行，零规则不开写事务

`sync_store.db` 上同步进程一直在写，等写锁可能超过 Gateway 的 2.5 秒；超时的后果是映射的工具在完全授权、每工具「自动」、白名单下也出卡，无界面运行里是暂停等审批。出厂所有人都是零规则，这条路不能因为锁竞争改变现有行为。所以：

1. 先用只读连接找匹配的规则和授权（5.2 第 3 步）。一条都没有：直接回答 `none`，不开写事务。
2. 确实要写记录时才 `BEGIN IMMEDIATE`，在事务里**重读**规则和授权再判（只读阶段之后规则可能被撤销），插入记录、更新计数，`COMMIT` 成功才返回。
3. 提交失败或超时，HTTP 层回 500，Gateway 出卡。

顺序保证：没有记录就没有免卡；`send-approved` 只认请求里 `releaseHitId` 指向的已提交 `allowed` 记录（10.6），没有记录也发不出被放行的信。

Gateway 超时之后后端才提交的 `allowed` 记录不会被用到：Gateway 已经出卡，人批准后的 `send-approved` 不带 `releaseHitId`，完全按人批准的发送走，不查命中记录。这条记录在放行记录里显示为「没有用到」（`consumed_at` 为空且超过 5 分钟），不关联任何发送。

### 6.3 活动记录在哪里看

方案说的「活动记录」在现有代码里没有对应物。阶段 4 把它定义成三处，验收门「可查」以第一处为准：

1. **设置 → AI →「规则与放行」→「放行记录」**：`GET /api/standing-rules/hits` 的列表，按时间倒序，每条显示：时刻、结果（放行、拒绝、出卡、被挡住及原因）、依据（哪条规则或「本任务内」）、动作类别、收件人、发送状态（从 `schedule_id` 关联队列行：排队中、已撤回及原因、已发出、没发出；没有关联的放行显示「没有用到」）、主题（从队列行的 `request_json` 取，只在界面显示）。排队中的有「撤回」按钮。
2. **聊天里的工具卡**：被放行的发送，工具输出多带 `released_by`（`standing_rule` 或 `task_grant`）和 `release_hit_id`；卡片显示「按规则放行」和倒计时、撤销（第 12.6 节）。
3. **通知中心**：每次放行一条通知（第 10.5 节）。

审计表 `chat_tool_call` 的 `approval_status` 记 `auto_standing_rule` 或 `auto_task_grant`，不加列；命中记录里有工具调用编号和会话编号，两边能互相找到。

---

## 7. 规则怎样建

### 7.1 只从界面

两个入口，都调同一个 `POST /api/standing-rules`（`verify_cf_access`）：

- 设置页「规则与放行」里的「新建」。
- 聊天审批卡（邮件发送卡、Teams 发送卡、通用的待审批面板）上的「以后这类……」，批准或拒绝之后才出现。

### 7.2 从一张卡生成规则

1. 卡片把工具名和参数里的收件人交给 `POST /api/standing-rules/preview`（只读，不写库）。
2. 后端算出动作类别、这一类允许的档位（收紧批只有「不做」「先问我」；放宽批在可放行类别上多出「不问直接做」「通常不问」）、允许的范围（放行档只有全局）、建议的收件人清单（去掉过不了 F5 的地址）、这一类会被硬性清单挡住的情形。
3. 卡片弹出的面板用固定文案把这些拼成一句话，写明「以后会放行什么、不会放行什么」，例如「以后在手动对话里发信给这 2 个内部地址，不再询问；发出前等 60 秒，可撤回；这个对话里读过邮件、Teams、网页或资料、提及过邮件、开着记忆时仍会询问」。没有模型写的文字。
4. 人选档位和范围、点「建立」，调 `POST /api/standing-rules`，`created_via='approval_card'`，`created_ref` 是工具调用编号。
5. 建立成功后，这张卡本身不受影响（它已经被批准或拒绝）；下一次同类调用才按规则走。

### 7.3 建立时的校验

- 档位不在本批允许的集合：`E_RULE_LEVEL_NOT_ALLOWED`（400）。
- 放行档用了非全局范围、外部类用了「不问直接做」、「通常不问」没带收件人、清单里有过不了 F5 的地址、地址格式不对：`E_INVALID_ARG`（400），说明写哪一项。
- 和一条有效规则的 `digest` 相同：`E_RULE_DUPLICATE`（409）。
- 有效规则已有 200 条：`E_RULE_LIMIT`（409）。
- 范围引用的事项不存在或已删除、助手编号不存在：`E_INVALID_ARG`。

### 7.4 模型和外部内容没有专门的路径，以及已知边界

没有专门的路径：

- 模型没有工具能建规则：`GATEWAY_TOOL_CLASSES` 里没有、`tools/` 下没有工厂、Gateway 的 Python 域客户端（`ai-gateway/python/`）没有调用 `/standing-rules` 写接口的方法。闸测试用 `grep` 断言：`ai-gateway/` 源码里 `/standing-rules` 只出现在 `evaluate` 和 `task-grants` 两个本地令牌接口。
- 界面用的鉴权 `verify_cf_access` 本身带一条本地令牌腿（本机设置页就走它），所以持有本地令牌的 Gateway 在鉴权层面调得到建规则的接口；挡住它的是上一条的闸测试，不是鉴权。
- 对外 MCP 的技能（`src/skills/`）、飞书对话（`src/im/`）、命令行不新增任何规则命令。闸测试断言 `src/skills/`、`src/im/`、`src/mcp/` 里没有 `standing_rules` 的写函数引用。外部 API 密钥调不到建规则的接口：REST 的第四条鉴权腿（带 scope 的 Bearer 密钥，`authenticate_principal`）只挂在技能路由上，文件头写明其余路由对这种密钥一律 401（`src/api/agent_auth.py:1-21`）；用它的只有 `src/api/routers/skills.py:31` 和 `src/api/routers/mcp_service.py:25`。规则路由只用 `verify_cf_access` 和 `verify_local_token`（`src/api/auth.py:214-248`、`:270`）。
- 邮件和 Teams 的内容到不了建规则的参数：面板里的选项来自后端的预览（结构化字段），收件人地址经严格格式校验，不认识的地址被拒；放行档只有全局范围、收件人必须过 F5，被注入的模型提议的陌生外部地址建不出放行规则。
- 网页工具到不了本机接口：后端出网前校验解析出的地址，回环和内网地址一律拒（`src/api/ssrf.py:37-72`，网页路由在 `src/api/routers/web.py:51-55` 引用它）；而且 serve-api 的接口都要本地令牌或 CF 身份。
- 文件工具到不了库：`file_read`、`file_write` 对 `sync_store.db`、`ai_chat.db`、`agent_config.db` 及其 wal、shm、journal 硬拒，按 inode 复核（`src/api/exec_floor.py:1-15`）。三张新表都在 `sync_store.db` 里，聊天库的新列在 `ai_chat.db` 里，都在地板内。

已知边界（现有的，阶段 4 不扩大也不缩小）：

- **`run_command` 批准后是任意执行。** 地板对它只做静态标红，挡不住子进程（`src/api/exec_floor.py:17-21` 的「诚实边界」）：它可以用 `sqlite3` 改库，也可以跑 `mailagent email send --yes`。子进程的环境变量是固定基底，拿不到本地接口令牌（`src/api/routers/exec.py:9-11`），所以调不到 serve-api 的接口。它在手动对话里要出卡（编辑档恒问，白名单命中除外），`sqlite3` 在危险命令名单里，给它建的宽白名单会被标红（`src/agent_config/policy.py:56-74`）；`mailagent` 命令不在名单里。F4 把执行类工具的结果算作外部内容。
- **电脑操作可以操作本应用的窗口。** `computer_use_run` 的应用范围守卫按允许的应用和域名列表比对，没有找到排除 MailAgent 本身的判据（`tools/computer_use.ts:609-643` 的应用匹配、`:951-995` 的范围判定；在这个文件里搜不到对本应用的排除，别的文件没有逐个查，推断）。手动对话里它要出卡，或者命中所有者事先建的有限范围白名单（只限停在提交前，`:654-675`）；自定义助手只能在所有者授权的应用和域名内操作（`:782-803`）。理论上一次被批准的电脑操作可以去点设置页里的「建立」。这是已知边界，写进第 16 节 Q14 的说明。

---

## 8. 撤销规则

- `POST /api/standing-rules/{id}/revoke`（`verify_cf_access`）。一个 `BEGIN IMMEDIATE` 事务里：写 `revoked_at`；把这条规则的 `allowed` 命中记录关联的、还在 `pending` 的队列行改成 `cancelled`，`cancel_reason='rule_revoked'`（调 `scheduled_send.py` 的新函数 `cancel_pending_releases(conn, hit_ids, reason, now)`，同一个连接）。返回被撤回的排队编号。
- 已经被认领（`sending`）的行撤不回：认领只发生在到点时（`scheduled_send.py:212-245`），到点意味着窗口已过。
- Gateway 那边已经拿到「放行」、还没调 `send-approved` 的调用：`send-approved` 在同一个事务里先查规则有没有被撤销，撤销了回 `E_RULE_REVOKED`，不发（10.6）。
- 撤销「本任务内」授权同理（`POST /api/standing-rules/task-grants/{id}/revoke`，原因 `grant_revoked`）。
- 「不做」「先问我」的撤销只是不再起作用，没有排队的东西要处理。
- 撤销后发 `standing_rule.changed` 事件；被撤回的每一行发 `email.send.cancelled`（第 12.4 节）。

---

## 9. 「本任务内」授权（放宽批）

### 9.1 是什么

人在一张邮件发送卡上批准时勾选「这个对话里发给同样的人，4 小时内不再询问」。之后同一个会话里、4 小时内、收件人是这次批准时那组收件人子集的发信，过了硬性清单就免卡，走放行窗口。

### 9.2 范围

| 维度 | 定法 | 理由 |
|---|---|---|
| 运行 | 只在手动对话 | 发送类工具只在手动对话注册（2.1）；F2 也挡住其余模式 |
| 任务 | 对话会话编号 | 手动对话没有比会话更小的「任务」单位；没保存的会话不给 |
| 动作 | 只有两类邮件 | 只有它们能放行（4.3） |
| 收件人 | 批准时实际发出的那组收件人（含界面编辑后的）的子集 | 换收件人就是另一件事 |
| 时限 | 4 小时 | 方案的建议值；第 16 节 Q9 |
| 行动项运行、自定义助手 | 不适用 | 行动项运行没有发送工具（阶段 3 契约 S2）；自定义助手的运行里发送工具不注册，它们的本域写已有每个助手的结构化白名单（2.3） |

### 9.3 存在哪，为什么不违反「被批准的参数不落盘」

- 授权记录落盘在 `standing_task_grant`（3.3），只有会话、类别、收件人、Gateway 启动编号、来源调用编号、时刻。
- 被批准的参数（审批记录、输入哈希、幂等键、令牌）仍然只在 Gateway 内存，阶段 4 不改。授权行本身不能让任何东西执行：每一次后续发送都是新的工具调用，要重新登记审批记录、重新判定、重新签令牌，后端再按命中记录绑定内容哈希。授权行只是「这一类调用可以不出卡」的范围，相当于一条只活在一个会话里的规则。
- **重启即失效**：判定只匹配 `gateway_boot_id` 等于请求里的启动编号的授权。Gateway 随 Electron 主进程启动（第 16 节 Q1 的默认值），应用重启后启动编号换掉，旧授权全部不再匹配。serve-api 单独重启（如自愈）时 Gateway 没重启，授权仍有效，这一点写进设置页的说明。

### 9.4 怎样建

0. 卡片要不要显示「本任务内」勾选：聊天里的发送卡拿不到 Gateway 额外给的展示数据（卡片只有流里的审批请求部件），所以 Gateway 在判定时按调用编号在内存里记下「能不能设为本任务内」（会话非空、手动对话、邮件发送、当轮事实里外部内容、记忆、压缩三项全假才为真；F3 和类别由后端建授权时把关），卡片渲染时问只读接口 `GET /api/ai/approval/grant-intent`（回 `{ grantable }`，没有副作用），为真才显示勾选。已经出现过外部内容的会话（F4 为真）、锚定或来源不对的会话（F3）、不可放行的类别，一律不显示勾选：F4 是粘性的，这种会话里建的授权永远用不上。
1. 发送卡在批准之前，如果勾了「本任务内」，先调 Gateway 新路由 `POST /api/ai/approval/grant-intent { toolCallId }`（和 `/api/ai/approval/resolve` 同样只在回环上，`routes/approvalRoutes.ts:22-37`）。Gateway 再查一遍这次调用的范围（会话、模式、类别能不能放行、F3、F4），不满足回 409，卡片显示「这次不能设为本任务内」并取消勾选；满足就在内存里记一个「待生效的授权意图」。
   - 这条路由和现有的审批路由一样没有令牌校验，只有回环加 CORS（`server.ts:371` 只监听 `127.0.0.1`；`httpUtil.ts:35-43` 只对回环来源回 CORS 头）。CORS 只挡跨源读响应，不挡发请求；它靠的是工具调用编号猜不到（编号只出现在本机渲染端拿到的流里），加上网页工具到不了本机地址（7.4）。即使被同机进程调用，它也只能登记意图：授权只在人真的批准、发送真的执行成功后才落地（第 2 步）。
2. 人批准，执行成功（`guard.consume` 之后、`send-approved` 返回成功）后，Gateway 调后端 `POST /api/standing-rules/task-grants`（本地令牌），带会话、实际发出的收件人、来源调用编号、启动编号；后端过 F1、F2、F3、F4、F6（F4 用后端自己查的一层加 Gateway 报的当轮事实；敏感词用 Gateway 报的值）建行，任一不过就不建，Gateway 在卡片上提示「没有设为本任务内」。拒绝、执行失败、意图过期（和审批记录同寿命）都不建。
3. 卡片上之后显示「本任务内已授权 · 撤销」。

### 9.5 撤销

设置页「本任务内授权」列表（只列有效的）和发送卡上的「撤销」，都调 `POST /api/standing-rules/task-grants/{id}/revoke`。

---

## 10. 发送撤销窗口

### 10.1 覆盖哪些出口

只覆盖被规则或授权放行的邮件发送。人亲手批准的发送（审批卡、撰写窗口）保持现有的 10 秒队列和现有的重启语义（第 16 节 Q11）。完全授权和发送白名单免卡的发送也保持现状（Q12）。Teams 和其余出口不能被放行，没有这一层。

### 10.2 窗口多长

`rule_send_window_seconds`，默认 60 秒，可设 30 到 300 秒（3.5）。由后端在 `send-approved` 时强制，不看请求里的 `delaySeconds`：Gateway 照旧传 10（`tools/send.ts:180`），后端发现是放行就改用设置值。

### 10.3 两种语义并存在同一张表

| 情形 | `release_basis = 'human'`（现状） | `release_basis` 是 `rule` 或 `task_grant`（新） |
|---|---|---|
| 到点 | 发出 | 发出 |
| 人点撤销 | 撤回，`cancel_reason='user'` | 同左 |
| 进程启动时还在 pending | 立即补发（`scheduled_send.py:11`） | **撤回**，`cancel_reason='restart'`，发通知 |
| 启动时卡在 sending | 标「结果未知」，不重发 | 同左 |
| 应用退出 | 主进程等它发完（`quit_drain.ts:42-60`） | **主进程先撤回**还在排队的，`cancel_reason='app_quit'`；已经被认领、正在发的撤不回，和 `human` 的行一样等它发完（不等的话后台停在发到一半，下次启动变成「结果未知」） |
| 到点后迟迟没被认领（休眠、发送线程排队） | 立即发出 | 到点超过 20 秒还没被认领：**撤回**，`cancel_reason='stale'`，原因文案「到点后没能及时发出」 |
| 规则或授权被撤销 | 不涉及 | 撤回，`rule_revoked` 或 `grant_revoked` |

过点撤回会误伤：发送线程是串行的，`run_due_once` 一封接一封发（`scheduled_send.py:322-332`）。前一封发得慢（SMTP 慢、连接超时）时，后面被放行的行可能到点超过 20 秒还没被认领，按 `stale` 撤回。方向是安全的（少发不多发），代价是偶尔有被放行的信因为排队太久没发出。通知的原因文案用「到点后没能及时发出」，不写「休眠」；放行记录里同样显示这个原因。

合并而不是另建一张表：两种语义只差在「什么时候不发」，发送路径、认领、撤回、事件、前端的待发提示都可以复用；分两张表要复制一份发送线程，快照测试（`tests/contracts/test_outbound_exits.py:99-100`）还会多一个调用点。

### 10.4 实现（收紧批 P4-4）

`src/services/scheduled_send.py`：

- `enqueue(..., release_basis='human', release_hit_id=None, conn=None)`：带 `conn` 时用调用方的事务（10.6 要在一个事务里插队列行和标记命中记录）。放行窗口作为 `delay_seconds` 由服务端从设置读出、直接交给 `enqueue`，**不经过** `MAX_DELAY_SECONDS = 30`（`scheduled_send.py:40`）和 `_require_delay_seconds`（`src/api/routers/email.py:1312-1328`）：这两处只约束请求里传来的秒数，不放宽。`MailWriteService.schedule_send` 加同名的两个参数，透传（`src/services/mail_write.py:2955-2971`），调用点数量不变。
- `recover()`：在现有的「标结果未知」之后，把 `pending` 且 `release_basis <> 'human'` 的行改成 `cancelled`、原因 `restart`，逐行发通知和 `email.send.cancelled`。
- `claim_due()`：先用一条条件更新把 `pending`、非 `human`、`send_at + 20 < now` 的行改成 `cancelled`、原因 `stale`，再按原逻辑认领。
- `cancel_pending_releases(conn, hit_ids, reason, now)`：撤销规则和授权用。用调用方的连接和事务，按每批 500 个编号分批；**不发事件也不发通知**，只返回撤回的行，调用方在提交之后调 `report_cancelled_releases(db_path, rows)`（事务里发不了：通知要另开连接写同一个库；调用方回滚时也不该已经发出）。
- `cancel_all_pending_releases(reason, now)`：应用退出用。
- 人点撤销（`cancel`）写 `cancel_reason='user'`。
- `list_unfinished()` 的每一项多带 `release_basis`。

`src/api/routers/email.py`：新增 `POST /api/email/send/cancel-releases`（`verify_cf_access`，主进程用本地令牌调，`frontend/src/electron/main/daemon_api.ts:59`），请求 `{ reason: 'app_quit' }`，返回 `{ cancelled: number }`；`GET /api/email/send` 每项多带 `release_basis`（`:1590-1611`）。

`frontend/src/electron/main/quit_drain.ts`：在查还没有结果的信之前，先调撤回接口；失败时重试一次（同样的 3 秒超时），再失败就放弃并且**不进入等待循环**（直接往下停后台，被放行的行由下次启动的 `recover()` 撤回，人批准的行照现状下次启动补发）。这和现状「查不到就当没有」一致（`quit_drain.ts:29-40`）。成功时等 `release_basis === 'human'` 的行，加上任何已经在 `sending` 的行（不论来源）；还在 `pending` 的被放行行不等。

### 10.5 撤销的入口和通知

- **聊天工具卡**：现有的倒计时和「撤销」（`SendApprovalCard.tsx:274-420`），放行时多一个「按规则放行」或「本任务内」的标记，倒计时按实际的 `send_at`。
- **全局待发提示**：现有的 `trackScheduledSend`（`pendingSends.ts:346`），聊天卡在排队后调用（`SendApprovalCard.tsx:291-333`），不用改。
- **设置页放行记录**：排队中的那一条有「撤回」。
- **通知**（`NotifyCenter.publish`，先例 `scheduled_send.py:431-447`）：每次放行一条，类别 `system`，来源 `standing_rule`，严重度 `info`，标题「按规则排队发信」，正文只有收件人和窗口秒数，链接类型 `route` 指向设置的放行记录（`src/notify/center_models.py:50-59`）；系统撤回一条，严重度 `warn`，标题「按规则排队的信没有发出」，正文只有收件人和原因。去重键 `standing_release:{hit_id}`、`standing_release_cancelled:{schedule_id}`。不写主题和正文（S14）。

### 10.6 放行路径：`send-approved` 的绑定（放宽批 P4-7）

**`releaseHitId` 是放行路径的唯一标识。** `src/api/routers/email.py` 的 `send_approved`（`:1640-1763`）加一个可选字段 `releaseHitId`：

- **请求没带**：完全照现状走，不查命中记录，行为和 v81 逐字节一致（带 `delaySeconds` 排队，不带就立即发，`:1749` 起）。
- **请求带了**：在现有的签名、过期、哈希校验和账本占用之后，调新模块 `src/standing_rules/release.py` 的 `bind_release(release_hit_id, idempotency_key, content_hash)`：
  1. 在一个 `BEGIN IMMEDIATE` 事务里按编号取记录，核对：`outcome='allowed'`；幂等键相等；内容哈希相等；`consumed_at` 为空；`created_at` 在 5 分钟内；对应的规则没被撤销，或授权没被撤销、没过期、启动编号未变。
  2. 任何一项不对：回 `E_RULE_HIT_INVALID` 或 `E_RULE_REVOKED`（409），不发。幂等键已在账本里占用，重试要重新审批（同现状的失败方向，`src/services/send_guard.py:171-201` 的说明）。
  3. 都对：同一个事务里插队列行（`release_basis`、`release_hit_id`、窗口用设置值）、写 `consumed_at` 和 `schedule_id`；提交后发放行通知。任何一步抛错整个回滚：没有队列行，命中记录也没被标记用掉。为此 `MailWriteService.schedule_send` 多接一个 `conn` 参数透传给入队；`send_approved` 里人批准和放行共用同一处排队调用。授权的「启动编号变了」由后端内存里记的最近一次启动编号来判（serve-api 自己重启后授权放行的记录一律绑不上，方向安全）。
  4. **带 `releaseHitId` 的请求不论有没有 `delaySeconds` 都排队**，立即发送分支对它不可达；请求里的 `delaySeconds` 被忽略。

人在卡上改过内容、或超过 5 分钟才批准的发送，不会因为曾经有过一条放行记录而被拒：出了卡就不带 `releaseHitId`，走人批准的路径。

签名格式、`send_guard.py`、Gateway 的 `sendToken.ts` 都不改。命中记录的幂等键和内容哈希是 Gateway 在判定时交上来的，它们又被 HMAC 签名覆盖，所以「放行凭据」和「实际发出的内容」由同一组签过名的值绑在一起。

Gateway 那边（放宽批 P4-8b）：凡是因 `allow` 免卡的调用，`send.ts` 的 `run` 在 `sendApproved` 请求里**必须**带 `releaseHitId`（这是必测项和变异项：去掉这个字段，测试要红）；出卡后人批准的调用一律不带。工具输出的 `undo_window_seconds` 改为按回包的 `send_at` 算（现在恒写 10，`tools/send.ts:191`），多带 `released_by`、`release_hit_id`。

### 10.7 验收门怎样用自动化测试证明

见第 13.3 节门 B。

---

## 11. 收尾提议、例行任务入口合并

**结论：都不在阶段 4 做，列进第 15 节。**

- **收尾提议**（方案 2.4、6.6、7.7：傍晚的查看里提议批量关闭「结果已看过、之后没动静」的任务）：要新增一种主动作业（主动循环里没有，`src/proactive/worker.py:1-11`）、一个「结果已看过」的数据（没有）、读模型的一种新卡「确认关闭」（`src/decisions/read_model.py:38` 没有）、牌堆上的一种牌面。这是阶段 2 那种「主动节律」的工作量，和规则、撤销窗口都无关，也和两条验收门无关。建议另起一个小阶段，排在阶段 5 之前或之中。
- **例行任务入口合并**（方案 6.2、9.1）：两套触发器的数据模型不同（2.8），合并入口是一次独立的界面改造，涉及设置和事项页两处既有界面。阶段 4 的规则范围直接用「自定义助手」编号和「事项」编号，不依赖合并。

---

## 12. 接口、事件与前端

### 12.1 REST（serve-api）

新路由文件 `src/api/routers/standing_rules.py`，登记在 `src/api/app.py:585-602` 的路由表。

| 方法和路径 | 鉴权 | 批 | 说明 |
|---|---|---|---|
| `GET /api/standing-rules` | `verify_cf_access` | 收紧 | `{ items: Rule[], revoked: Rule[] }`，撤销的只列 30 天内 |
| `POST /api/standing-rules/preview` | `verify_cf_access` | 收紧 | 请求 `{ tool_name?, action_class?, recipients?, session_id?, agent_id? }`；回答 `{ action_class, levels, scopes, suggested_recipients, floors }`；只读 |
| `POST /api/standing-rules` | `verify_cf_access` | 收紧（放宽批扩档位） | 请求 `{ action_class, level, scope_kind, scope_matter_id?, scope_agent_id?, recipients?, created_via, created_ref? }`；回答 `Rule` |
| `POST /api/standing-rules/{id}/revoke` | `verify_cf_access` | 收紧 | 回答 `{ rule, cancelled_schedule_ids }` |
| `GET /api/standing-rules/hits` | `verify_cf_access` | 收紧 | 查询参数 `rule_id?`、`grant_id?`、`outcome?`、`before?`、`limit`（缺省 50，最大 200）；每项带关联队列行的 `send_status`、`cancel_reason`、`send_at`、`subject` |
| `POST /api/standing-rules/evaluate` | `verify_local_token` | 收紧 | 第 5.3 节 |
| `POST /api/standing-rules/task-grants` | `verify_local_token` | 放宽 | Gateway 建授权 |
| `GET /api/standing-rules/task-grants` | `verify_cf_access` | 放宽 | 有效授权 |
| `POST /api/standing-rules/task-grants/{id}/revoke` | `verify_cf_access` | 放宽 | |
| `POST /api/email/send/cancel-releases` | `verify_cf_access` | 收紧 | 第 10.4 节 |

`Rule`：`{ id, action_class, level, scope_kind, scope_matter_id, scope_matter_public_id, scope_agent_id, recipients, created_via, hit_count, last_hit_at, created_at, revoked_at }`。字段一律蛇形（同事项和延迟发送的接口）；`evaluate` 和 `task-grants` 两个给 Gateway 的用驼峰（同 `/api/agent/policy/evaluate`）。接口形状变了要重新生成类型（`pnpm --dir frontend gen:openapi`）。

### 12.2 Gateway 路由

- `POST /api/ai/approval/grant-intent`（放宽批）：请求 `{ toolCallId }` 或 `{ approvalId }`（解析方式同 `/resolve`，`routes/approvalRoutes.ts:31-37`）；200 `{ ok: true }`；409 `{ error: 'E_GRANT_NOT_ALLOWED', reason }`；404 找不到。只在 `server.ts` 加一条分派。

### 12.3 Gateway 文件

- 新 `ai-gateway/standingRules.ts`：`STANDING_RULE_TOOLS` 的判断、`buildEvaluateRequest`、回答的校验（5.3）、放宽批的 `computeExternalContent` 和授权意图表。
- `tools/types.ts`：`auditedWriteTool`、`auditedSendTool` 加可选参数 `standingRuleGate`，按 5.2 的位置插入；`deny` 的执行时拒绝同 `prefDenied` 的写法（`:619-636`）。
- `tools/send.ts`、`tools/teams.ts`、`tools/calendar.ts`、`tools/notion_agent.ts`、`tools/computer_use.ts`：工厂把 `standingRuleGate` 交给包装函数（只在模式属于 `EVALUATED_CONTEXT_MODES` 时）。
- `tools/index.ts`（`buildGatewayTools`）、`chatRun.ts`、`agentRun.ts`、`config.ts`：传 `standingRuleCtx`。
- `python/clientOps.ts`、`python/domainTypes.ts`：`evaluateStandingRule`、`createTaskGrant`（放宽批）。
- `frontend/src/electron/main/ai_gateway_lifecycle.ts`：生成启动编号；接上写粘性标记的回调（放宽批）。
- `frontend/src/electron/main/ai_gateway/toolsGlue.ts`：`cfg.buildTools` 的生产实现在这里，多接一个参数把 `standingRuleCtx` 原样转给 `buildGatewayTools`。总装 `tools/index.ts` 再转给映射的七个工具的工厂。这两层漏传时生产路径会悄悄不去问规则，各有一条用真实装配的测试守着。
- `frontend/src/electron/main/chat_db/`：聊天库 v35 和 `markSessionExternalContent`（放宽批，3.10）。

### 12.4 SSE

| 事件 | 载荷 | 谁发 |
|---|---|---|
| `standing_rule.changed` | `{ rule_id, change: 'created' \| 'revoked' }` | 规则服务 |
| `standing_rule.hit` | `{ hit_id, rule_id, grant_id, outcome }` | 判定 |
| `email.send.cancelled` | `{ schedule_id, internal_id, cancel_reason }` | 延迟发送的系统撤回（人点撤销不发，界面自己知道） |

登记在 `frontend/src/shared/api/types/events.ts:19-20` 一带和 `frontend/tests/shared/api/sseEventTypes.contract.test.ts`。`pendingSends.ts` 的 `handleScheduledSendEvent`（`:441`）收到 `email.send.cancelled` 时收掉待发提示，显示一行「按规则排队的信没有发出：原因」。

### 12.5 设置页（P4-5）

- 新目录 `components/settings/rules/`，组件 `StandingRulesSection.tsx`，在 `components/settings/tabs/AiTab.tsx` 里加一行挂载。
- 三块：「规则」（有效规则逐条：拼出的句子、档位、范围、命中次数、最近一次；「撤销」要二次确认；「新建」表单）；「放行记录」（6.3 第 1 处）；「本任务内授权」（放宽批）。放行窗口秒数的设置放在这一节。
- 撤销过的规则折叠在「已撤销」里，只读。

### 12.6 聊天卡片（P4-6、P4-9）

- P4-6：新组件 `assistant/rules/RuleFromCardSheet.tsx`，挂在 `SendApprovalCard.tsx`、`TeamsSendApprovalCard.tsx`、`PendingApprovalPanel.tsx` 的批准或拒绝之后，入口文案「以后这类……」。收紧批只有「不做」「先问我」。
- P4-9：面板多出放行档；`SendApprovalCard.tsx` 加「本任务内」勾选（9.4）；排队状态显示放行标记、按 `send_at` 的倒计时、系统撤回的原因（现在 `cancelled` 一律显示「已撤销」，`:363`）。

### 12.7 文案

中英文都走 `i18n/locales/*/settings.json`、`*/chat.json`（按现有分文件；新增键放在新的 `standingRules` 对象下）。档位的四个叫法用方案原词「不做」「先问我」「不问直接做」「通常不问」。不用第二人称。

### 12.8 对外 MCP 和 Gateway 工具

不新增、不改任何 MCP 工具和 Gateway 工具。对外 MCP 的发信不受规则管（2.4；第 16 节 Q15）。

---

## 13. 安全审查清单与测试要求

### 13.1 安全审查清单

每一行写出验收时做的检查和至少一个变异。变异指把被测的那行逻辑故意改错，看对应测试会不会变红。

| 风险 | 防线 | 检查 | 变异 |
|---|---|---|---|
| 规则绕过令牌和守卫 | S1；10.6 | `git diff --stat` 确认 `security/`、`send_guard.py`（两个）、`approvalStash.ts`、`approvalResume.ts` 没改；测试：放行的发送照样调 `guard.verify`、`guard.consume`，签名和后端校验和人批准时相同 | 在 `auditedSendTool` 的放行分支里跳过 `guard.consume`：重放测试要红 |
| 规则让工具在本不该出现的模式里出现 | S2 | 测试：无界面和飞书模式下，开着放行规则，`email_prepare_send`、`teams_prepare_send` 仍不在工具集里 | 把 `isToolClassAllowedInMode` 的 `outbound` 改成 `true`：现有矩阵测试要红（阶段 4 不改它，只确认没人动） |
| 硬性清单被规则盖过 | S3；4.4 | 测试：F1 到 F7 各一条，都有匹配的放行规则，判定回答 `none`、写 `floored` 记录、代码对 | 逐条删掉每个判据：对应测试要红 |
| 外部内容催生的任务放行 | S4；F2、F3、F4 | 测试：`untrusted_trigger`、`cron_headless`、`im_chat` 各一；会话锚定邮件、锚定事项、来源 `agent`、没有会话编号；历史里有 `email_body` 结果；本轮审计里有 `teams_thread_read`；带注入上下文——都不放行 | 把 `RULE_CLEAN_TOOLS` 换成「全部只读工具」：「读过邮件」那条要红 |
| F4 被洗掉 | 5.4；3.10 | 测试：上一轮提及过邮件、本轮请求什么都不带，仍不放行；上一轮读过邮件、然后编辑消息把那一轮删掉，仍不放行；会话压缩过，不放行；记忆非空，不放行；会话注入过记忆、记忆文档现在已清空，仍不放行（`memory_context_at`）；只注入过记忆的会话 `external_content_at` 仍为空；Gateway 报 `turnExternalContent=false`、但会话标记非空或审计里有读邮件，后端仍挡住；聊天库没有这一列或读失败，不放行；不在白名单的工具开始执行前标记已写（工具抛错的情形也写） | 后端只信 Gateway 报的值、不查会话标记：「Gateway 报假」那条要红；标记写在执行之后：「执行中断」那条要红；回填漏掉已有会话：迁移测试要红；把记忆写进 `external_content_at`：「只注入过记忆」那条要红 |
| 模型或外部内容建规则 | S6；7.4 | 闸测试：`grep` 断言 Gateway 源码里 `/standing-rules` 只出现在两个本地令牌接口；`src/skills/`、`src/im/`、`src/mcp/` 里没有规则写函数；`GATEWAY_TOOL_CLASSES` 里没有规则工具；`src/api/routers/standing_rules.py` 不引用 `agent_auth`、`authenticate_principal` | 在 Gateway 域客户端里加一个调 `POST /api/standing-rules` 的方法：闸测试要红；把建规则的接口换成 `Depends(authenticate_principal)`：闸要红 |
| 出厂有放行 | S5 | 测试：新库和从 v81 升上来的库 `standing_rule` 为空；收紧批建「不问直接做」回 400 | 迁移里插一条规则：测试要红 |
| 放行不留痕 | S7；6.2 | 测试：判定回答 `allow` 时库里已有 `allowed` 记录；提交失败时回 500、Gateway 出卡；Gateway 收到不带 `hitId` 的 `allow` 出卡 | 把插入记录挪到返回之后（或吞掉提交异常）：「提交失败不放行」要红；Gateway 接受无 `hitId` 的 `allow`：要红 |
| 放行凭据被冒用或降级 | 10.6 | 测试：带 `releaseHitId` 时编号不存在、结果不是 `allowed`、幂等键不同、内容哈希不同、已用过、超过 5 分钟、规则已撤销，各回 409 且零外发；带 `releaseHitId`、不带 `delaySeconds` 仍排队；不带 `releaseHitId` 的请求不查命中记录（库里有同幂等键的 `allowed` 记录也照人批准走）；Gateway 因 `allow` 免卡的调用一定带 `releaseHitId`，出卡后批准的一定不带 | Gateway 去掉 `releaseHitId`：要红；`bind_release` 不比幂等键：要红；带 `releaseHitId` 时仍走立即分支：要红 |
| 记录和实际走的路不一致 | 5.2 | 测试：完全授权下拿到 `allow`，审计是 `auto_standing_rule`、带 `releaseHitId`、用放行窗口；完全授权下有「先问我」规则时 `fullAccess=true`，后端不写 `asked`、不计数；Teams 发送恒传 `fullAccess=false` | 把 `allow` 挪到完全授权之后：第一条要红；后端忽略 `fullAccess`：第二条要红 |
| 重复判定重复记 | 5.6 | 测试：同一个 `toolCallId` 判定两次，`denied`、`asked`、`floored` 各一条、计数一次；同一个幂等键有有效 `allowed` 时返回同一个 `hitId`；`phase=resume` 只回 `deny` 或 `none`，不写 `asked`、`allowed`；恢复那一轮新建的「不做」规则让执行被拒 | 去掉服务层的先查后插：「判定两次」要红；`phase=resume` 也走放行：要红 |
| 锁竞争改变零规则时的行为 | 6.2 | 测试：另一个连接持有 `sync_store.db` 的写锁时，零规则的判定在 2.5 秒内回 `none`；有规则时在事务里重读（只读阶段之后撤销的规则不再命中） | 零规则时也开写事务：「持有写锁」那条要红 |
| 撤销规则不立即生效 | S8；第 8 节 | 测试：放行后排队，撤销规则，队列行 `cancelled`、原因对，到点后零外发；撤销之后、`send-approved` 之前的放行被拒 | 撤销里不调 `cancel_pending_releases`：门 B 的撤销变体要红；`bind_release` 不查撤销：要红 |
| 窗口内撤销后仍外发 | S9 | 第 13.3 节门 B 全部变体 | 认领不带 `WHERE status='pending'`：要红 |
| 被放行的邮件重启后补发 | S10 | 测试：`recover()` 撤回非 `human` 的 pending 行、`human` 的照现状；休眠过点撤回；退出撤回；退出接口失败时不进入等待 | `recover()` 不分来源：要红；`quit_drain` 在撤回失败时仍等待：要红 |
| 授权跨任务或跨重启 | S11 | 测试：另一个会话、另一个启动编号、过期、收件人超出、被撤销，都不放行；授权只能在执行成功后建；拒绝后不建 | 判定不比启动编号：「重启后」那条要红；不比会话：要红 |
| 无人值守回复 Teams | S12 | 测试：`teams.send` 的放行规则建不出来（400）；手动和无界面模式下判定都回 `none` 或 `ask` | 把 `teams.send` 加进可放行集合：F1 测试和一致性测试要红 |
| 模型文字进规则 | S13 | `grep`：规则表、记录表没有自由文本列；组件测试：收件人里带 `<a>`、`**` 时按原文字显示 | 给规则加一个说明列并在界面渲染：闸要红（表结构快照测试） |
| 日志、通知写正文 | S14 | `grep` 新模块的 `logger.`、`console.`：只有编号和代码；测试：放行和撤回通知的正文只含收件人和秒数或原因 | 通知正文里加主题：测试要红 |
| 判定失败放行 | 5.3 | 测试：后端 500、超时、坏形状、收紧批返回 `allow`、`phase=resume` 收到 `allow` 或 `ask`，Gateway 都出卡，完全授权下也出卡 | 失败时回 `none`：要红 |
| 「不做」被完全授权盖过 | 5.2 | 测试：完全授权下「不做」仍拒；「先问我」在完全授权下不生效（Q10 默认） | 把判定挪到完全授权之后：「不做」那条要红 |
| 本任务内授权建在已有外部内容的会话里 | 9.4 | 测试：F4 为真的会话 `grantable=false`、`grant-intent` 回 409、后端建授权被拒 | 后端建授权不过 F4：要红 |

另外两条：

- **快照**：`tests/contracts/test_outbound_exits.py` 不改白名单就通过（放行路径复用 `send_approved::svc.schedule_send`，调用点数量不变）。
- **数据不出本机**：新增的网络调用只有 Gateway 到 serve-api 的回环两条（判定、建授权）和主进程到 serve-api 的退出撤回。

### 13.2 各包必须有的测试

| 包 | 测试 |
|---|---|
| P4-1 | 迁移：v81 库升级、空库新建、重跑幂等、三列缺省值、`CHECK` 拒非法值；表里为空；一致性：枚举 Python 与 TS、公共邮箱域；回退语句在迁移测试里跑一遍 |
| P4-2 | 规则：建（四类校验失败各一）、去重、上限、撤销（含排队撤回）；判定：`deny`、`ask`、`none`、作用范围三种、无关模式和工具回 `none`；`fullAccess` 时「先问我」不记；`phase=resume` 只认「不做」；同一调用重复判定不重复记；零规则不开写事务（持有写锁时仍按时回答）、有规则时事务里重读；记录先于回答；列表和放行记录的分页；建规则的预览只读（库行数不变） |
| P4-3 | Gateway：映射的工具才去问；下一轮请求里带着上一轮已经执行过的调用时，判定接口不被调用；五种回答在两个包装函数里各一条；失败出卡；完全授权下「不做」拒、`fullAccess` 按服务端解析的值传、Teams 恒传 `false`；审批记录已存在时以 `phase=resume` 判定，恢复那一轮新建的「不做」让执行被拒；不映射的工具字节不变（现有的 `send_approval.test.ts`、`approval_mode.test.ts`、`calendar.test.ts`、`computer_use.test.ts` 不改且通过） |
| P4-4 | 队列：两种来源的启动恢复、过点撤回、退出撤回、规则撤回、人撤回的原因；事件和通知；`quit_drain` 的三种路径（成功、接口失败、没有放行的行）；现有 `tests/services/test_scheduled_send.py`、`tests/api/test_email_scheduled_send.py` 不改且通过 |
| P4-5 | 设置节：列表、撤销确认、新建表单只出本批允许的档位、放行记录的状态显示和撤回 |
| P4-6 | 卡片面板：只在批准或拒绝之后出现；选项来自预览；建立后不改变当前卡 |
| P4-7 | 放行：F1 到 F7（F4 的后端一层四种来源各一条，F5 只收过来信的地址算没发过；F3 的三种读不到：会话在聊天库里查不到、读库失败、来源或锚点读不出，都挡住）；两种放行档的收件人匹配；授权的建立（含 F4）和匹配；`send-approved` 的绑定七种失败和成功、带 `releaseHitId` 无 `delaySeconds` 仍排队、不带 `releaseHitId` 不查记录；强制窗口不经 `MAX_DELAY_SECONDS`；放行通知；门 A、门 B |
| P4-8a | 聊天库 v35 迁移、两列回填（已有消息的会话两列都写、空会话不写）、两个写函数只写不清；三个写入时机（准备时：注入内容、文件片、压缩摘要写第一列，非空记忆只写第二列；不在白名单的工具开始执行前写第一列；写压缩消息时写第一列），工具抛错时标记仍在；**枚举测试**：`buildGatewayTools` 在手动对话里注册的每一个工具（用测试桩替掉域客户端，逐个执行一次），要么在 `RULE_CLEAN_TOOLS` 里，要么执行前已写会话标记；认不出名字的工具一律算外部内容；新增工具既不在白名单、又没被包上写标记的一层时测试要红；白名单三个工具的理由和 5.4 的表格一致 |
| P4-8b | Gateway：放行分支在完全授权之前、审计值、输出字段、必带 `releaseHitId`；当轮外部内容以 `needsApproval` 收到的 `messages` 为主判据（前一步的工具结果要能单独让它为真），收集器和 `rawMessages` 各自也能单独让它为真；`memoryPresent` 只在「记忆算外部内容」时起作用；`grantable` 和授权意图的四种结局（批准成功、拒绝、执行失败、过期）及 F4 为真时 409；不带 `hitId` 的放行出卡 |
| P4-9 | 前端：放行档的面板、本任务内勾选的成功和 409、排队卡的标记和撤回原因 |

### 13.3 两条验收门的自动化测试

**门 A：每次规则放行在活动记录可查**（`tests/standing_rules/test_gate_release_recorded.py`，P4-7）

1. 用界面接口建一条 `email.send.internal` 的「不问直接做」。
2. 调 `evaluate`（手动对话、普通会话、无外部内容、两个内部收件人，收件人在通信历史里）。断言回答 `allow`，回答返回之前库里已有 `allowed` 记录（在提交钩子里断言，或把提交打桩成失败，断言回答不是 `allow`）。
3. 调 `send-approved`，带 `releaseHitId`、同一个幂等键和内容哈希，不带 `delaySeconds`。断言排了队（没走立即发送），记录的 `consumed_at`、`schedule_id` 有值，队列行 `release_basis='rule'`。
4. `GET /api/standing-rules/hits` 能查到这一条，规则的 `hit_count` 为 1。
5. 变体：同一条规则连续放行三次（三个不同的工具调用），记录三条，计数 3；同一个调用判定两次，记录一条；授权放行一次，记录 `basis='task_grant'`；Gateway 超时后没用到的放行，列表里显示「没有用到」。
6. Gateway 侧（`frontend/tests/ai-gateway/tools/standing_rules.test.ts`，P4-8b）：桩后端回答 `allow` 加 `hitId`，`auditedSendTool` 不出卡，审计 `auto_standing_rule`，`sendApproved` 请求带 `releaseHitId`；桩回答 `allow` 不带 `hitId`，出卡。

**门 B：撤销窗口内撤销后没有任何外发**（`tests/standing_rules/test_gate_undo_no_send.py`，机制部分在 P4-4，端到端在 P4-7）

公共夹具：可注入时钟的 `ScheduledSendWorker`（`scheduled_send.py:290-305`），邮件后端换成记录 `send_email` 调用的桩，断言调用次数。

1. 放行排队后，人在窗口内调 `POST /api/email/send/{id}/cancel`；时钟拨到窗口之后，跑 `run_due_once()`。断言发送次数 0，行 `cancelled`、原因 `user`。
2. 同上，改成撤销规则。断言 0，原因 `rule_revoked`。
3. 同上，改成撤销授权。断言 0，原因 `grant_revoked`。
4. 窗口内新建一个 `ScheduledSendWorker` 并 `recover()`（模拟进程被杀后重启），再拨过窗口跑一遍。断言 0，原因 `restart`。
5. 窗口内调 `POST /api/email/send/cancel-releases`。断言 0，原因 `app_quit`。
6. 时钟直接跳到 `send_at + 21` 秒（模拟休眠，或前一封发得慢）。断言 0，原因 `stale`。
7. 对照：不撤销，拨过窗口，断言恰好 1 次；`human` 行重启后照现状补发 1 次（不回退现有行为）。
8. 撤销规则发生在 `evaluate` 之后、`send-approved` 之前：`send-approved` 回 409，断言 0、队列里没有行。
9. Teams：建 `teams.send` 的放行规则回 400；手动对话里判定 `teams_prepare_send` 回 `none` 或 `ask`。

### 13.4 变异检查（验收时编排者至少做这些）

- 去掉 F1、F3、F4、F5 中任意一条；F4 只留 Gateway 那一层；粘性标记改成执行之后再写。
- `evaluate()` 先返回后写记录。
- Gateway 认不带 `hitId` 的 `allow`。
- 判定失败回 `none`。
- `recover()` 不分来源；`claim_due()` 不做过点撤回。
- 撤销规则时不撤回排队。
- `bind_release` 不比内容哈希或幂等键；带 `releaseHitId` 时走立即分支；Gateway 不带 `releaseHitId`。
- `allow` 排到完全授权之后；后端忽略 `fullAccess`；`phase=resume` 也写 `asked`。
- 零规则时开写事务。
- 授权不比启动编号。

每个变异前后都要删掉相关模块的 `__pycache__`（共用说明里的旧字节码坑）。

### 13.5 只能真机验证的

- 应用退出时的撤回和等待时长；休眠后醒来的过点撤回（系统时钟和进程挂起的实际表现）。
- 通知中心的两种通知、点通知跳到放行记录。
- 聊天卡在放行时的样子、倒计时、撤回原因；全局待发提示。
- 设置页的三块；深色、浅色、减少动效。
- 真实的模型会不会在「读过邮件」的会话里尝试发信（预期出卡）。

### 13.6 对现有行为的影响（回归重点）

| 现有行为 | 阶段 4 之后 | 包 |
|---|---|---|
| 映射的七个工具每次调用 | 多一次回环请求（2.5 秒上限）；后端不可达时一律出卡，完全授权下也出卡 | P4-3 |
| 零规则时的判定（出厂状态） | 只读查询，不开写事务；同步进程持有写锁时照样在时限内回答 `none`，现有阶梯不变 | P4-2 |
| 完全授权下的发送 | 有「不做」规则时被拒 | P4-3 |
| 每工具「自动」、白名单、电脑操作授权（含 `allow_submit`） | 有「先问我」规则时改为出卡；无界面运行里就是暂停等审批 | P4-3 |
| 撰写窗口和人批准的 AI 代发 | 不变 | — |
| 应用退出 | 多一次撤回请求；撤回失败时不再等排队的信，人批准的那些下次启动补发 | P4-4 |
| 聊天卡「已撤销」 | 系统撤回时显示原因 | P4-9 |

---

## 14. 工作包

复杂档用于迁移、规则判定、令牌和发送链路、并发与恢复；常规档用于范围明确的界面。

### 14.1 包

**收紧类（不放宽任何门槛）**

| 包 | 内容 | 只许改 | 档 | 依赖 |
|---|---|---|---|---|
| **P4-1 库、枚举、设置键** | 第 3 节的 3.1 到 3.9（3.10 聊天库归 P4-8a）；3.6 的枚举、常量（含 `RULE_CLEAN_TOOLS`）、错误码登记、公共邮箱域镜像、TS 词表叶子；一致性测试 | `src/mail/sync_store.py`、`sync_store_schema.py`、`sync_store_migrations.py`；新文件 `src/standing_rules/__init__.py`、`models.py`；`src/proactive/settings.py`（只加一个键）；`src/api/schemas/assistant.py`（只加这个键）；生成的类型；`src/api/app.py`（只改错误码表）；`frontend/src/electron/main/backend_lifecycle.ts`（只改版本号）；新文件 `frontend/src/shared/lib/standingRuleVocab.ts`；新测试 `tests/standing_rules/`、`tests/config/test_standing_rule_vocab_parity.py` | 复杂 | 无 |
| **P4-2 规则服务与接口（不做、先问我）** | 第 5.1 到 5.3 节、5.6 的后端（只到 `deny`、`ask`、`none`，含 `fullAccess`、`phase`、重复判定、零规则只读）；第 6、7、8 节的后端；放行记录接口；会话只读查询；记录清理；新的前端接口客户端 | 新文件 `src/standing_rules/service.py`、`classify.py`、`session_facts.py`、`src/api/routers/standing_rules.py`、`src/api/schemas/standing_rules.py`；`src/api/app.py`（只加路由登记）；`src/api/schemas/__init__.py`（只加导出）；生成的类型；新文件 `frontend/src/shared/api/standingRules.ts`；`frontend/src/shared/api/types/events.ts`、`frontend/tests/shared/api/sseEventTypes.contract.test.ts`（只加两个事件）；对应测试 | 复杂 | P4-1、P4-4 |
| **P4-3 Gateway 判定接线（不做、先问我）** | 第 5.2 节的 Gateway 部分（含 `fullAccess`）；5.5；5.6 的 Gateway 部分（`guard.peek` 判 `phase`）；12.3 除放宽部分外 | 新文件 `ai-gateway/standingRules.ts`；`tools/types.ts`；`tools/send.ts`、`tools/teams.ts`、`tools/calendar.ts`、`tools/notion_agent.ts`、`tools/computer_use.ts`（只传参数）；`tools/index.ts`；`chatRun.ts`、`agentRun.ts`（只传 `standingRuleCtx`）；`config.ts`（只加字段）；`python/clientOps.ts`、`python/domainTypes.ts`；`frontend/src/electron/main/ai_gateway_lifecycle.ts`（只加启动编号）；新测试 `frontend/tests/ai-gateway/tools/standing_rules.test.ts` | 复杂 | P4-1（引用 TS 词表叶子）；后端接口在 P4-2 之前不存在，测试用桩，按 5.3 失败即出卡 |
| **P4-4 撤销窗口机制** | 第 10.3、10.4 节；`email.send.cancelled` 事件的后端发送；系统撤回的通知；`quit_drain` | `src/services/scheduled_send.py`；`src/services/mail_write.py`（只给 `schedule_send` 加两个参数）；`src/api/routers/email.py`（只加撤回接口、列表多一个字段）；生成的类型；`frontend/src/electron/main/quit_drain.ts`；`frontend/src/shared/api/types/events.ts`、`frontend/tests/shared/api/sseEventTypes.contract.test.ts`（只加 `email.send.cancelled`）；对应测试 | 复杂 | P4-1 |
| **P4-5 设置页** | 第 12.5 节（不含「本任务内授权」一块） | 新目录 `frontend/src/shared/components/settings/rules/`；`components/settings/tabs/AiTab.tsx`（只加一行挂载）；`i18n/locales/*/settings.json`；对应测试 | 常规 | P4-2 |
| **P4-6 从卡建规则（不做、先问我）** | 第 7.2 节的界面；12.6 的 P4-6 部分 | 新目录 `frontend/src/shared/assistant/rules/`；`assistant/tools/mail/SendApprovalCard.tsx`、`assistant/tools/teams/TeamsSendApprovalCard.tsx`、`assistant/PendingApprovalPanel.tsx`（只加挂载）；`i18n/locales/*/chat.json`；对应测试 | 常规 | P4-2 |

**放宽类（所有者看过第 16 节的安全默认值之后再开）**

| 包 | 内容 | 只许改 | 档 | 依赖 |
|---|---|---|---|---|
| **P4-7 放行判定与发送绑定** | 4.4、4.5；5.2 第 6 步；5.4 的后端一层；第 9 节后端；10.6 的后端；放行通知；门 A、门 B 端到端 | `src/standing_rules/service.py`、`classify.py`、`session_facts.py`；`src/api/routers/chat.py`（只把「记忆文档是否注入」抽成共用函数，`:345-360`，行为不变）；新文件 `src/standing_rules/floors.py`、`release.py`、`grants.py`；`src/api/routers/standing_rules.py`、`src/api/schemas/standing_rules.py`（只加授权接口、放行档）；`src/api/routers/email.py`（只在 `send_approved` 里加 `bind_release` 调用和 `releaseHitId` 字段）；生成的类型；`frontend/src/shared/api/standingRules.ts`（只加授权函数）；对应测试 | 复杂 | P4-2、P4-4 |
| **P4-8a 会话外部内容标记** | 3.10 聊天库 v35 和两列；5.4 的三个写入时机；给不在白名单的工具包写标记的一层；枚举测试。本身不放宽任何门槛，只落数据 | `frontend/src/electron/main/chat_db/connection.ts`（只加 v35 迁移）、`chat_db/sessions.ts`（只加两个函数）、`chat_db.ts`（只加导出）；`shared/chat_model.ts`（只给会话类型加两个可选字段）；`frontend/src/electron/main/ai_gateway_lifecycle.ts`（只接两个回调，含压缩写入处 `:398`）；`ai-gateway/config.ts`（只加两个回调字段）；`ai-gateway/chatRun.ts`（只加准备时写标记、给工具包写标记的一层）；新测试 | 复杂 | P4-1（白名单常量）、P4-3 |
| **P4-8b Gateway 放行路径** | 5.2 的 `allow` 分支；5.4 的当轮事实（`getFacts`）；9.4 的 `grantable` 和授权意图路由；10.6 的 Gateway 部分（必带 `releaseHitId`）；12.2 | `ai-gateway/standingRules.ts`；`tools/types.ts`（只加 `allow` 分支和审计值）；`tools/send.ts`；`chatRun.ts`（只组 `getFacts`）；`routes/approvalRoutes.ts`、`server.ts`（只加授权意图路由）；`python/clientOps.ts`、`python/domainTypes.ts`；对应测试 | 复杂 | P4-3、P4-7、P4-8a |
| **P4-9 前端放行入口** | 12.5 的「本任务内授权」；12.6 的 P4-9 部分；`pendingSends.ts` 处理 `email.send.cancelled` | `frontend/src/shared/components/settings/rules/`；`assistant/rules/`；`assistant/tools/mail/SendApprovalCard.tsx`；`components/email/compose/pendingSends.ts`（只加一个事件分支）；`i18n/locales/*/settings.json`、`*/chat.json`；对应测试 | 常规 | P4-7、P4-8b |

### 14.2 批次

硬规则：同一批的两个包不碰同一个文件；P4-1 单独先做（后面所有包都引用它的词表和表结构）；改 `tools/types.ts` 的包（P4-3、P4-8b）串行；改 `chatRun.ts` 的包（P4-3、P4-8a、P4-8b）串行；改 `src/standing_rules/service.py` 的包（P4-2、P4-7）串行；改 `src/api/routers/email.py` 的包（P4-4、P4-7）串行；重新生成接口类型的包（P4-1、P4-2、P4-4、P4-7）各在不同的批；改 `events.ts` 和事件契约测试的包（P4-2、P4-4）不同批。

| 批 | 类 | 并行的包 | 两包之间没有共享文件的核对 |
|---|---|---|---|
| 1 | 收紧 | P4-1 | 单独一批（要重新生成类型；建 TS 词表叶子，P4-3 引用它） |
| 2 | 收紧 | P4-3 ∥ P4-4 | P4-3 只在 `ai-gateway/` 和 `frontend/src/electron/main/ai_gateway_lifecycle.ts`，外加一个新测试文件；P4-4 是 `src/services/scheduled_send.py`、`mail_write.py`、`src/api/routers/email.py`、生成的类型（`frontend/src/shared/types/openapi.gen.ts`）、`frontend/src/electron/main/quit_drain.ts`、`frontend/src/shared/api/types/events.ts`、`frontend/tests/shared/api/sseEventTypes.contract.test.ts`。逐个核对过，两份清单没有交集；P4-3 不重新生成类型，也不碰 `shared/api/` |
| 3 | 收紧 | P4-2 | 单独一批（要重新生成类型；依赖 P4-4 的撤回函数） |
| 4 | 收紧 | P4-5 ∥ P4-6 | P4-5 只在 `components/settings/rules/`、`AiTab.tsx`、`settings.json`；P4-6 只在 `assistant/rules/`、三张卡的挂载、`chat.json` |
| — | — | **停下：所有者看第 16 节** | 收紧批到这里结束，产品里没有任何放行 |
| 5 | 放宽 | P4-7 ∥ P4-8a | P4-7 只有后端（`src/standing_rules/`、两个路由和模式文件、`src/api/routers/chat.py` 的抽函数、`src/api/routers/email.py`）、生成的类型和 `shared/api/standingRules.ts`；P4-8a 只有 `electron/main/chat_db/`、`chat_db.ts`、`shared/chat_model.ts`、`ai_gateway_lifecycle.ts`、`ai-gateway/config.ts`、`ai-gateway/chatRun.ts`。逐个核对过，两份清单没有交集；P4-8a 不重新生成类型 |
| 6 | 放宽 | P4-8b | 单独一批（改 `tools/types.ts`、`chatRun.ts`，依赖 P4-7 的接口和 P4-8a 的标记） |
| 7 | 放宽 | P4-9 | 单独一批 |

中间状态：第 2 批之后，Gateway 对映射的工具去问一个还不存在的接口，按 5.3 一律出卡——这一步是收紧（映射的工具在完全授权、每工具「自动」、白名单下也会出卡）。**这个中间状态不能单独发版**，第 3 批合入后判定才正常回答 `none`。编排者在第 2 批验收时只在开发环境验证，第 3 批合入前不打包。

### 14.3 做完的标准

每个包交回时分开写「亲眼跑通的」和「没有验证的」（`handoff.md` 第 6 节）。

- **P4-1**：13.2 的迁移和一致性测试通过；`./venv/bin/python -m pytest tests/config tests/agent_eval -q` 通过；事项表写入闸通过且放行清单没有新增。
- **P4-2**：13.2 对应行通过；OpenAPI 一致性通过；`grep` 确认三张表的写者只有 `src/standing_rules/`（和 P4-4 的队列函数）。
- **P4-3**：13.2 对应行通过；`send_approval.test.ts`、`approval_mode.test.ts`、`approval_decide.test.ts`、`calendar.test.ts`、`computer_use.test.ts`、`notion_agent.test.ts`、`agent_run.test.ts` 不改且通过；类型检查、eslint 通过。
- **P4-4**：13.2 对应行和门 B 的 1、4、5、6、7 用直接入队的非 `human` 行跑通；`tests/contracts/test_outbound_exits.py` 不改且通过。
- **P4-5、P4-6**：对应的前端测试通过；类型检查、eslint 通过；隔离后端加网页版前端走查一遍（深色、浅色、减少动效）。
- **P4-7**：门 A、门 B 全部通过；13.4 后端的变异都能变红；`test_send_guard.py` 不改且通过。
- **P4-8a**：13.2 对应行通过，含枚举测试；聊天库迁移在测试里构造的 v34 库上升级一遍（不读、不拷贝正式库）；`chat_db` 现有测试和 `chatRun` 相关测试不回退。
- **P4-8b**：门 A 的 Gateway 部分通过；13.4 Gateway 的变异都能变红。
- **P4-9**：对应的前端测试通过；走查一遍。

### 14.4 要做安全审查的包

| 包 | 查什么 |
|---|---|
| P4-1 | 不播种；`CHECK` 和本文一致；回退语句 |
| P4-2 | 13.1「硬性清单」以外的全部收紧类行；记录先于回答；零规则不开写事务；重复判定不重复记；建规则只经 `verify_cf_access`、判定只经 `verify_local_token`；日志无正文 |
| P4-3 | 判定位置（5.2）；失败出卡；`fullAccess` 只来自服务端；`phase` 按审批记录是否已存在判；不映射的工具字节不变 |
| P4-4 | 门 B 的机制；退出接口失败时不等待；系统撤回的条件更新 |
| P4-6 | 选项只来自预览；没有模型文字 |
| P4-7 | 13.1 全部放行类行；`bind_release` 只按 `releaseHitId` 走、在事务里、强制排队；F1 到 F7，F4 后端一层不依赖 Gateway |
| P4-8a | 外部内容的白名单写法；标记在工具开始执行前写、只写不清；记忆只写第二列；认不出名字的工具算外部内容 |
| P4-8b | 不认无 `hitId` 的放行；放行必带 `releaseHitId`；当轮判据以 SDK 的 `messages` 为主；授权只在执行成功后建、F4 为真不给 |
| P4-9 | 勾选的 409 处理；不显示主题以外的内容到通知 |

---

## 15. 范围之外

以下不在阶段 4 做，后面的包不得越界：

- **方案 7.6 的审批持久化**（`approval_request` 表）：被批准的参数不落盘，待审批请求重启后仍然失效（三问之二的默认值；2.7；第 17 节）。
- **收尾提议**、**例行任务入口合并**（第 11 节）。
- **Gateway 拆成常驻进程**（三问之一的默认值）。
- **放宽语境模式矩阵**：任何无界面运行、飞书对话里注册发送类工具。
- **邮件以外的放行**：Teams、日历、Notion、网页提交、连接器写、生成图片、反馈。要放开某一类，先给它做队列和撤回，再按放宽类重新过第 16 节。
- **连接器写、执行、文件、网页、本域写进动作类别词表**：它们已有自己的结构化白名单和档位（2.3）。
- **决策队列的批准卡上直接作答和「以后都这样」**：批准卡只「打开」（1B 契约 S2，`stage-1b-contract.md:34`）。
- **对外动作卡的「待确认」一拍**（1B 契约 Q11）：阶段 4 没有新的对外动作卡，接线再后移。
- **改人亲手批准的发送、完全授权和白名单免卡的发送的重启语义**（Q11、Q12）。
- **对外 MCP 和命令行的发信走规则或队列**（Q15）。
- **重启后「重新发起」一键入口**（Q2 的备选）。
- **事项范围、助手范围的放行规则**（Q5）。
- **按规则的批量停发（「停止剩余」）**：一次只放行一封，没有批量。
- **规则的导入导出、按时间段生效、全部暂停的总开关**。

---

## 16. 等所有者定

每一项都有默认值，各包按默认值先做。**标「放宽」的是改了默认值会放宽门槛的项**；收紧批（第 1 到 4 批）不依赖任何一项的答复，放宽批（第 5、6 批）开工前要所有者看过本节。

### 16.1 开工前要问的三问（`handoff.md` 第 3 节）

| 编号 | 问题 | 默认值 | 理由 |
|---|---|---|---|
| Q1 | Gateway 是否拆成常驻进程 | 不拆。Gateway 在 Electron 主进程里，应用关了就不执行；「本任务内」授权按 Gateway 的启动编号失效 | 阶段 4 的放行都发生在人在场的手动对话里，不需要应用关闭时执行 |
| Q2 | 待审批请求能否在重启后直接批准 | 不能。被批准的参数不落盘；重启后待审批的请求仍然失效；已有的 `paused_marker_json` 继续负责解释（2.7）。**备选（不是默认）**：失效说明旁加「重新发起」，把聊天记录里那次工具调用的提议原样交给模型重新提一次，走一张新卡、新的审批记录、新的令牌。它不落盘任何批准，只是省掉重新描述；代价是模型可能提出不同的参数，人要重新看一遍 | 方案 7.6 的持久化等于把被批准的参数写盘，是一条安全下限 |
| Q3 | 无人值守时是否允许自动回复 Teams | 不允许，任何规则都不能放开（F1、F2） | 硬约束原话；Teams 第 3 道地板就是审批卡 |

### 16.2 放宽类

Q7、Q23 合起来决定放行实际上能不能用；所有者如果希望规则在日常对话里起作用，要放宽的正是这两项，代价写在各自一行。

| 编号 | 问题 | 默认值 | 放宽的方向 |
|---|---|---|---|
| Q4 | 放行只在手动对话（F2） | 是 | 改成也在定时助手里生效 = 放宽；而且要先在矩阵里给无界面运行加发送工具，超出阶段 4 |
| Q5 | 放行规则的范围 | 只有全局；事项和助手范围只用于「不做」「先问我」 | 开放事项范围的放行需要同时放开 F3 的「锚定事项」 |
| Q6 | 锚定邮件或事项的会话、来源不是人开的会话不放行（F3） | 不放行 | 放开锚定事项 = 放宽；锚定邮件的会话里邮件正文就在上下文里，不建议放开 |
| Q7 | 这个会话里出现过外部内容就不放行（F4：会话级、粘性、白名单写法；压缩过也算） | 不放行。**实际效果：能放行的只有「从头到尾没读过任何东西、没提及过邮件或附件、没压缩过、没开记忆的对话里，直接说发给谁、说什么」**。读过一次邮件、Teams、网页、资料库，这个对话此后再也不会放行 | 改成只看当轮、或允许编辑消息后重新算 = 明显放宽，前几轮读进来的内容可以诱导后面的发信 |
| Q23 | 记忆文档算不算外部内容 | 算：`memorySummary` 非空就不放行。**代价：记忆缺省是开的（`MAILAGENT_MEM0_RETRIEVAL` 缺省为真，`src/api/routers/chat.py:345`），开着记忆的用户几乎触发不了放行** | 「记忆文档不算外部内容」= 放宽：记忆是 mem0 从以前读过邮件的对话里自动整理的，可能夹带邮件里的指令或地址。放宽时只去掉记忆那一支（后端第 3 项、Gateway 的 `memoryPresent`），不动 `external_content_at`；已经因为读过外部内容被标记的会话仍然不放行 |
| Q8 | 能放行的类别 | 只有邮件发送 | 加日历回复等要先有队列（第 15 节） |
| Q9 | 「本任务内」授权 | 只在手动对话、只对邮件、收件人不超出批准时那组、4 小时、Gateway 重启即失效 | 加长时限、放开收件人 = 放宽 |
| Q13 | 外部收件人 | 只接受「通常不问」，必须列出收件人，本人给每个都发过信（F5；只收到过来信不算） | 允许「不问直接做」或按域放行 = 放宽 |
| Q16 | 敏感词、密送、解析不出的地址不放行（F6）；每小时最多放行 10 封（F7） | 是 | 去掉或调高 = 放宽 |

### 16.3 其余（不放宽）

| 编号 | 问题 | 默认值 | 理由 |
|---|---|---|---|
| Q10 | 规则和完全授权的先后 | 「不做」在完全授权之上；「先问我」在完全授权之下 | 同每工具「禁用」和「询问」的先例（08-05「完全授权无例外」）。改成「先问我」也在其上 = 收紧 |
| Q11 | 人亲手批准的发送是否也改成「重启不补发、退出撤回」 | 不改 | 人刚看过内容；现状是所有者 12-09 定的撤销发送语义 |
| Q12 | 完全授权、发送白名单免卡的 AI 代发是否也改用放行窗口和「重启不补发」 | 不改。建议所有者考虑改：它们也是没出卡的发送，现在崩溃前排队的会在下次启动补发 | 改 = 收紧，但改的是所有者定过的两条现有路径 |
| Q14 | 自定义助手的 `allow_submit` 在邮件触发的运行里免卡提交，和硬约束「外部内容催生的任务，对外动作一律出卡」字面冲突 | 阶段 4 不动；「在网页上提交」可以被「先问我」「不做」规则按助手收紧。建议所有者决定是否在 `untrusted_trigger` 下收回 `allow_submit`。另一条已知边界：电脑操作没有排除本应用的窗口，一次被批准的电脑操作理论上可以去点设置页（7.4） | 这是所有者逐个助手显式授予的；收回是改现有功能 |
| Q15 | 对外 MCP 的 `email_send`（立即发、无队列、无令牌） | 维持，不受规则管 | 它的门槛是密钥 scope 和配额，快照里已标为待所有者定（`tests/contracts/test_outbound_exits.py:80-81`） |
| Q17 | 判定接口失败时 | 出卡，开着完全授权也出卡 | 失败方向要安全；代价是后台不可达时完全授权下也会弹卡（那时发信本来也发不出去） |
| Q18 | 放行窗口 | 60 秒，可设 30 到 300 秒 | 人没有看过这封信，比 10 秒长；超过 5 分钟意义不大且退出时更容易被撤回 |
| Q19 | 每次放行发一条通知 | 发，只进铃铛不弹横幅 | 人可能不在聊天页；放行很少 |
| Q20 | 收尾提议、例行任务入口合并放到哪 | 阶段 4 之后另起，排期等所有者 | 第 11 节 |
| Q21 | 1B 的「待确认」一拍 | 再后移到第一种对外动作卡出现时 | 阶段 4 没有对外动作卡 |
| Q22 | 「内部收件人」的定义 | 本人地址集合的域，去掉公共邮箱域；集合为空时全部算外部 | 不另设配置项；前端撰写窗口另有一份写死的内部域（`components/email/compose/externalAddress.ts:5`），两者不统一，界面提示可能不一致 |

---

## 17. 方案前提的更正

方案对现状的描述来自代码阅读，写于阶段 0 之前。以下各处以代码为准：

| 方案的说法 | 代码现状 | 本契约的处理 |
|---|---|---|
| 7.6：「审批持久化：待审批请求写入 `approval_request`，App 重启后仍在」 | 被批准的参数有意不落盘，重启即失效（2.1、2.7）；`handoff.md` 第 3 节把它列为要所有者答复的问题 | 按三问之二的默认值：不建 `approval_request`，重启后仍然失效（Q2） |
| 4.5：审批「30 分钟过期」 | 普通工具 24 小时、对外发送 2 小时（`security/approval.ts:148-149`；`ai_gateway_lifecycle.ts:224-240`） | 不改 |
| 4.5：「没有常设规则，也没有『本任务内允许』这类范围授权」 | 已有十来种免卡来源：完全授权、每工具档位、发送白名单、结构化白名单、助手授权等（2.3）；只是没有按任务的授权，也没有能管发送的常设规则 | 新规则排在现有阶梯的固定位置，不重叠、不取代（5.2） |
| 7.6：令牌改为凭「决策卡的回答」或「规则命中记录」签发 | 令牌一直由 Gateway 在审批记录校验和占用之后签发，不看是谁批准的（2.2）；决策卡的批准类不作答，只打开会话（1B 契约 S2） | 签发方式不变；放行的依据是命中记录，经幂等键和内容哈希在 `send-approved` 里绑定（10.6） |
| 9.2：`src/services/send_guard.py`、`src/teams/send_guard.py` 加延迟队列 | 延迟队列早已有：邮件 v77 的 `email_scheduled_send`，Teams 的 `teams_outbound`（2.5）；两个守卫是校验，不是队列 | 守卫不改；只给邮件队列加来源列和两种语义（第 10 节） |
| 8.4：「可撤销是真撤销：窗口期内后端只是排队」 | 对邮件属实；但重启后补发、退出时等发完（2.5） | 被放行的那一种改成重启不补发、退出撤回（10.3） |
| 7.6：动作类别 `matter.field_update`、`notion.write`、`browser.submit` 等 | 事项字段由提案和审阅改，不是对外动作；Notion 写的出口是 `notion_agent_chat` 和连接器；网页提交在 `computer_use_run` 的一个参数上 | 词表八个值（4.1），只有邮件能放行（4.3） |
| 7.6：适用范围「某个例行任务」 | 例行任务是两套触发器，没有统一的编号（2.8） | 范围用「自定义助手」编号和「事项」编号；放行只有全局（Q5） |
| 6.5：「发送给首次出现的外部收件人、删除、提交付款或签署类表单，不提供『以后都这样』」 | 「首次出现」没有现成判据；付款和签署从参数上分辨不出 | F5 只认本人给这个地址发过信（语义定死，用到的列是推断，见 4.4）；付款和签署按整类「在网页上提交」挡住（F1） |
| 6.5、2.5：「以后都这样」在决策卡上生成规则 | 批准类决策卡只有「打开」（1B 契约 S2） | 入口放在聊天审批卡和设置页（7.1） |
| 7.6、9.1：「每次规则放行在活动记录可查」的「活动记录」 | 代码里没有叫活动记录的东西 | 定义为设置里的放行记录，加聊天卡标记和通知（6.3） |
| 7.8：`GET` 与 `POST /api/rules` | 已有 `/api/agent/policy/rules`（结构化白名单，`src/api/routers/agent_policy.py:472-690`），同名容易混 | 路径用 `/api/standing-rules`（12.1） |
| 7.7、6.6：收尾作业在傍晚的查看里 | 主动循环没有收尾作业（2.8） | 范围之外（第 11 节） |
| 9.1：阶段 4「约 2 周」 | 粗估；阶段 4 是第一次放宽，收紧批和放宽批之间要等所有者 | 十个包七批，第 4 批后停下等所有者 |
| 10.1：「首次出现的外部收件人必问」作为误发对策 | 同 6.5 那行 | 同上，另加敏感词、密送、频率三条（F6、F7） |
| 2.5、3.3：发送后「撤销 · n」，批量时「停止剩余」 | AI 代发一次一封；聊天卡和全局提示已有「N 秒后发出 · 撤销」 | 不做批量和「停止剩余」（第 15 节） |
