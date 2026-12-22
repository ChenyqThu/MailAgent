# 统一搜索接口契约

配套文档：[plan.md](plan.md)（目标、排序公式、验收编号），原型 `frontend/mockups/search/`。本文只写前后端之间的约定。

## 1. 总则

- 一次搜索由后端合并五类结果并排好序，前端不再各查各的、也不重新排序。
- 主搜索只含关键词结果。语义结果走单独接口，晚到，不改变主搜索的任何内容。
- 类型标识固定为 `mail`、`teams`、`matter`、`file`、`person`。
- 响应都用现有的 `SuccessEnvelope`，鉴权和其他只读路由一致。

## 2. `GET /api/search`

### 参数

| 参数 | 默认 | 说明 |
|---|---|---|
| `q` | 必填 | 原始输入，最长 500 字符。支持现有查询语法，外加第 4 节的自然说法 |
| `kinds` | 全部 | 逗号分隔。前端按已启用的功能传，未启用的类型不查 |
| `kind` | `all` | 当前看的类型：`all` 或某一类。只影响 `items`、`months`、`total`，不影响 `counts` 和 `best` |
| `include_weak` | `false` | 把只在附件内容里命中的邮件并入时间线 |
| `offset` / `limit` | 0 / 50 | 时间线分页，`limit` 最大 200 |
| `tz` | 服务器本地时区 | IANA 时区名，用于解释「上周」和按月分组 |
| `snapshot` | 空 | 上一页返回的快照号，见第 5 节 |

### 返回

```jsonc
{
  "query": {
    "terms": ["报价"],                 // 去掉条件后的搜索词，用于高亮正文预览
    "conditions": [                    // 按出现顺序
      { "raw": "9月", "field": "date", "since": "2026-09-01", "until": "2026-09-30" },
      { "raw": "from:lucien", "field": "from", "value": "lucien" },
      { "raw": "有附件", "field": "has_attachment" }
    ],
    "sort": "default",                 // default | date | oldest
    "warnings": []                     // 沿用现有 parse_warnings 编码
  },
  "counts": { "all": 48, "mail": 42, "teams": 3, "matter": 1, "file": 2, "person": 0, "weak": 5 },
  "failed": [],                        // 查询出错的类型；其他类型照常返回
  "best": [Item],                      // 0 到 3 条
  "months": [{ "month": "2026-12", "count": 11 }],
  "items": [Item],
  "offset": 0,
  "total": 48,                         // 当前 kind 的时间线条数，等于 months 的 count 之和
  "snapshot": "b1f0…",
  "took_ms": 31
}
```

- 排除条件的 `field` 带 `-` 前缀，如 `-from`。用 `OR` 连接的一组条件合成一条，`field` 为 `or`，只有 `raw`。
- `counts.all` = 时间线条数加联系人数，不含 `weak`（`include_weak=true` 时含）。
- `months` 只列有结果的月份，顺序和 `items` 一致：默认和 `sort:date` 从新到旧，`sort:oldest` 从旧到新。前端用它计算每个月的起始行，所以必须和 `items` 严格对应。
- 联系人没有日期，不进时间线。`kind=person` 时 `items` 是联系人，`months` 为空，`total` 是联系人数。
- 所有结果都只命中附件内容时，直接当普通结果返回，`weak` 为 0。
- 用户手写 `sort:`，或者 `counts.all` 少于 8 时，`best` 为空。例外：联系人姓名命中时始终放进 `best`；命中超过 3 人时只放往来最多的一位。
- 时间线里保留已进 `best` 的条目，前端按 `id` 判断并变淡。

### Item

```jsonc
{
  "id": "mail:123",                    // 类型加主键，全局唯一，用作行的身份
  "kind": "mail",
  "who": "许嘉宁",                      // 发件人、消息发送人、事项负责人、文件所在文件夹、联系人姓名
  "who_hit": false,                    // 人名命中了搜索词
  "title": [{ "t": "第二轮" }, { "t": "报价", "hit": true }],
  "snippet": [{ "t": "…A 方案" }, { "t": "报价", "hit": true }],  // 标题已全部命中时为 []
  "matched": "title",                  // name | title | who | filename | body | attachment
  "date": "2026-12-17T18:03:00-08:00", // 联系人为 null
  "ref": { }                           // 打开它所需的字段，见下表
}
```

标题和片段是分好段的纯文本，不含任何标记，前端直接按文本渲染。

| 类型 | `ref` | 其他字段 |
|---|---|---|
| `mail` | `internal_id`、`mailbox` | `thread`：会话里命中的邮件，2 封及以上才有，最多 20 封，每封 `{internal_id, who, date, snippet}`；`thread_count`；`filename`：附件名或附件内容命中时的附件名 |
| `teams` | `conversation_id`、`message_id`、`thread_root_id`、`chat_type` | `chat_title`：对话名，一对一时为空；`day_count`：同一对话同一天命中的消息数 |
| `matter` | `public_id` | `status` |
| `file` | `file_id` | `ext`、`folder` |
| `person` | `contact_id` | `email`、`org` |

聊天没有标题，`title` 放命中的那句话，`snippet` 为 `[]`。

## 3. `GET /api/search/similar`

参数 `q`、`kinds`、`tz`、`limit`（默认 20，最大 50）。返回：

```jsonc
{ "available": true, "items": [Item], "has_more": false }
```

- 按语义相似度从高到低。只有邮件和文件有语义索引。
- 去掉主搜索里已经命中的邮件，以及和它们同一会话的邮件。
- 必须满足 `q` 里的全部条件和排除词（验收 Q5）。`snippet` 取正文开头，`matched` 为 `body`。
- 模型没有下载或索引为空时，`available` 为 `false`，`items` 为空，状态码仍是 200。

## 4. 自然说法

解析成与 `after:`、`before:`、`from:`、`has:attachment` 相同的条件，中英文都支持：

- 日期：今天、昨天、前天、本周、这周、上周、本月、这个月、上个月、今年、去年、最近 N 天、N 月、N 月 N 日、YYYY 年、YYYY 年 N 月；today、yesterday、this week、last week、this month、last month、last N days。
- 一周从周一开始。「N 月」取最近一个已经开始的那个月。
- 来自某人：`来自张三`，后面跟空格或结尾。
- 有附件、带附件。

约束：

- 引号里的内容不解析。`#6月` 这类带前缀的写法不解析。
- 只有整段输入都是条件时，按条件列出结果，不要求有搜索词。
- 识别出的说法从搜索词里移除，`raw` 是原文，前端移除条件时按 `raw` 从输入里删掉一处。
- 已有的查询语法和它的含义不变。自然说法只在这两个接口里生效，`/api/email/search`、命令行和 MCP 不变。

## 5. 分页与快照

同一次搜索的排序结果在后端内存里保留 60 秒，最多 8 份。翻页带上 `snapshot`：

- 还在：直接切片，不重新检索。
- 已过期，或者这一页里有内容已被删除：重新检索，返回新的 `snapshot`。前端发现快照号变了，就丢掉已加载的其他页。

## 6. 条件对各类型的作用

| 条件 | 邮件 | Teams | 事项 | 文件 | 联系人 |
|---|---|---|---|---|---|
| 搜索词、排除词 | 是 | 是 | 是 | 是 | 是 |
| 日期 | 收件时间 | 发送时间 | 最近更新 | 修改时间 | 有任何条件时不返回联系人 |
| `from:` | 发件人 | 发送人 | 不返回 | 不返回 | |
| 其他邮件字段（`in:`、`subject:`、`has:attachment` 等） | 是 | 不返回 | 不返回 | 不返回 | |

## 7. 合并规则

- 邮件：同一会话合并成一行，用得分最高的那封代表，日期用命中邮件里最新的一封。`thread_id` 不同时，去掉回复和转发前缀后标题相同、参与人有重叠、相隔不超过 30 天的也合并。
- Teams：同一对话、同一天的消息合并成一行。
- 合并只发生在这两个接口里。命令行、MCP 和 AI 助手仍拿到单封邮件。

## 8. 错误与取消

- `q` 为空、`kinds` 里有未知类型、时区无效返回 400，`kind` 无效返回 422，由前端避免发出。
- 没有本机令牌的远程请求不返回文件，和资料库接口的权限一致，不算查询失败。
- 某一类查询失败时进 `failed`，其余照常返回。全部失败才返回错误。
- 客户端断开后，后端中断正在执行的查询。前端在输入变化时取消上一次请求。

## 9. 前端命令入口

- 输入以 `/` 开头进入命令模式。中文输入法会把这个键打成 `、` 或 `／`，三种写法等价。
- 普通搜索时，只有命令名以输入内容开头，才在列表最上面带出一条，而且只带出打开和新建类命令（写邮件、新建事项、新标签页、前往某处）。带出的命令默认选中、回车就执行，归档、重启这类会改动东西的命令只在命令模式里出现。
- 刚打开时，输入框占位文字和「命令」小节说明 `/` 的用法，并给三个例子。
