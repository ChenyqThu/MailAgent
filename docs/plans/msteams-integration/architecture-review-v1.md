# MailAgent 接入 Microsoft Teams：架构评审与修正方案

评审对象：`msteams_mailagent_architecture.md`（Draft v1）。评审日期：2026-12-15。

## 0. 评审依据

结论建立在三类事实上：

- **仓内源码**：逐项核对，文中给出文件与行号。
- **上游 `msteams-mcp@0.33.2` 的编译产物**：只读审计，没有运行。路径相对于 `node_modules/msteams-mcp/dist/`。
- **活库只读统计**：只取计数，不读内容。

没有验证、需要探针确认的判断，文中标「待确认」。

### 0.1 需要先更正的基线事实

下面几条与评审请求里的描述不一致，而且都影响裁决。

| 请求里的说法 | 代码里的实际情况 | 影响 |
|---|---|---|
| 发信链路是 `compose_staging` + `sendToken` + 审批卡 + `outbox` 异步投递与失败重试 | `email_outbox` 是标记类操作向 Mail.app 和 Notion 分发的队列，不负责发信。真正的发信链路是：网关工具 `email_prepare_send`（类别 `outbound`，只在 `manual_chat` 注册）、网关侧 `ApprovalGuard`、Python 侧 `send_guard`（HMAC 签名、过期、内容哈希、`send_ledger` 一次性键）、`email_scheduled_send` 延迟队列。队列状态是 `pending → sending → sent / failed / cancelled`，worker 挂在 `serve-api` 进程入口。卡在 `sending` 的行**不重发**，标失败并提示用户去「已发送」确认（`src/services/scheduled_send.py:1-13`）。 | Teams 发送要对照的先例是这一套，不是 `outbox`。 |
| 同步进程是 `main.py` | 打包态 Electron 拉起的是 `mailagent serve` 和 `mailagent serve-api`（`backend_lifecycle.ts:677-690`）。`main.py` 只是开发态 pm2 的入口。 | 下文统一称 `serve` 和 `serve-api`。 |
| `StdioSessionPool` 是 `serve-api` 内的单连接池 | 它是模块级单例，每个进程各有一份（`stdio_pool.py:419`）。`serve` 进程的邮件预处理和定时报告也会在进程内直接调连接器（`llm_agent/processor.py:236`、`reports/summarizer.py:605`）。同一进程里事件循环不同时还会再起一个子进程（`stdio_pool.py:109-116`）。 | 初版「所有调用收敛进单实例池」在现有代码下不成立。 |
| 受管运行时无 `sudo` 原子安装 | 属实，但安装依赖用户机器上的系统 `npm` 和 `node`（`local_installer.py:272-281`），应用包里不带 Node（`electron-builder.yml:37-56`）。受管浏览器依赖系统 Chrome。 | 一等信源不能依赖用户机器恰好装了 Node 和 Chrome。 |
| `teams_get_meetings` 100% 带 `threadId` 和 `joinUrl` | 属实。但上游请求了 `iCalUid` 和 `cleanGlobalObjectId`，在 `parseMeeting` 里丢掉了（`api/calendar-api.js:58-87`）。 | 日历关联最可靠的键被上游丢了，补回来只要一行。 |
| 发送经 `teams_send_message` | 上游的 `clientmessageid` 在内部生成，调用方无法传入（`api/chatsvc-messaging.js:38-41`）。`server.js:186-206` 在鉴权类错误后会重新调用整个工具，生成新的 ID 再发一次。 | 存在「服务端已收到、客户端报错、重试后发出两条」的路径。 |

另外，初版 P0 的配置把 `TEAMS_UPLOAD_ROOTS` 设成了仓库的 `data/` 目录。这个目录下有 `sync_store.db` 和 `agent_config.db`（加密凭证库）。上游的路径校验只排除它自己的配置目录。提示词注入一旦得手，可以把数据库当附件发进群里。上传根只能指向专用的暂存目录。

### 0.2 活库里的日历数据

对 `sync_store.db::calendar_event` 的只读统计（未删除行共 305 条，全部来自 `caldav`）：

| 指标 | 条数 |
|---|---|
| `ics_raw` 里含会议线程 ID（`…meeting_…thread.v2`） | 269（88%） |
| 含 `X-MICROSOFT-SKYPETEAMSMEETINGURL` | 271，其中 268 条的值是带线程 ID 的长链接 |
| 含 `X-MICROSOFT-SKYPETEAMSPROPERTIES` 且带 `cid` | 159 |
| 正文里是短链接 `teams.microsoft.com/meet/<id>`（不含线程 ID） | 217 |
| `ical_uid` 是 Exchange 形态（`040000008200E0…`） | 302 |
| 带 `rrule` 的系列主事件 | 17 |
| `recurrence_id` 非空的单次覆盖行 | 0 |

两个结论。第一，正文里的入会链接多数是短链接，靠它提取线程 ID 行不通。第二，DavMail 给出的 ICS 属性里已经有线程 ID，覆盖 88%，不需要调用 Teams 就能关联。

---

## 1. 总体评判

### 1.1 立得住的部分

- **登录态路线**。复用 Teams 网页版的登录会话，不需要应用注册和管理员审批，本机实测已通。
- **独立兄弟库** `teams_store.db`，不进主库的 `DB_VERSION`。
- **「增量接口只做变更探测，完整正文另取」** 的方向。
- **在入库边界重算 `is_from_me`**，不信任上游字段。
- **MRI 到邮箱的确定性合人**，以及用 `resource(provider='msteams')` 不改表挂进事项。
- **分级同步策略**与通知去重。
- **「凭证只能有一个持有者」** 这条红线的意识是对的，只是给出的实现办法不成立。

### 1.2 必须推翻的部分

**核心问题是定位。** 初版把 Teams 当成「一个连接器」。连接器是给模型用的工具调用面。一等信源需要的是同步引擎、本地库和领域接口。定位错了，接入层、并发模型和权限模型跟着都错：

1. **接入层**。43 个 MCP 工具不适合做同步通道：返回的是给模型看的文本化结果，结构已经丢失（原始 HTML 和 `properties` 在任何返回里都不保留）；每个连接器一条串行队列，单次调用默认 30 秒超时，排队方等锁 30 秒后收到 409（`client.py:79,90`）。后台回填和前台交互会互相挡住。
2. **模型调用面**。让模型直接调 `teams_send_message` 属于 `connector_write` 类别。这个类别在 `im_chat`（飞书）场地是开放的，无人值守场地有授权时也开放。也就是说，飞书账号被盗后可以往 Teams 群里发消息。发 Teams 消息必须是 `outbound` 类别，与发邮件同级。
3. **「给 43 个工具补只读白名单」**。这是在为错误的定位打补丁。模型读 Teams 应该读本地库，不出网，天然满足 `matter_followup` 的只读上限，`annotations` 的问题也就不存在了。
4. **`teams_episode` 作为消息的归属和跨库锚点**。派生数据被写进了事实层，详见问题 4。
5. **界面层**。「不做对话界面」与终局目标相反。
6. **发送链路**。初版只有一句「走审批卡」，没有状态机、幂等键、目标钉死和注入地板。
7. **凭证目录**。直接复用 `~/.teams-mcp-server/` 会与用户在其他客户端里装的同一个包互相写坏。必须迁进应用数据目录。
8. **P0「零代码接成自定义连接器」不应成为路线图的一个阶段**。个人试用可以，但它会留下一套工具档位配置和模型的调用习惯，之后都要回收。

---

## 2. 八个问题的裁决

### 问题 1：进程与集成拓扑

**裁决：做一个由 Electron 主进程监管的单实例「Teams 桥」守护进程，只在 loopback 上提供内部 HTTP 接口。同步引擎和存储放在 Python 的 `serve` 进程。交互请求由 `serve-api` 经同一个桥发出。模型不接触桥。**

```mermaid
flowchart TB
  subgraph Electron["Electron 主进程（监管者）"]
    GW["AI Gateway（内嵌）"]
    Login["Teams 登录窗口与静默续期"]
  end
  Bridge["Teams 桥（Node，单实例）<br/>凭证、令牌刷新、限速、唯一出网点"]
  subgraph Py["Python 后端"]
    Serve["serve：TeamsSyncWorker<br/>增量、回填、归一化、派生"]
    Api["serve-api：/api/teams/*<br/>读库、发送队列、媒体代理"]
  end
  DB[("teams_store.db")]
  Teams["Teams 内部接口"]
  UI["渲染进程 /teams"]
  Electron -- 拉起与重启 --> Bridge
  Login <--> Bridge
  Serve -- loopback HTTP --> Bridge
  Api -- loopback HTTP --> Bridge
  Bridge --> Teams
  Serve --> DB
  Api --> DB
  UI --> Api
  GW -- 领域工具 --> Api
```

**理由：**

- **仓内有现成先例。** DavMail 就是 Electron 拉起的单实例守护进程，固定 loopback 端口被多方共用，带退避重启；Python 侧只做探测（`davmail_manager.ts:1226-1238`）。Teams 桥照这个模式做，不引入新的监管方式。
- **单一持有者把 #95 从「靠锁协调」变成「结构上不会发生」。** 凭证文件互相覆盖、并发刷新、浏览器 profile 锁，三件事的根因都是多个进程各持一份。桥是唯一持有凭证的进程，这三件事同时消失。
- **限速、优先级和熔断只有在唯一出网点才做得对。** 两个 Python 进程各自限速，合起来仍然可能超。
- **运行时用 Electron 自带的 Node**（`utilityProcess` 优先），不需要系统 Node，也不需要随包再带一份。

**否掉的选项：**

| 选项 | 否决理由 |
|---|---|
| `serve-api` 独占 stdio 子进程，同步经它驱动 | 同步是 `serve` 的职责（「打包态唯一恒 spawn 的 service」）；`serve` 调 `serve-api` 在仓内没有先例，只有反方向；串行队列加 30 秒超时撑不起回填。 |
| 并入 AI Gateway | Gateway 跑在 Electron 主进程里。把凭证、长时同步和限速重试放进去，同步出故障会连带拖垮对话引擎和界面。 |
| 用 Python 重写 | 内部接口漂移是这条路线最大的长期成本。保持 `api/` 和 `auth/` 与上游文件结构接近，才能持续对照上游的修复。重写等于放弃这一点。 |
| 收编进 `MANAGED_LOCAL_CATALOG` | 依赖系统 `npm` 和 `node`；运行时从公共仓库安装一个持有 M365 刷新令牌的组件，是供应链风险。一等信源应当随应用签名分发。 |

**接口形态：** 内部 HTTP 加 JSON，不是 MCP。桥返回上游的原始消息体，不做有损转换。鉴权沿用现有的本机 token 模式（Electron 生成，注入两个 Python 进程的环境变量）。端口固定，桥重启后两个 Python 进程不需要重新发现。

**桥内三条优先级通道：** 交互最高，增量其次，回填最低。全局一个令牌桶。

**与 `managed_browser.py` 的关系：隔离 profile，只复用查找逻辑。** Teams 登录用的浏览器 profile 永远不能与 `browser_use` 驱动的受管浏览器共用。否则 Agent 驱动的浏览器里有一个已登录的 M365 会话，提示词注入可以直接操作网页版 Teams，绕过所有发送闸。可以复用的只有「查找系统 Chrome 和 Edge」这段代码。

**登录与续期用哪个浏览器，抽象成一个接口，两种实现：**

- **A：Electron 自带 Chromium 的独立持久分区。** 登录用应用内窗口，续期用隐藏窗口。没有外部依赖，没有 `SingletonLock`，体积为零。仓内已有内嵌浏览视图的先例（`desktop_bridge.py`），但必须用不同的分区。
- **B：上游现有的做法**，`playwright-core` 加系统 Chrome 或 Edge，profile 迁进应用数据目录。体积约 14 MB（上游依赖的是整包 `playwright`，实际只用到 `launchPersistentContext` 等几个接口，换成 `playwright-core` 就够）。

推荐以 A 为目标，B 为回退。A 的风险是没有在本租户验证过：条件访问如果要求设备合规，内嵌 Chromium 可能过不了。这一项放进 M0 排雷。「待确认」。

**打包体积：** fork 后的代码编译出来不到 1 MB。去掉 `@modelcontextprotocol/sdk` 和 `playwright`。走 A 方案时新增体积可以忽略。

### 问题 2：上游的内置改造策略

**裁决：fork 进仓库，按三层处置。清单见第 3 节。**

- **保留并保持与上游结构接近**：`auth/`（令牌刷新、MSAL 缓存解密、skypetoken 换取）、`api/` 的各个客户端、地区发现、`parsers-markdown`（发送时的 Markdown 转 HTML）。
- **重写**：凭证存储、HTTP 层、错误分类、读取映射。
- **删除**：MCP 服务层、CLI、`events/`、教育版作业工具、`wait_for_reply`、已经损坏的 `auth/index.js`。

**最重要的一条原则：桥不解析消息，只透传原始体；结构化解析放在 Python，而且原始体入库。**

上游的 `stripHtml` 是一行正则，去掉所有标签（`utils/parsers-html.js:40-44`）。#86、#99、#80、#103 四个问题的根因都是它。与其在上游里逐个打补丁，不如让桥原样返回 `content`、`properties`、`messagetype`、`version` 和时间字段，由 Python 侧的归一化器产出结构。原始体存在本地，解析规则改了可以本地重放，不必重新抓取。

仓库里放一份 `UPSTREAM.md`，记录基线版本和每个补丁对应的上游文件，方便后续对照上游的更新。

### 问题 3：日历与会议的双源关联

**裁决：Exchange（经 CalDAV）是日历事件的唯一来源和唯一写入方。Teams 永远不创建 `calendar_event` 行。关联关系放在 `teams_store.db` 的一张旁表里，不改 4.8 GB 主库。**

```sql
CREATE TABLE teams_meeting_link (
  ical_uid        TEXT NOT NULL,   -- 系列级，等于 calendar_event.ical_uid
  thread_id       TEXT NOT NULL,   -- 19:meeting_…@thread.v2；频道会议是频道线程
  root_message_id INTEGER,         -- 仅频道会议
  join_url        TEXT,
  link_source     TEXT NOT NULL CHECK (link_source IN ('ics_xprop','teams_icaluid','manual')),
  linked_at_ms    INTEGER NOT NULL,
  PRIMARY KEY (ical_uid, thread_id)
);
```

**关联键按顺序用三个，全部是等值匹配：**

1. **ICS 属性里的线程 ID。** 解析 `X-MICROSOFT-SKYPETEAMSMEETINGURL` 或 `X-MICROSOFT-SKYPETEAMSPROPERTIES` 的 `cid`。活库覆盖 88%，不需要调 Teams。注意先做 ICS 折行还原和 URL 解码。
2. **Teams 日历接口返回的 `iCalUid`**，与 `calendar_event.ical_uid` 相等。上游已经请求了这个字段，补上返回即可。两边的值是否逐字相等，「待确认」（M0 探针）。
3. **手动关联。**

**不用「时间加主题」做自动关联。** 匹配不上就保持未关联，在界面上给一个手动关联入口。「100% 确定性」的含义是宁可不关联，也不猜。

**几个边界情况：**

- **系列会议。** 整个系列共用一个 `ical_uid` 和一个会议聊天线程，逐字稿则是每次一份。所以关联是系列级的，与仓内 `event_resource_key` 的系列级粒度一致（`resource_identity.py:51-58`）。逐字稿用 `(thread_id, 录制开始时间)` 做键，再按时间落到具体哪一次。这里用到时间，但只是在已经确定的系列里选一次。
- **改期和取消。** 键里没有时间，改期后关联不变。
- **频道会议。** 线程是频道线程加根消息 ID，不是 `meeting_` 形态。
- **临时通话**没有日历事件，只作为会话存在。
- **外部租户组织的会议**，聊天可能读不到，记录访问状态，不重试。
- **双写。** 接受、拒绝、改期继续走 CalDAV。Teams 侧只读。

**这条通道能否做 DavMail 的战略备份：只能做应急的只读备份，不能做主通道。**

- 技术上可行。实测证明本租户会给 Teams 网页客户端签发 Graph 令牌，能读邮件和文件。
- 做主通道不行，有四个原因。刷新令牌 24 小时固定过期，邮件同步的可用性就绑在了浏览器会话和条件访问策略上。用 Teams 的客户端身份做邮件同步量级的 Graph 调用，正是安全审计会标出来的异常。这个客户端被预授权了哪些 Graph 权限由微软决定，随时可能收窄。能否发信没有验证过。
- 落到设计上只有一条：桥的令牌层按资源通用地做，不把 Graph 邮件和日历排除在外。除此之外现在不为邮件写任何代码。到 EWS 关停节点，如果 DavMail 的 Graph 后端仍然不可用，再评估。

### 问题 4：存储结构与 `teams_episode`

#### 4.1 原生呈现缺的列

**消息表的关键变更：**

```sql
CREATE TABLE teams_message (
  id                 INTEGER PRIMARY KEY,
  account_id         TEXT NOT NULL,            -- 从第一天带上，免得以后重建
  conversation_id    TEXT NOT NULL,
  message_id         INTEGER NOT NULL,         -- 会话内单调，同时是排序键
  version            INTEGER NOT NULL,         -- 服务端版本；upsert 只接受更大的值
  client_message_id  TEXT,                     -- 与 teams_outbound 对账
  thread_root_id     INTEGER,                  -- 频道根帖
  kind               TEXT NOT NULL CHECK (kind IN ('user','system','call','card','bot')),
  message_type       TEXT NOT NULL,            -- 原样保留
  sender_mri         TEXT,                     -- 归一化后的裸 MRI
  sender_name        TEXT,
  is_from_me         INTEGER NOT NULL,
  sent_at_ms         INTEGER NOT NULL,
  edited_at_ms       INTEGER,
  deleted_at_ms      INTEGER,                  -- 墓碑，保留行
  subject            TEXT,                     -- 频道帖标题
  importance         TEXT,
  content_text       TEXT NOT NULL DEFAULT '', -- 给全文索引和模型；不含引用块
  quoted_message_id  INTEGER,                  -- 引用回复指向
  quoted_preview     TEXT,
  mentions_me        INTEGER NOT NULL DEFAULT 0,
  has_attachments    INTEGER NOT NULL DEFAULT 0,
  reactions_json     TEXT,
  normalizer_version INTEGER NOT NULL,
  UNIQUE (account_id, conversation_id, message_id)
);

CREATE TABLE teams_message_raw (               -- 冷热分离，同 email_metadata 与 email_body
  message_rowid   INTEGER PRIMARY KEY REFERENCES teams_message(id) ON DELETE CASCADE,
  content_html    TEXT,
  properties_json TEXT
);

CREATE TABLE teams_message_mention (
  message_rowid INTEGER NOT NULL,
  ordinal       INTEGER NOT NULL,
  mention_type  TEXT NOT NULL CHECK (mention_type IN ('person','everyone','team','channel','tag','bot')),
  target_mri    TEXT,
  display_text  TEXT NOT NULL,
  PRIMARY KEY (message_rowid, ordinal)
);

CREATE TABLE teams_attachment (
  id              INTEGER PRIMARY KEY,
  message_rowid   INTEGER NOT NULL,
  ordinal         INTEGER NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('image','file','card','sticker','recording','link')),
  name            TEXT,
  mime            TEXT,
  size_bytes      INTEGER,
  remote_ref_json TEXT NOT NULL,               -- AMS 对象 ID 或 SharePoint 文件标识
  cache_state     TEXT NOT NULL DEFAULT 'remote' CHECK (cache_state IN ('remote','cached','gone')),
  cache_path      TEXT,
  sha256          TEXT
);
```

**会话表要增加的列：**

| 列 | 用途 |
|---|---|
| `tenant_id`、`has_external_members`、`member_count` | 发送审批卡上的受众提示；判断注入风险 |
| `server_read_horizon_id` | 服务端已读水位，用来与原生客户端的未读保持一致 |
| `local_seen_through_id` | 本地「看过」的水位，与服务端已读分开 |
| `sync_policy_user`、`sync_policy_effective` | 用户覆盖值和实际生效值分开存；取值增加 `metadata_only` |
| `ai_policy` | 是否做 AI 预处理，与同步策略分开：可以全量同步但不预处理 |
| `delta_token`、`backfill_cursor`、`backfill_floor_ms` | 每会话的增量位置和可续传的回填位置 |
| `is_muted`、`is_pinned` | 默认策略的输入 |
| `composer_draft` | 本地未发出的草稿 |

另加一张 `teams_conversation_member(conversation_id, mri, role)`，用于 @ 补全、成员列表和提及目标校验。

**自己发送中的乐观状态不放在消息表里。** 用单独的 `teams_outbound` 表（见问题 6）。界面把待发行和已同步消息合并显示，同步到带相同 `client_message_id` 的真实消息后替换。

**全文索引有一个现在就该定的事：** 主库上「两字中文检索慢」的问题根因在 trigram，至今没有定案。聊天里两个字的查询比邮件更常见。新库没有迁移包袱，建议建库时就把双字索引的方案定下来，不要把同一个问题带进来。

#### 4.2 内联图片和共享文件

- **内联图片**（AMS 对象）需要带 skypetoken 才能取，渲染进程不能直接加载。由 `serve-api` 提供媒体代理接口：先查本地缓存，没有就让桥去取，边传边落盘。
- **按需缓存。** 默认在消息进入视口时才取。缓存目录设总量上限，按最近使用淘汰。服务端已经删除的对象标 `gone`，不再重试。
- **渲染进程永远拿不到远端地址。** HTML 经白名单清洗后，图片地址改写成本地代理地址。
- **共享文件**同步时只存元数据。「打开」默认交给浏览器或原生 Teams。「预览」或「交给 Agent」时才经桥下载到缓存，并可选存入资料库。不自动批量下载，既省磁盘，也避免形成批量导出文件的行为特征。
- 文件名清洗沿用 `AttachmentStore.sanitize_filename`。

#### 4.3 对固定切窗的压力测试

45 分钟静默切窗加 30 条上限加 90 秒防抖，在下面这些情况下会出问题：

1. **多人穿插讨论两件事。** 一个窗口里混了两个话题，摘要和动作判断会混在一起。把这个窗口挂到某个事项上，另一件事的内容也跟着进去。
2. **隔天引用回复。** 回复落进新窗口，被引用的原文在昨天的窗口里。「是否需要回复」的判断缺了上下文。
3. **30 条上限**会把一场激烈讨论从中间切开。
4. **边界不稳定。** 回填、乱序到达都会让已有的窗口重新划分。初版让消息表持有 `episode_id` 外键，还把 `episode:<id>` 当作主库 `resource` 表的外部键。派生数据一旦重算，跨库的引用就指向了别的内容。这是最严重的一条。
5. **90 秒防抖与 45 分钟窗口的关系没有定义。** 静默 90 秒后跑了一次预处理，之后 45 分钟内又来了消息，是否重跑、重跑几次，没有状态机。
6. **「我回过没」按会话水位判断。** 在群里回了话题 B，话题 A 的待回也被消掉。在大群里随便说一句，所有待办全清。

**裁决：消息流与 AI 索引层分开，分三层。**

- **事实层：连续的消息流。** 界面按 Teams 的原样呈现。消息表不带任何派生层的外键。
- **跨域锚点只用原生 ID。** `conv:<conversation_id>` 用于「这个群就是这个项目」；`msg:<conversation_id>/<message_id>` 用于引用某条消息；`thread:<conversation_id>/<root_id>` 用于频道帖。派生层的 ID 不出库。
- **派生层可以随时重算。** 改名为 `teams_digest`，表明它是摘要性质的派生数据：

```sql
CREATE TABLE teams_digest (
  id                      INTEGER PRIMARY KEY,
  conversation_id         TEXT NOT NULL,
  first_message_id        INTEGER NOT NULL,
  last_message_id         INTEGER NOT NULL,
  member_message_ids_json TEXT NOT NULL,   -- 允许不连续：被引用关系拉进来的旧消息
  segmenter_version       INTEGER NOT NULL,
  status                  TEXT NOT NULL,
  ai_summary              TEXT,
  ai_topics_json          TEXT,            -- 模型在窗口内拆出的话题，各带消息 ID 列表
  citations_json          TEXT
);

CREATE TABLE teams_attention (             -- 「需要我处理」落在消息上，不落在窗口上
  id                     INTEGER PRIMARY KEY,
  conversation_id        TEXT NOT NULL,
  trigger_message_id     INTEGER NOT NULL,
  reason                 TEXT NOT NULL CHECK (reason IN ('mention','direct_question','ai_request')),
  state                  TEXT NOT NULL CHECK (state IN ('open','answered','dismissed','snoozed')),
  answered_by_message_id INTEGER,
  UNIQUE (conversation_id, trigger_message_id, reason)
);
```

**分段规则：**

- **先看回复关系，再看时间。** 引用回复、频道根帖把消息拉进被引用消息所在的段，跨天也一样。
- **时间间隔是第二判据**，阈值随会话的节奏调整，不固定为 45 分钟。
- **段是「打开」状态时，新消息续进去**，不另开新段。静默足够久才关闭。
- **话题拆分交给模型**，只对高流量且全量同步的群启用。模型输出每个话题对应的消息 ID 列表，代码校验这些 ID 都在输入范围内。
- **给模型的输入** 是本段加前面若干条上下文，再加被引用的原文。

**「需要我回复」的判定落在消息上。** 单聊里，之后任何一条我发的消息算已回。群里要求我的消息引用或提及了提问者，或者在同一段内晚于触发消息；否则保持打开，等用户手动忽略，或者下一次预处理带着我的回复重新判断。这与仓内 `matter_attention` 的做法一致。

**防抖：** 静默 90 到 120 秒触发；被 @ 或单聊来消息走即时的轻量通道；持续刷屏时最多每 10 分钟预处理一次。用 `(conversation_id, 本次包含的最后一条消息 ID, segmenter_version)` 做幂等键，同样的输入不跑第二次。

### 问题 5：产品与交互架构

**裁决：新增一级对象域 `teams`，不与邮件合并成统一收件箱。跨信源的合并只发生在「今日」页。**

**域的定义：**

- `NavDomain` 增加 `'teams'`，路由 `/teams`，加入 `NAV_OBJECT_DOMAINS`（一个会话开成一个对象标签）。
- **不能复用 `chats` 和 `groups`。** 这两个域已经是 AI 对话和 AI 多 Agent 群聊（`registry.ts:59-76`）。域标签直接写「Teams」。
- 二级栏用 `'page'` 形态，由页面自己的会话列表充当。
- 新增门控，账号没连上时整域不出现。
- 导轨角标显示「需要我处理」的数量，不显示未读数。未读数以原生 Teams 为准，MailAgent 不与它比对。这样初版担心的「双端未读数不同步」就不成立了。

**不合并统一收件箱的理由：** 邮件列表的语义是线程、主题、文件夹、标旗、归档；聊天的语义是连续消息流、已读水位、提及。两套语义硬合在一个列表里，两边都要让步。合并应该发生在「待我处理」这个层面，也就是「今日」页。

**二级栏：** 过滤项为待处理、@我、未读、单聊、群聊、频道、会议。搜索先查本地全文，本地没有时提供「到 Teams 服务端搜更早的」。只同步提及的会话，在行上标出来。

**主画布：**

- 虚拟滚动的消息流，上翻时按需取更早的历史。
- 引用块可点击跳转；提及高亮；表情回应显示；图片懒加载；系统事件折叠；编辑和删除有标记。
- 频道视图是帖子列表，回复可折叠。
- 底部输入框支持文本、@ 补全、引用回复。

**右侧 AI 栏（可折叠）：** 未读摘要、打开的待回项、建议的回复草稿、「交给 Agent」、「关联事项」、「盯这个群」。草稿只能插入输入框，不能自动发出。

**证据抽屉保留，但它不是另一个组件。** 同一个会话视图组件有两个宿主：标签页和侧边抽屉。抽屉从别的域（今日、事项、搜索）打开，定位到某条消息。

**边界：**

| 必须做扎实 | 不做，跳转原生 Teams |
|---|---|
| 离线阅读上下文和历史 | 音视频通话和入会（只打开入会链接） |
| 本地全文搜索，加服务端搜索补充 | 在线状态、「正在输入」 |
| 会议聊天、逐字稿与纪要 | 自适应卡片的交互（只渲染静态摘要） |
| AI 摘要与拟稿 | 投票、表单、Loop 组件、应用和机器人交互 |
| 发文本回复，带提及和引用 | 建团队、建频道、成员管理 |
| 派 Agent 盯某个群 | 定时消息、视频片段 |
| 「我在手机上回了」之后待办自动消掉 | 富文本工具栏的完整对等 |
| 每条消息都能在原生 Teams 里打开 | 文件协同编辑 |

**两个需要明说的产品约定：**

- **时效是准实时，不是实时。** 前台 10 到 30 秒的延迟要在界面上诚实表达，不做「正在输入」这类会让人误以为是实时的元素。
- **在 MailAgent 里读会话，默认不回写 Teams 的已读状态。** 回写会让对方看到已读回执，也会让原生客户端的未读消失。提供显式的「标为已读」动作，自动回写做成可选项。「待拍板」。

### 问题 6：外发链路与防注入

**裁决：照搬邮件的双重守卫，并利用 Teams 有幂等键这一点，把「结果未知」做成可以自动对账。**

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> proposed: Agent 提议，或用户写完
  proposed --> queued: 用户批准（签名、哈希、一次性键全部通过）
  proposed --> discarded
  queued --> cancelled: 撤销窗口内撤回
  queued --> sending: 到点认领
  sending --> sent: 服务端返回消息 ID
  sending --> failed: 明确失败
  sending --> unknown: 超时或进程被杀
  unknown --> sent: 在会话尾部找到相同的 client_message_id
  unknown --> failed: 确认不存在
```

```sql
CREATE TABLE teams_outbound (
  outbound_id        TEXT PRIMARY KEY,
  client_message_id  TEXT NOT NULL UNIQUE,     -- 服务端生成，贯穿所有重试
  conversation_id    TEXT NOT NULL,            -- 提议时钉死，之后不可改
  reply_root_id      INTEGER,
  quoted_message_id  INTEGER,
  body_markdown      TEXT NOT NULL,
  mentions_json      TEXT NOT NULL DEFAULT '[]',
  origin             TEXT NOT NULL CHECK (origin IN ('user','agent')),
  origin_run_id      TEXT,
  read_sources_json  TEXT,                     -- 这次运行读过哪些会话
  content_hash       TEXT,
  approved_at_ms     INTEGER,
  send_at_ms         INTEGER,
  status             TEXT NOT NULL CHECK (status IN
    ('draft','proposed','queued','sending','sent','unknown','failed','cancelled','discarded')),
  server_message_id  INTEGER,
  error_code         TEXT,
  error_message      TEXT,
  created_at_ms      INTEGER NOT NULL,
  updated_at_ms      INTEGER NOT NULL
);
```

**状态机的要点：**

- **幂等键由服务端在提议时生成并落库**，作为 chatsvc 的 `clientmessageid` 发出，贯穿所有重试。模型和上游代码都不生成它。
- **「结果未知」不盲目重发。** 邮件遇到这种情况只能标失败让用户自己确认，因为 SMTP 没有去重键。Teams 可以拿 `client_message_id` 去会话尾部找：找到就是已发，确认不存在才允许重发。服务端是否也按这个键去重，「待确认」（M0 探针，在自己的备忘会话里测）。
- **认领和撤回都是 `WHERE status='queued'` 的条件更新**，与 `email_scheduled_send` 相同，同一行只有一方能成功。
- **执行者是 `serve-api` 里的 worker**，挂在进程入口，不挂在应用生命周期钩子里（理由同 `cli/main.py:188-194`：测试进程不能替用户把消息发出去）。
- **进程启动时卡在 `sending` 的行转为 `unknown`**，走对账。
- **撤销窗口沿用邮件的设置。** 发出之后的「撤回」是删除消息，作为单独的显式动作。
- **用户在输入框里自己发的消息走同一条管线**，只是不出审批卡，点击发送就是批准。

**工具类别：**

| 工具 | 类别 | 可用场地 |
|---|---|---|
| `teams_search`、`teams_thread_read` 等（读本地库） | `read` | 所有场地；结果套不可信围栏 |
| `teams_reply_propose`（写一行 `proposed`） | `artifact`，按名字准入 | 无人值守与只提议的场地 |
| `teams_prepare_send` | `outbound` | 仅 `manual_chat`，永久没有授权键 |

这样「派 Agent 盯群」就成立了：Agent 在无人值守场地里只能提议草稿，草稿出现在会话的待批准区，由人批准后发出。飞书场地发不了 Teams 消息。

**安全地板，全部是结构性的，不依赖提示词：**

1. **目标钉死。** `conversation_id`、根帖 ID、引用 ID 在提议时确定，之后模型改不了，用户在卡片上也改不了。要换目标就重新提议。
2. **内容哈希覆盖所有发出去的内容**：目标、正文、提及列表、附件摘要。批准后任何改动都会让哈希不匹配。规范化格式单独设版本号，两端同步升级。
3. **审批卡完整展示。** 正文不截断、不折叠。同时显示会话名、类型、成员数、是否含外部成员、提及解析后的人名。
4. **跨会话转述提示。** 草稿的目标会话不在本次运行读过的会话之内时，卡片上列出内容来源并给出警示。这是「从 A 群读到的内容被发进 B 群」的防线。
5. **提及约束。** Agent 起草的消息不允许 @所有人、@频道、@团队；提及目标必须是目标会话的成员，由服务端对照成员表校验；数量有上限。
6. **链接标注。** 正文里出现的、不在用户自己输入中的链接高亮显示，防止经 URL 参数带出数据。
7. **附件只能来自暂存区**，用 `stage_id` 引用，沿用 `compose_staging`。Agent 不能引用任意本地路径。桥的上传根只指向暂存目录。第一版无人值守的提议不允许带附件。
8. **大受众二次确认。** 成员数超过阈值或含外部成员时，需要额外一次明确确认，并且永远不进入任何免卡通道。
9. **频率地板。** 每分钟和每会话的发送上限，以及重复内容拦截。
10. **第一版不做免卡。** 邮件有收件人白名单免卡和 `bypass` 模式，Teams 第一版两者都不做。

### 问题 7：同步频率、回填与风控

**原则：行为上看起来像多开了一个 Teams 网页标签，而不像爬虫。预算要低于一个正常活跃的原生客户端。** 下面的数字是起步值，M0 里先测原生网页客户端半小时的请求量，再定最终值。

**增量探测：**

上游每轮发 1 加 N 个请求，N 最多 30，并发 5，每个还会重试 3 次（`api/chatsvc-new-messages.js:185-306`）。改成每轮只发 1 个会话列表请求，只对「有变化且策略为全量」的会话再取正文。

| 场景 | 探测间隔 |
|---|---|
| 应用在前台且停在 Teams 域 | 15 秒 |
| 应用在前台其他域 | 30 秒 |
| 应用在后台 | 60 秒 |
| 系统空闲超过 10 分钟，或在用电池 | 5 分钟 |
| 睡眠 | 停止；唤醒后补一次 |

Trouter 推送（WebSocket）是更好的变更信号，上游没有实现。先用轮询，量出成本后再决定要不要做，不提前写。

**限速与退避（全部在桥里）：**

- 全局每秒 1 个请求，突发 5 个。回填通道每 5 秒 1 个。
- 并发上限 2，其中 1 个留给交互。
- 429 和 503 严格按 `Retry-After` 等待；没有这个头时指数退避加抖动，上限 15 分钟。上游目前读了这个头但同一次调用内的重试并不等它（`utils/http.js:27-41`）。
- 连续 3 次被限流，熔断 15 分钟，并在健康面板上提示「同步已降频」。
- 401 只刷新一次再重试。403 不触发任何鉴权动作。

**首次回填：**

| 会话类型 | 回填范围 |
|---|---|
| 会话列表 | 最近 200 个会话的元数据 |
| 单聊 | 90 天或 500 条，取较小者 |
| 小群（20 人以内） | 30 天或 300 条 |
| 会议聊天 | 日历前后 30 天内我接受或参加的会议 |
| 频道 | 只回填收藏或关注的，14 天的根帖及回复 |

更早的历史在用户上翻或 Agent 明确请求时按需取。首次回填总预算不超过 600 个请求，摊在 2 小时以上，每个会话的位置可以续传。

**默认同步策略：**

| 条件 | 策略 |
|---|---|
| 单聊 | 全量 |
| 置顶或收藏 | 全量 |
| 20 人以内的群，且 30 天内我发过言 | 全量 |
| 超过 20 人的群，或我没发过言 | 只同步提及 |
| 频道 | 默认只同步提及；关注的全量 |
| 已静音或隐藏 | 只同步元数据 |
| 忽略 | 只能由用户设置 |

**卫生习惯：**

- **请求头与登录时的浏览器保持一致。** 令牌是发给某个浏览器的，再从一个带着 Node 默认标识的客户端使用，本身就是异常信号。
- **人员信息懒解析。** 第一次见到某个 MRI 才解析，缓存 30 天。不枚举通讯录和组织架构。
- **服务端搜索只在用户或 Agent 明确发起时调用。**
- **带凭证的请求只发往固定的主机白名单。**
- **令牌不进日志，不进模型上下文，不进 `data/backups/`。**
- **提供一个「暂停 Teams 同步」的用户开关**，一键停掉所有 Teams 出网。这是用户控制项，不是灰度开关。

**需要正视的一点：** 这条路线用的是内部接口和一方客户端身份，不在微软的公开接口条款之内。登录记录在租户侧显示为正常的 Teams 网页客户端，但异常的调用量和模式可能被安全产品标出来。自用是一回事；随 `.dmg` 和 `.exe` 分发给别人，每个用户的公司政策都不一样，应当做成需要明确开启的功能，并写清楚它的工作方式。

**本地留存：** 本地库可能保留服务端按留存策略已经删除的消息。默认跟随服务端的删除，并提供本地保留期上限。「待拍板」。

### 问题 8：实施路线

见第 4 节。

---

## 3. 上游改造手术清单

### P0：不做就不能上线任何功能

| # | 问题 | 位置 | 做法 |
|---|---|---|---|
| 1 | 凭证存储（#95） | `auth/session-store.js:25-48`；`auth/crypto.js:15-18`；`auth/token-refresh-http.js:353→414` | 目录可注入，放到 `<userData>/teams/`。先写临时文件再改名。密钥改用系统钥匙串（Electron `safeStorage`），不再由主机名和用户名派生：现在的派生方式下，改主机名就等于被登出，而且能读到文件的人就能解开。解密后的会话缓存在内存里，现在每次取令牌都要读盘并跑一次 scrypt。 |
| 2 | 错误分类（#93） | `types/errors.js:102-103`；`server.js:186-206` | 403 改为 `FORBIDDEN`，不触发任何鉴权动作。只有令牌端点返回 `invalid_grant` 或 `interaction_required` 才转入「需要重新登录」。接口 401 只刷新一次再重试。新增 `THROTTLED`。 |
| 3 | HTTP 层 | `utils/http.js` | 重写。POST 和 PUT 默认不重试（现在会重试）；按 `Retry-After` 等待；按主机限速；三条优先级通道；熔断。 |
| 4 | 凭证外泄路径 | `api/transcript-api.js:150-152` | 逐字稿回退路径会带着 skypetoken 去请求消息里出现的链接，没有主机白名单。所有带凭证的请求加固定主机白名单。 |
| 5 | MRI 归一化（#97） | `api/chatsvc-messaging.js:197,230,292,328`；`chatsvc-activity.js:103`；`utils/parsers-virtual.js:28` | `from` 字段是 URL，取最后一段得到裸 MRI，不区分大小写比较。Python 入库时再算一遍，不依赖桥的结果。 |
| 6 | 原始体透传 | `api/chatsvc-messaging.js:276-335` | 读取接口原样返回 `content`、`properties`、`messagetype`、`version`、各时间字段、`clientmessageid`。被删除的消息不再跳过（现在第 284 行直接丢弃），返回墓碑。 |
| 7 | 主动续期（#101） | `auth/token-refresh.js:48-58`；`utils/auth-guards.js:22-65` | 现在没有后台定时器，消息类接口靠 401 才触发刷新。加一个续期调度：记录刷新令牌的签发时间，在 24 小时上限之前（约 20 小时）趁空闲主动走一次浏览器静默续期，覆盖包括 Graph 在内的所有资源。Graph 刷新遇到 `invalid_grant` 时先做一次核心续期再重试。 |
| 8 | 发送幂等 | `api/chatsvc-messaging.js:38-41,94-100`；`server.js:193` | `clientmessageid` 改为由调用方传入。删除「鉴权错误后重新调用整个工具」的路径。 |
| 9 | 日历字段 | `api/calendar-api.js:58-75` | 返回 `iCalUid`、`cleanGlobalObjectId`、`eventType`、系列主事件标识。不再过滤已取消的会议。 |
| 10 | 删除 | `server.js`、`cli/`、`events/`、`tools/`、`api/assignments`、`research/`、`auth/index.js` | MCP 层整体去掉。`auth/index.js` 导出了不存在的符号，一 import 就报错。 |

### P1：原生对话呈现需要

第 11 到 14 项在 Python 的归一化器里做，输入是 P0 第 6 项透传的原始体，不在上游的解析器里补。

| # | 问题 | 做法 |
|---|---|---|
| 11 | @提及（#86） | 解析正文里的提及标记和 `properties.mentions`（上游只在发送时写这个字段，从不读），产出类型、目标 MRI、显示文字。 |
| 12 | 图片、表情、文件（#99） | 内联图片转成附件行加占位文字；表情取 `alt`；读 `properties.files` 和卡片。纯图片消息的 `content_text` 是「[图片]」，不是空串。 |
| 13 | 引用回复（#103） | 先摘出引用块，得到被引消息 ID 和预览，从 `content_text` 里去掉。 |
| 14 | 系统消息（#80） | 按 `messagetype` 分类。成员变动、通话事件解析成结构化数据，`kind` 标 `system` 或 `call`，默认不进全文索引和模型输入。 |
| 15 | 编辑与删除（#105） | 上游按消息 ID 判断新旧，编辑后 ID 不变所以被过滤（`chatsvc-new-messages.js:269`）。改为按 `version` 做 upsert。增量用会话级的 `syncState`；如果它不带回被编辑的消息，退回到定期重拉活跃会话的尾部。「待确认」（M0 探针）。 |
| 16 | 活动流与频道回复（#82） | 活动流条目当作指针用，读 `properties.activity` 里的来源会话和来源消息 ID，再去取被引用的消息。上游只读 `content`，所以正文为空。全量策略的频道直接按会话做增量，不依赖全局探测。 |
| 17 | 引用回复的发送 | 上游没有实现，需要新写。 |
| 18 | 文件上传 | `graph-upload`、`chat-attachments`、`local-files` 保留。上游的分享方式是只读、需登录、不发邀请，路径校验先解析符号链接再判断白名单，没发现穿越问题。上传根只指向暂存目录。 |

---

## 4. 分阶段计划与排雷清单

### 4.1 阶段

**M0 排雷（约一周，产出是结论，代码可以丢）**

| 探针 | 回答什么问题 | 决定什么 |
|---|---|---|
| S1 | Electron 独立分区能否通过本租户的登录和多因素验证，并在 24 小时后静默续期 | 登录浏览器用 A 还是 B |
| S2 | 会话级 `syncState` 是否带回被编辑、被删除的消息和频道回复 | 增量同步的设计 |
| S3 | chatsvc 是否按 `clientmessageid` 去重（在自己的备忘会话里测） | 「结果未知」的对账策略 |
| S4 | Teams 日历接口的 `iCalUid` 与本地 `ical_uid` 是否逐字相等；有录制的会议能否取到逐字稿 | 日历关联的第二个键 |
| S5 | 原生网页客户端半小时的请求量 | 限速预算 |

**M1 桥、只读库、原生会话视图**

- 交付：fork 后的桥（P0 第 1 到 10 项）、`teams_store.db` 事实层的最终结构、`serve` 里的同步 worker、`/teams` 域的只读界面、本地全文搜索、MRI 到联系人的合人。
- 可验证的价值：断网也能在 MailAgent 里浏览和搜索 Teams 对话，每条消息能在原生 Teams 里打开。
- 这一阶段不做 AI，不做发送。

**M2 人工发送**

- 交付：`teams_outbound` 状态机、输入框（文本、提及、引用）、乐观显示与对账。
- 可验证的价值：在 MailAgent 里回复 Teams 消息。
- 先做人工发送，是为了在没有注入面的情况下把状态机验证清楚。

**M3 Agent 回路**

- 交付：读本地库的领域工具、`teams_reply_propose`、`teams_prepare_send` 与双重守卫、待回项与摘要层、「今日」页接入、会话与事项的绑定。
- 可验证的价值：Agent 读群聊上下文、拟稿、经批准后发出；我在手机上回复后，待回项自动消掉。

**M4 会议**

- 交付：`teams_meeting_link`、日历详情里的会议聊天入口、逐字稿入库并投影到资料库、会后事项提案。

**M5 铺开**

- 通讯录的往来密度和部门补全建议、日报周报、Teams 触发器（固定在 `untrusted_trigger` 场地）、附件上传、更多频道覆盖。

### 4.2 不要写的过渡代码

- 把自定义 stdio 连接器当作产品路径，以及对应的工具档位配置。
- `client.py` 里针对 msteams 的只读白名单，`LONG_SESSION_STDIO_CONNECTORS` 里的 msteams 条目。
- 基于 `StdioSessionPool` 的 `TeamsSyncWorker`。
- 消息表上的 `episode_id` 外键，以及用 `episode:<id>` 做的资源外部键。
- 只把逐字稿写成 Markdown 文件而不入结构化表。
- 独立于会话视图的证据抽屉组件。

### 4.3 最高风险

| # | 风险 | 应对 |
|---|---|---|
| 1 | **登录态的耐久性。** 刷新令牌 24 小时固定过期，静默续期一旦失效，用户每天都要重新登录，这个功能就不可用了。 | S1 探针；主动续期；续期失败经通知中心提示，不静默降级。 |
| 2 | **合规与可接受使用。** 用的是内部接口和一方客户端身份。存下来的刷新令牌能换出邮件和文件的 Graph 权限，价值很高。 | 密钥进系统钥匙串；令牌不进日志、模型上下文和备份；对外分发时做成需要明确开启的功能。 |
| 3 | **内部接口漂移。** 接口变了不会报错，只会悄悄少数据。 | fork 保持可对照上游；用上游的测试夹具做契约测试；每类接口一个健康探测，按能力降级而不是整体掉线。 |
| 4 | **提示词注入导致外发。** | 问题 6 的十条地板。 |
| 5 | **两端状态分叉。** 编辑、删除、已读状态。 | 按 `version` 做 upsert；S2 探针；待回项以消息为准并能自动消掉。 |
| 6 | **本机其他 Agent 能力读到凭证文件。** 有执行权限的 Agent 可以读应用数据目录。 | 钥匙串包一层密钥能挡住直接读文件；这是既有风险面，这里只是多了一个高价值目标。 |
| 7 | **跨库一致性。** `teams_store.db` 与 `sync_store.db` 之间没有跨库事务。 | 写回主库的投影（联系人密度、资源行）全部做成幂等并可重试；主库不改表。事项提案通道的 provider 白名单要加上 `msteams`，并提供本地存在性校验（参见 `resource_identity.py` 里对 mailagent 身份空间的处理）。 |
| 8 | **对外 MCP 的暴露面。** 仓内约定内部工具改动要同步对外 MCP 工具。 | Teams 读工具是否经对外 MCP 暴露，是一次数据出境决策，默认不暴露；写工具永不暴露。 |

### 4.4 需要拍板的事

1. 登录浏览器用哪种实现，由 S1 的结果决定。
2. Teams 能力是否随安装包对外分发，还是先只自用。
3. 在 MailAgent 里读会话是否回写 Teams 已读。建议默认不回写。
4. 本地保留期限。建议默认跟随服务端删除。
5. 新库的全文索引是否一开始就用双字方案。
