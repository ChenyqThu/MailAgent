---
title: "搜索 DSL（Python 单核规格）"
description: "Search Query DSL v1：字段过滤器、列级 FTS、附件与文件名检索、否定/OR、CJK trigram/2-gram 路由与单核行为夹具。"
---

MailAgent 的搜索已收敛为单一 Python 引擎（[`src/repository/search_query.py`](https://github.com/ChenyqThu/MailAgent/blob/main/src/repository/search_query.py) + `src/repository/email_repository.py`）—— 一个 query 字符串同时承载全文检索 + 字段过滤 + 逻辑组合。桌面搜索经本机 `serve-api`（`GET /api/search`）打到同一核，CLI `mailagent email search` 与 chat 工具 `email_search_fulltext` 共享完全一致的查询语义。

```
from:alice subject:周报 is:unread after:2026-06-01 has:attachment -from:noreply 产品评审
```

:::tip[一份语法，所有入口共享]
DSL 在 query 字符串内部解析，**入口签名零变更**：`EmailRepository.search_email_bodies(query)`、serve-api `GET /api/email/search?q=`、CLI `mailagent email search` 与 chat 工具 `email_search_fulltext` 全部自动复用同一解析与编译链路。
:::

## 语法元素

### 字段过滤器与排序指令

| 字段 | 别名 | 编译目标 | 匹配 / 行为 |
|---|---|---|---|
| `from:` | — | `sender` / `sender_name` | `(sender LIKE '%v%' OR sender_name LIKE '%v%')` |
| `to:` | — | `to_addr` | `LIKE '%v%'` |
| `cc:` | — | `cc_addr` | `LIKE '%v%'` |
| `subject:` | — | `subject` | `LIKE '%v%'`（substring，不走 FTS）|
| `mailbox:` | `in:` | `mailbox` | `LIKE`；英文别名先映射 `inbox`→收件箱 / `sent`→发件箱 / `archive`→存档 / `drafts`→草稿箱 |
| `after:` | `since:` | `date_received` | `datetime(date_received) >= datetime(v_utc)` |
| `before:` | `until:` | `date_received` | `< datetime(次日 0 点)`（date-only 时**当天含**）|
| `date:` | `on:` | `date_received` | 当天范围（after+before 组合）|
| `newer_than:` | — | `date_received` | 相对 now：`Nd/Nw/Nm/Ny`（m=30d, y=365d），`>= now - N` |
| `older_than:` | — | `date_received` | `< now - N` |
| `is:` | — | 布尔列 | `read`/`unread`/`flagged`/`unflagged`/`pinned`/`important` |
| `has:` | — | 附件存在性 | `attachment` → 存在非内联附件（`COALESCE(is_inline, 0) = 0`） |
| `filename:` | — | 非内联附件文件名 | plain `LIKE '%v%'`（不进 trigram 家族，不受 `SEARCH_TRIGRAM_ENABLED` 影响，支持 `<3` 字符短值如 `filename:v2`） |
| `attachment:` | — | 附件正文与文件名 | 过滤谓词：`SEARCH_TRIGRAM_ENABLED=true` 时 ≥3 字符走 `email_attachment_fts_trigram MATCH`、2 字 CJK/短拉丁走 trigram LIKE（纯 2 字 CJK 就绪后优先 `email_attachment_fts_cjk2`）、1 字 CJK 拦截并记 `cjk_too_short` warning；关闭时回落 `email_attachment_fts` |
| `priority:` | — | `ai_priority` | 别名映射后 LIKE：`urgent`/紧急、`important`/重要、`normal`/一般、`low`/低 |
| `sort:` | — | 排序覆盖 | `relevance` \| `date`（别名 `newest`）\| `oldest`（非过滤谓词；首个有效值生效，非法值记 `unknown_value:sort:<v>`） |
| `body:` | — | `email_body_fts.body_markdown` | 主表列级 FTS5（中文值在 `SEARCH_TRIGRAM_ENABLED=true` 下走 trigram 同名列子查询） |
| `subject~:` | — | `email_body_fts.subject` | 主表列级 FTS5；与 `subject:` LIKE 并存 |
| `sender~:` | — | `email_body_fts.sender` | 主表列级 FTS5；与 `from:` LIKE 并存 |
| `to~:` / `cc~:` | — | `email_recipient_fts` | 并行收件人表 `to_addr` / `cc_addr` FTS5 token 匹配（按 `@`/`.` 切分，参与 bm25） |
| `from~:` | — | `email_recipient_fts.sender_name` | 并行收件人表显示名 FTS5 token 匹配 |

通用规则：

- 字段名**大小写不敏感**（`From:` = `from:`）；值保持原样（LIKE 本身 ASCII 大小写不敏感）。
- 值含空格 → 引号：`from:"Zhang San"`、`subject:"weekly report"`。
- **冒号后空格容错**：孤立 `field:`（冒号后为空）后紧跟非字段、非 `OR` 的 token 时自动合并（如 `from: echo` → `from:echo`、`from: "Zhang San"` → `from:"Zhang San"`）；否则记 `empty_value:<field>` warning 并丢弃。
- **未知字段名**（`foo:bar`）→ 整个 token 降级为普通文本词（双引号转义进 MATCH，宽容不报错）。
- `is:` / `has:` 的未知值 → 丢弃 + warning。

:::caution[中文字面量值]
`mailbox:` / `priority:` 的 DB 实际值是中文（且 `ai_priority` 带 emoji 前缀如 `🔴 紧急`）。英文别名（`inbox` / `urgent`）会被映射成中文后 LIKE；**即便英文环境，直接传中文值（`mailbox:收件箱`）也始终有效**。shell 里中文值注意 UTF-8 编码。
:::

### 文本词 / 短语（全文检索）

- 裸词 → 正文 FTS5 `email_body_fts`（`body_markdown` + `subject` + `sender`）与附件融合检索（`email_attachment_fts` / `email_attachment_fts_trigram`），多词 **AND**。
- `to:`/`cc:` 是 substring `LIKE`，不参与 bm25；`to~:`/`cc~:`/`from~:` 走独立 `email_recipient_fts` 表的 FTS5 token 匹配。裸词默认不查收件人表以保证存量召回语义稳定。
- `"exact phrase"` → FTS5 短语 query（原样带引号进 MATCH）。
- 含 FTS5 特殊字符（`* ( ) : . @ -` 等）的文本 token → **双引号包裹转义**后进 MATCH，避免被误解析为语法。

### 否定 `-`

- token **开头**的 `-` 表否定：`-报告`、`-from:noreply`、`-is:read`、`-"weekly report"`、`-attachment:报价`、`-filename:draft`。
- token 中间的 `-` 不是否定（`e-mail`、`2026-06-01` 正常）。
- 否定字段 → `NOT (谓词)`；否定文本词 → `internal_id NOT IN (SELECT rowid FROM email_body_fts WHERE … MATCH :neg)`。
- 纯否定（只有负词无正词）也支持 —— 主查询退化为 metadata 扫描 + `NOT IN`。

### 逻辑组合

- 相邻 token = **隐式 AND**。
- 大写 `OR`（必须全大写、孤立 token）结合左右相邻各一个 unit：
  - 两侧均字段 → `(p1 OR p2)`；链式 `a OR b OR c` 合并为一组。
  - 两侧均文本 → FTS `(e1) OR (e2)`（`SEARCH_TRIGRAM_ENABLED=true` 时，含中文成员的正向 OR 组同时查 trigram 和 unicode 索引，避免中文子串漏召回）。
  - **跨类 OR**（一侧字段一侧文本）→ 降级为 AND + warning（v1 不支持）。
- 括号分组 v1 不支持（出现的 `(` `)` 按文本 token 转义处理）。
- 否定 unit 不参与 OR（`-a OR b` → `-a AND b` + warning）；`sort:` / `attachment:` 也不参与 OR 组。

### raw 逃生门

`mode='raw'`（CLI `--raw` / API `raw=true`）→ **跳过全部语法解析**，query 原样下放 `email_body_fts` MATCH。高级 FTS5 语法（`NEAR(a,b,5)` / 原生列过滤）走这里。

## 中文检索：Trigram + 2-gram + 混合语义

- **≥3 字中文或中英连续混合词**（`SEARCH_TRIGRAM_ENABLED=true`，默认开启）：走 `email_body_fts_trigram` / `email_attachment_fts_trigram` `MATCH`，整词及内部子串都能命中（如 `研发项目deadline汇报`）。
- **2 字中文**：DB v75 起优先走 2-gram 倒排表 `email_body_fts_cjk2` / `email_attachment_fts_cjk2`（后台回填 `sync_state['cjk2_backfill_done']='1'` 后启用），回填未完成前自动回退 `trigram LIKE`；1 字纯中文会拦截并记 `cjk_too_short` warning。
- **英文 ≥3 字符**（`SEARCH_LATIN_TRIGRAM_ENABLED=true`，默认开启）：保留 `unicode61` porter stemming 的同时并入 trigram 子串 lane，修复连写文本漏召回。
- **轻量语义混合召回**：桌面与部分长自然语言查询在本地 `semantic_index.db` 模型就绪时可与关键词结果融合；本地未下载模型时零阻塞、自动保持纯 FTS。

## 统一搜索接口

`GET /api/search` 一次查询邮件、Teams、事项、资料库文件和联系人，沿用同一套语法。

- **自然说法**：只有统一搜索会把「今天」「上周」「最近 7 天」「9月」「2026年9月」「last week」「来自张三」「有附件」换成对应条件。一周从周一开始，引号里的内容不解析，识别出的条件在 `query.conditions` 里返回。
- **条件的范围**：日期、否定词和发件人条件对其他类型同样生效，没有发件人的类型在写了 `from:` 时不返回。邮箱、附件、已读状态等条件只对邮件有意义，写了就只返回邮件。
- **合并**：同一会话的邮件合成一行，Teams 同一对话同一天的消息合成一行。
- **只在附件内容里命中的邮件**默认不列出，数量在 `counts.weak`，加 `include_weak=true` 并入。
- **翻页**：带上一页返回的 `snapshot`。快照保留 60 秒，过期后重新检索并返回新的快照号。
- **文件**只对带本机令牌的请求返回，与资料库接口一致。

`GET /api/search/similar` 按语义相似度补充上面没有命中的邮件和文件；本机没有下载语义模型时返回 `available: false`。

## 解析流程

1. `mode='raw'` → 直通。
2. tokenize：按空白切分，**引号内空白不切**；未闭合引号 → 该引号当普通字符 + `unclosed_quote` warning。
3. 容错合并：孤立 `field:` 与紧邻的下一个非字段、非 `OR` token 合并。
4. 逐 token 分类：`OR` / `sort:` / `attachment:` / 否定 / 字段匹配（`^([A-Za-z_]+~?):(.*)$`）/ 短语 / 文本词。
5. OR 结合，产出 `ParsedSearchQuery`（含 `fts_terms`、`fts_or_groups`、`neg_fts_terms`、`filters`、`or_filter_groups`、`neg_filters`、`attachment_terms`、`neg_attachment_terms`、`sort`、`warnings`）。
6. 不含任何字段、否定或 OR 时设置 `is_plain_passthrough=True`，此时手写的 FTS5 语法原样生效。

## SQL 编译与排序

- **有正向文本词**：按综合分排序（外部 `rank = -综合分`，数值越小越相关）。综合分 = 命中位置的基础分 × 时间系数，全文分值只在同档内微调，不到 0.1。
  - 基础分：所有词都在标题 1.0，发件人姓名或地址 0.9，附件文件名 0.7，正文 0.6，只在附件内容里 0.4。多个词命中不同位置时，按最靠后的那个词算。
  - 时间系数 = 0.5 + 0.5 × 0.5^(天数 ÷ 90)。查询里写了年份、日期条件，或传了 `since`/`until` 时不按时间衰减。
  - 可用 `sort:date`/`sort:newest` 或 `sort:oldest` 改为只按时间排序。`mode='raw'` 仍按 bm25 排序。
- **命中片段**：取第一处命中附近的纯文本，中英文和附件规则相同，命中处用 `<mark>` 标出。
- **纯过滤（无正向文本词）**：`FROM email_metadata m WHERE <filters>`，snippet 为空串、rank 为 `0.0`，默认 `ORDER BY datetime(date_received) DESC`（支持 `sort:oldest`）。
- **日期归一**：一律 `datetime(m.date_received) >= datetime(:v)` 让 SQLite 解析混合时区偏移并归一 UTC；date-only 值按本地时区解释，`before:` 取次日 0 点实现「当天含」。

## 返回元数据、覆盖度与警告

- 命中附加字段：`source: 'body' | 'attachment'` 与 `filename: string | null`（区分正文命中与附件命中）。
- 自我收敛信号：`total_matches`（本次命中条数 `<= limit`）与 `has_more`（基于 `limit + 1` 探针）；可选 `parse_warnings: string[]`。
- 覆盖度信号：`coverage` 与 `effective_filters`（主键与 `_docsize` 点查，250ms 预算兜底），用于区分元数据命中邮件中 `body_missing`（无正文行）与 `body_unsearchable`（有正文但未入 FTS 索引）；OR、否定及附件条件报 `scope: 'unknown'`。
- parser **永不抛异常** —— 任何畸形输入最坏退化为文本搜索。

## 回归行为夹具

唯一行为夹具是 [`tests/fixtures/search_query_behavior.json`](https://github.com/ChenyqThu/MailAgent/blob/main/tests/fixtures/search_query_behavior.json)，由 [`tests/repository/test_search_query_behavior.py`](https://github.com/ChenyqThu/MailAgent/blob/main/tests/repository/test_search_query_behavior.py) 在内存 SQLite 上逐用例校验（覆盖字段、别名、空格合并、否定、OR 降级、`attachment:`/`filename:`、`sort:`、列级 FTS、收件人 FTS、CJK trigram 及结构化参数 merge）。

## 如何扩展语法

1. **改契约与夹具**：在 [`tests/fixtures/search_query_behavior.json`](https://github.com/ChenyqThu/MailAgent/blob/main/tests/fixtures/search_query_behavior.json) 增加正例、边界与降级用例。
2. **更新单核实现**：修改 [`src/repository/search_query.py`](https://github.com/ChenyqThu/MailAgent/blob/main/src/repository/search_query.py) 与 `src/repository/` 编译/执行路径。
3. **跑回归与契约测试**：运行 `./venv/bin/python -m pytest tests/repository/test_search_query_behavior.py tests/repository/ -q` 确认全绿。

## 示例

| Query | 语义 |
|---|---|
| `from:alice 报告` | 发件人含 alice 且全文匹配「报告」 |
| `from:alice OR from:bob is:unread` | (alice 或 bob 发的) 且未读 |
| `subject:"weekly report" -from:noreply` | 主题含短语且发件人不含 noreply |
| `产品评审 has:attachment newer_than:7d` | 近 7 天带附件的「产品评审」相关邮件 |
| `in:收件箱 is:flagged priority:urgent` | 收件箱中旗标且 AI 判定紧急（纯过滤，按日期倒序）|
| `attachment:合同 sort:oldest` | 附件正文或文件名含「合同」，按时间正序 |
| `filename:roadmap is:unread` | 未读且非内联附件文件名含 `roadmap` |
| `to~:bob subject~:Redis` | 收件人 token 含 bob 且主题 FTS 含 Redis |

## v1 明确不做

括号分组、跨类 OR。

---

## 深入了解

- [命令组参考](/agent/commands/) §`email search`
- [JSON Schema 契约](/agent/json-schema/)（`email-search.schema.json`：hit 含 `snippet` / `rank`）
