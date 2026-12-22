"""Canonical Matter domain vocabulary and pure validation helpers."""

from __future__ import annotations

from enum import StrEnum
import re
from typing import Any, Iterable, Mapping, Sequence, TypeAlias
from urllib.parse import urlsplit
import uuid


class MatterStatus(StrEnum):
    INBOX = "inbox"
    PLANNED = "planned"
    ACTIVE = "active"
    WAITING = "waiting"
    BLOCKED = "blocked"
    MONITORING = "monitoring"
    DONE = "done"
    CANCELED = "canceled"


class MatterBuiltin(StrEnum):
    """应用自带的事项。它是任务的落脚处，不算「一个事项」：清单、统计和提醒都不列它。"""

    INBOX = "inbox"


class MatterHealth(StrEnum):
    UNKNOWN = "unknown"
    ON_TRACK = "on_track"
    AT_RISK = "at_risk"
    OFF_TRACK = "off_track"


class MatterPriority(StrEnum):
    P0 = "p0"
    P1 = "p1"
    P2 = "p2"
    P3 = "p3"


class MatterItemKind(StrEnum):
    ACTION = "action"
    MILESTONE = "milestone"
    DECISION = "decision"
    BLOCKER = "blocker"
    QUESTION = "question"
    NOTE = "note"


class MatterItemStatus(StrEnum):
    OPEN = "open"
    IN_PROGRESS = "in_progress"
    WAITING = "waiting"
    BLOCKED = "blocked"
    DONE = "done"
    CANCELED = "canceled"


class MatterItemDispatchState(StrEnum):
    """行动项派发（`matter_item_dispatch` 行）的**执行契约**状态（task 08-25 批次 3）。

    🔴 与 `MatterItemStatus` 是两回事，有意不合成一列：后者是**业务语义标签**（owner 看的
    「待办 / 进行中 / 等人 / 已完成」，可宽松、可回跳），前者是**执行态**，只能由服务端 CAS
    推进、不接受 agent 自述。合成一列的教训写在调研档案 07 §8b：agent 忘改状态 = 那件事
    静默永久卡死，而没有任何人看得出来。

    🔴 终态判据不是这里的值，而是行上的 `ended_at IS NOT NULL`（done / failed / canceled
    三态写它）。partial unique 只拦活跃行 ⇒ 终态之后同一条行动项可以再派，历史逐行留下。
    """

    #: 已派发、等 worker 认领。
    QUEUED = "queued"
    #: worker 已认领，headless run 进行中。
    RUNNING = "running"
    #: run 以「缺信息」收尾，问题落在行上等 owner 回答（**不是** mid-run 暂停 —— 审批 stash
    #: 是 gateway 进程内存，重启即丢；「等人」必须是持久态）。
    AWAITING_INPUT = "awaiting_input"
    #: 交付已落成提案（`matter_update`），等 owner 评审。
    PROPOSED = "proposed"
    #: 提案被采纳（autonomous 档自动采纳同样落这里）。
    DONE = "done"
    #: run 失败 / 未交付 / 孤儿收敛。
    FAILED = "failed"
    #: owner 主动取消，或提案被驳回。
    CANCELED = "canceled"


class MatterItemExecProfile(StrEnum):
    """per-**行动项**的执行档（不是 per-agent —— 同一个 agent 在不同行动项可以不同档）。

    `propose_only`：交付落提案，owner 采纳才动数据。`autonomous`：交付后自动采纳，可撤销。
    没选过档的行动项派发时用哪一档，由设置里的自主档位决定（`dispatch_item`）。

    🔴 `edit_with_approval` 在词表里但**不上 UI**（v1）：提案制引擎里它与 `propose_only`
    行为暂无差异，摆出来就是一个假选项。词表留着是因为它是跨批契约（B4 动态审批分级要用），
    真上 UI 的那一批负责让它有真实差异。
    """

    PROPOSE_ONLY = "propose_only"
    EDIT_WITH_APPROVAL = "edit_with_approval"
    AUTONOMOUS = "autonomous"


class MatterStakeholderTier(StrEnum):
    """干系人在**这件事**里的重要度（v60）。

    只有两档，有意的：三档以上会让 owner 每次都要想「这算重要还是一般」，而这个字段
    唯一的消费点是「非核心默认折叠」—— 折叠只需要一条线。

    🔴 与 `sort_order` 是**两个独立维度**：tier 决定分到哪一组，`sort_order` 决定组内
    先后。合成一个「优先级数字」会让「把人从核心拖到非核心」和「在核心组里往上挪一位」
    变成同一个操作。

    🔴 这是**在这件事里**的重要度，不是人的全局属性 —— 同一个人在别的事项里可能是路人，
    所以它长在 `matter_stakeholder` 而不是通讯录 `contact`。
    """

    CORE = "core"
    NORMAL = "normal"


class MatterResourceKind(StrEnum):
    EMAIL = "email"
    THREAD = "thread"
    EVENT = "event"
    DOC = "doc"
    FILE = "file"
    URL = "url"


class MatterRelationType(StrEnum):
    RELATED_TO = "related_to"
    DEPENDS_ON = "depends_on"
    BLOCKS = "blocks"
    FOLLOW_UP_OF = "follow_up_of"
    SUPERSEDES = "supersedes"


class MatterAttentionKind(StrEnum):
    WAIT_OVERDUE = "wait_overdue"
    ACTION_OVERDUE = "action_overdue"
    DEADLINE_NEAR = "deadline_near"
    HEALTH_DOWN = "health_down"
    NEEDS_REVIEW = "needs_review"
    RUN_FAILED = "run_failed"
    CONTEXT_GAP = "context_gap"


class MatterAttentionState(StrEnum):
    OPEN = "open"
    RESOLVED = "resolved"
    SNOOZED = "snoozed"
    DISMISSED = "dismissed"


class MatterAttentionSeverity(StrEnum):
    INFO = "info"
    WARN = "warn"
    CRITICAL = "critical"


class MatterProgressKind(StrEnum):
    """curated 进展条目的叙事类型（task 08-25）。

    🔴 与 `MatterItemKind` 的 `milestone` / `decision` 是**两回事**，同名不同物：
    item 是**工作对象**（可勾、可改状态、可指派），progress 是**叙事节点**（发生过的一件事，
    写给未来读者看）。一个重要决议可以既是 item 也值一条 progress —— 别互相复制。

    图标 / 色调是**表现层词汇，只活在 TS**（`matterVocab.ts`）；Python 一个字都不存样式。
    """

    #: 目标设定 / 修订。
    GOAL = "goal"
    #: 里程碑达成。
    MILESTONE = "milestone"
    #: 关键进展（默认档：回邮 / 推进 / 交付）。
    PROGRESS = "progress"
    #: 关键信号 / 风险。
    SIGNAL = "signal"
    #: 决议确定。
    DECISION = "decision"


class MatterChangeKind(StrEnum):
    FACT = "fact"
    INFERENCE = "inference"
    FIELD = "field"
    ACTION = "action"
    RESOURCE = "resource"
    #: 跟进 run 提案里的「记一条进展」（task 08-25）。跟进 run 拿不到进展写工具（红线），
    #: 它对进展的维护**只有**提案这一条通道，owner 接受时才落成 `matter_progress` 行。
    PROGRESS = "progress"


class MatterRunStatus(StrEnum):
    OK = "ok"
    NOOP = "noop"
    WARN = "warn"
    FAIL = "fail"


class MatterRunTrigger(StrEnum):
    MANUAL = "manual"
    SCHEDULE = "schedule"
    EVENT = "event"
    CONDITION = "condition"


class MatterTagColor(StrEnum):
    """标签色，取值是既有主题 token 名 —— 不新增颜色（P6-B D4）。"""

    ACCENT = "--c-accent"
    INFO = "--c-info"
    OK = "--c-ok"
    WARN = "--c-warn"
    CRIT = "--c-crit"
    AI = "--c-ai"


class MatterTagShape(StrEnum):
    """标签形状。与颜色是两个独立维度：同色可靠形状区分，同形可靠颜色区分。"""

    CIRCLE = "circle"
    RING = "ring"
    SQUARE = "square"
    DIAMOND = "diamond"
    BAR = "bar"


class MatterAccessPolicy(StrEnum):
    ALLOWED = "allowed"
    METADATA_ONLY = "metadata_only"
    EXCLUDED = "excluded"


class MatterUpdateReviewStatus(StrEnum):
    PENDING = "pending"
    ACCEPTED = "accepted"
    REJECTED = "rejected"
    SUPERSEDED = "superseded"


class MatterActorKind(StrEnum):
    USER = "user"
    AGENT = "agent"
    SYSTEM = "system"


class MatterResourceSubscriptionState(StrEnum):
    NONE = "none"
    ACTIVE = "active"
    PAUSED = "paused"


class MatterResourceSummarySource(StrEnum):
    """资料摘要（`resource.sum`）的来源（v56，设计稿 H3§6）。

    - ``mail``：沿用邮件侧已有的 AI 摘要（`llm_processing.labels_json.$.ai_summary`），
      **不重新调用模型** —— 邮件类资料没有 excerpt（只有 URL 类写 `cached_excerpt`），
      在「摘要只允许来自缓存摘录与元数据、不得编造」的约束下这是邮件摘要唯一可行来源。
    - ``agent``：跟进 Agent 生成（发现资料的提案阶段带入，批 M6 接线）。
    - 无摘要 = 三列全 NULL（空态），不存在第三个来源值。
    """

    MAIL = "mail"
    AGENT = "agent"


class MatterSuggestionBulkAction(StrEnum):
    """批量处置资料建议的两个动作（0812 dogfood：Agent 一轮挂十几份，逐条点会连着推进
    十几次版本号，中间任何一次错位就触发冲突）。逐条口保持不变，这是整批口。"""

    CONFIRM = "confirm"
    REJECT = "reject"


class MatterSuggestionBulkSkipReason(StrEnum):
    """整批里**没做**的那些条各自的原因 —— 混成一个数字正是「不知道到底成了几条」的病根。"""

    #: 同一个 idempotency_key 已经处置过这一条（重放）。
    ALREADY_APPLIED = "already_applied"
    #: 这条已经是确认态：confirm 无事可做，reject 也不允许（与逐条口同判据）。
    ALREADY_CONFIRMED = "already_confirmed"
    #: 资料不存在 / 不属于本事项 / link 已软删。
    NOT_LINKED = "not_linked"


# ── 主动发现（阶段 2 契约第 2 节）：信号 `matter_intake` 与助手建议 `matter_suggestion` ──
# 🔴「助手建议」与上面 `MatterSuggestionBulk*` 说的「资料建议」（`matter_resource.confirmed_at
# IS NULL`）是两回事，名字相近但不互通。


class MatterIntakeSourceKind(StrEnum):
    EMAIL = "email"
    TEAMS = "teams"
    CALENDAR = "calendar"


class MatterIntakeState(StrEnum):
    PENDING = "pending"
    QUEUED = "queued"
    DONE = "done"
    FAILED = "failed"
    EXPIRED = "expired"


class MatterIntakeVerdict(StrEnum):
    ATTACH = "attach"
    SUGGEST_TASK = "suggest_task"
    SUGGEST_MATTER = "suggest_matter"
    IGNORE = "ignore"


class MatterIntakeVerdictBy(StrEnum):
    RULE = "rule"
    MODEL = "model"


class MatterIntakeCorrection(StrEnum):
    """用户对一条信号判定的纠正（契约 4.5）。只有这两种；「我来做 / 交给助手」不是纠正。"""

    DECLINED = "declined"
    ATTACH_REJECTED = "attach_rejected"


class MatterUrgencyHint(StrEnum):
    """等不了 / 今天内 / 可以等。信号和建议共用一份。"""

    NOW = "now"
    TODAY = "today"
    LATER = "later"


class MatterSuggestionKind(StrEnum):
    #: 在已有事项下建一条行动项。
    TASK = "task"
    #: 新建一个事项。分诊和快速添加不再产出，还开着的老建议照旧能处理。
    MATTER = "matter"
    #: 把收集箱里同一个主题的任务归成一个事项。
    ORGANIZE = "organize"


class MatterSuggestionState(StrEnum):
    PENDING = "pending"
    LATER = "later"
    STARTED = "started"
    DECLINED = "declined"
    EXPIRED = "expired"


class MatterItemDraftChannel(StrEnum):
    EMAIL = "email"
    TEAMS = "teams"


class MatterItemDraftState(StrEnum):
    """写好等用户发的回信（`matter_item_draft` 行）。只有前两个是没了结的。"""

    READY = "ready"
    #: 用户按了发送：在撤回窗口里，或正在发。撤回和没发成都回到 `ready`。
    SENDING = "sending"
    SENT = "sent"
    #: 用户不用，或已经用不上了（自己回过、任务做完或删掉、事项归档）。
    DROPPED = "dropped"
    #: 对方又来了新消息，或换成了更新的一份。
    STALE = "stale"


class MatterSuggestionFoundBy(StrEnum):
    """建议（以及由它开始出来的行动项 `matter_item.found_by`）是怎么来的。"""

    TRIAGE = "triage"
    QUICK_ADD = "quick_add"


class MatterSuggestionSourceKind(StrEnum):
    EMAIL = "email"
    TEAMS = "teams"
    CALENDAR = "calendar"
    QUICK_ADD = "quick_add"


class MatterOwnerChoice(StrEnum):
    """牌面上「我来做 / 交给助手」两个选项。落到行动项时映射成 `owner_kind`
    （`me` → `user`，`agent` → `agent`）。"""

    ME = "me"
    AGENT = "agent"


# ── 编排（阶段 3 契约 3.2、3.8）：行动项运行的计划步骤 `matter_plan_step` ──


class MatterPlanStepState(StrEnum):
    """计划步骤存在库里的状态。读取时再映射成界面上的说法（契约 5.5）。"""

    PENDING = "pending"
    RUNNING = "running"
    DONE = "done"
    BLOCKED = "blocked"
    UNAVAILABLE = "unavailable"
    #: 新计划里不再有这一步（还没做完的才会被丢弃）。
    DROPPED = "dropped"


class MatterPlanModelStatus(StrEnum):
    """模型经 `plan_update` 报上来的步骤状态。🔴 是 Gateway 里 TS `PLAN_STEP_STATUSES`
    （`ai-gateway/tools/schema_parts/ops.ts`）的镜像，两边由一致性测试锁住。"""

    PENDING = "pending"
    IN_PROGRESS = "in_progress"
    DONE = "done"
    BLOCKED = "blocked"
    UNAVAILABLE = "unavailable"


EnumValues: TypeAlias = type[StrEnum] | Iterable[str]


def _values(enum_or_values: EnumValues) -> tuple[str, ...]:
    if isinstance(enum_or_values, type) and issubclass(enum_or_values, StrEnum):
        return tuple(member.value for member in enum_or_values)
    return tuple(str(value) for value in enum_or_values)


MATTER_BUILTINS = _values(MatterBuiltin)
MATTER_STATUSES = _values(MatterStatus)
MATTER_HEALTH_VALUES = _values(MatterHealth)
MATTER_PRIORITIES = _values(MatterPriority)
MATTER_ITEM_KINDS = _values(MatterItemKind)
MATTER_ITEM_STATUSES = _values(MatterItemStatus)
MATTER_ITEM_DISPATCH_STATES = _values(MatterItemDispatchState)
MATTER_ITEM_EXEC_PROFILES = _values(MatterItemExecProfile)
#: 派发行的执行器类别。现在只有 agent；`user`（人执行器）是 R6 的 schema 语义预留，
#: **流程不做**（认领 / 转派 / 接单都不在本批），所以词表里也先不放 —— 放了就是一个
#: 结构上写得进、业务上没人处理的值。加它的那一批同时接流程。
MATTER_ITEM_EXECUTOR_AGENT = "agent"
MATTER_ITEM_EXECUTOR_KINDS = (MATTER_ITEM_EXECUTOR_AGENT,)
#: 不指定执行器时派给谁 = 内建跟进 Agent（`report_agent` 表里没有这一行，它是内建身份）。
MATTER_ITEM_BUILTIN_EXECUTOR = "matter_followup"
#: 谨慎档下没选过档的派发用哪一档。主动档用 `autonomous`（`dispatch_item`）。
MATTER_ITEM_DISPATCH_DEFAULT_PROFILE = MatterItemExecProfile.PROPOSE_ONLY
#: owner 回答反问的长度护栏。与 `MATTER_PROGRESS_BODY_MAX_CHARS` 同量级 —— 回答要能把
#: 一件事说清楚（贴一段邮件原文很常见），但不该变成无界输入。
MATTER_ITEM_DISPATCH_ANSWER_MAX_CHARS = 4000
#: 行动项运行里带副作用的工具：本轮开始了却没确认结束的调用会让这一轮归「结果未知」
#: （契约 10.1）。🔴 Gateway 的步骤上报器（`stepReporter.ts`）有一份 TS 镜像，两边由一致性
#: 测试锁住。
SIDE_EFFECT_TOOL_NAMES = ("library_append", "computer_use_run", "email_draft_reply")
#: 一个派发的计划最多被接受多少次（契约 5.3）。
PLAN_REV_LIMIT = 50
#: 计划步骤标题、步骤结论、计划目标的长度上限；DDL 的 `CHECK` 引这三个数（契约 3.2、3.3）。
PLAN_STEP_TITLE_MAX = 120
PLAN_STEP_NOTE_MAX = 300
PLAN_GOAL_MAX = 200
MATTER_PROGRESS_KINDS = _values(MatterProgressKind)
#: 进展主句 / 正文的长度护栏。主句与 item 标题同量级（一句话）；正文比 item 描述宽一档 ——
#: 它承载的是「发生了什么」的完整叙述，被截断的进展等于把脉络讲一半。
MATTER_PROGRESS_TITLE_MAX_CHARS = 500
MATTER_PROGRESS_BODY_MAX_CHARS = 4000
#: 一条进展最多挂几条证据链引用。存在的意义与 `MATTER_SUGGESTION_BULK_MAX` 同源：挡住
#: 构造出来的超长数组，不是业务语义（一条进展引用十来份证据已经极端）。
MATTER_PROGRESS_MAX_REFS = 20
MATTER_STAKEHOLDER_TIERS = _values(MatterStakeholderTier)
#: 一次批量重排最多带多少行。一个事项的干系人上百已经极端；上限存在的意义是挡住
#: 构造出来的超长列表把单个事务撑爆（同 `MATTER_SUGGESTION_BULK_MAX` 的理由）。
#: 🔴 单源：REST schema（`src/api/schemas/matters.py`）import 它，不要在那边再写一遍数字。
MATTER_STAKEHOLDER_REORDER_MAX = 200
#: 新建干系人的默认档。🔴 拿不准一律 `normal` —— 核心组是给 owner 一眼扫的短名单，
#: 默认进核心会让它当场失去意义。
MATTER_STAKEHOLDER_DEFAULT_TIER = MatterStakeholderTier.NORMAL
MATTER_RESOURCE_KINDS = _values(MatterResourceKind)
MATTER_RELATION_TYPES = _values(MatterRelationType)
MATTER_ATTENTION_KINDS = _values(MatterAttentionKind)
MATTER_ATTENTION_STATES = _values(MatterAttentionState)
MATTER_ATTENTION_SEVERITIES = _values(MatterAttentionSeverity)
MATTER_CHANGE_KINDS = _values(MatterChangeKind)
MATTER_RUN_STATUSES = _values(MatterRunStatus)
MATTER_RUN_TRIGGERS = _values(MatterRunTrigger)
MATTER_ACCESS_POLICIES = _values(MatterAccessPolicy)
MATTER_UPDATE_REVIEW_STATUSES = _values(MatterUpdateReviewStatus)
MATTER_ACTOR_KINDS = _values(MatterActorKind)
MATTER_RESOURCE_SUBSCRIPTION_STATES = _values(MatterResourceSubscriptionState)
MATTER_RESOURCE_SUMMARY_SOURCES = _values(MatterResourceSummarySource)
#: `resource.sum` 的长度护栏。邮件侧 ai_summary 单字段截 3500（llm store `_truncate_long_fields`），
#: 设计语义是「一到三句」—— 2000 足够容纳并留出多语言余量；超长一律尾截不报错（摘要是
#: 增强信息，不该因为长了一截把关联事务掀掉）。
MATTER_RESOURCE_SUMMARY_MAX_CHARS = 2000
MATTER_SUGGESTION_BULK_ACTIONS = _values(MatterSuggestionBulkAction)
MATTER_SUGGESTION_BULK_SKIP_REASONS = _values(MatterSuggestionBulkSkipReason)
#: 一次批量处置的资料建议上限。取 discovery 单轮候选上限（50）的 4 倍 —— 界面上的
#: 「全部确认」只可能对着当前列表里的建议按，比一轮 discovery 多几轮积压也够用；上限
#: 存在的意义是挡住构造出来的超长 id 列表把单个事务撑爆。
#: 🔴 单源：REST schema（`src/api/schemas/matters.py`）import 它，不要在那边再写一遍 200。
MATTER_SUGGESTION_BULK_MAX = 200
#: 回信正文的上限。再长就不是回一句能办完的事了，也离 Teams 单条消息的上限还远。
MATTER_ITEM_DRAFT_BODY_MAX_CHARS = 8000
MATTER_SUGGESTION_KINDS = _values(MatterSuggestionKind)
MATTER_SUGGESTION_FOUND_BY_VALUES = _values(MatterSuggestionFoundBy)
MATTER_SUGGESTION_SOURCE_KINDS = _values(MatterSuggestionSourceKind)
MATTER_URGENCY_HINTS = _values(MatterUrgencyHint)
MATTER_OWNER_CHOICES = _values(MatterOwnerChoice)
MATTER_TAG_COLORS = _values(MatterTagColor)
MATTER_TAG_SHAPES = _values(MatterTagShape)
BUILTIN_MATTER_TYPES = ("客户交付", "商务", "售前", "问题", "内部", "产品")
#: FTS 投影的字段名（`matched_fields` 的值域，前端 `MATTER_SEARCH_FIELDS` 手抄同一份）。
#: 🔴 这里的 `description` **不是** matter 行的列名（v61 已拆成 background + goal），而是
#: 检索投影里「背景 + 目标」合成的那个文本桶 —— 改名要重建 fts5 虚表并打断这层对外契约，
#: 有意不改。投影单源 `repository.refresh_search_projection`。
MATTER_SEARCH_FIELDS = (
    "title",
    "description",
    "current_summary",
    "status",
    "items",
    "stakeholders",
    "notes",
)
MATTER_PERSON_NS = uuid.UUID("6ba7b811-9dad-11d1-80b4-00c04fd430c8")

MAX_TAGS = 20
MAX_TAG_LENGTH = 64

# `matter.tags_json` 里出现、但 `matter_tag` 定义表里没有的名字（存量数据、或别处
# 直接 patch 进来的）按这两个默认值渲染 —— 定义表缺行不让标签变成孤儿（D4）。
MATTER_TAG_DEFAULT_COLOR = MatterTagColor.ACCENT
MATTER_TAG_DEFAULT_SHAPE = MatterTagShape.CIRCLE

# 完成标志（goal_checks_json）的护栏，量级与 tags 对齐。
MAX_GOAL_CHECKS = 20
MAX_GOAL_CHECK_LENGTH = 200


def format_public_id(seq: int) -> str:
    if seq < 1:
        raise ValueError("Matter sequence must be positive")
    return f"MAT-{seq:04d}"


def person_key_for_email(email: str | None) -> str:
    normalized = str(email or "").strip().lower()
    if normalized:
        return str(uuid.uuid5(MATTER_PERSON_NS, normalized))
    return str(uuid.uuid4())


def normalize_tags(tags: Iterable[str] | None) -> tuple[str, ...]:
    normalized: list[str] = []
    seen: set[str] = set()
    for raw_tag in tags or ():
        tag = str(raw_tag).strip()
        if not tag:
            continue
        if len(tag) > MAX_TAG_LENGTH:
            raise ValueError(f"tag exceeds {MAX_TAG_LENGTH} characters")
        if tag not in seen:
            seen.add(tag)
            normalized.append(tag)
        if len(normalized) > MAX_TAGS:
            raise ValueError(f"at most {MAX_TAGS} tags are allowed")
    return tuple(normalized)


def normalize_goal_checks(entries: Iterable[object] | None) -> tuple[dict[str, object], ...]:
    """完成标志清单归一化：``[{"t": str, "done": bool}]``（D5）。

    空文本行直接丢弃（前端加一行再删文字的中间态不该落库）；其余非法形状一律
    ``ValueError`` —— 这个字段会渲染成可勾选清单，静默吞掉坏数据会让用户以为存上了。

    Agent 提案常把清单写成 ``{"goal_checks": [...]}``（多包一层）：只有这一个键时解开。
    """
    if isinstance(entries, dict) and set(entries) == {"goal_checks"}:
        entries = entries["goal_checks"]
    normalized: list[dict[str, object]] = []
    for raw in entries or ():
        if not isinstance(raw, dict):
            raise ValueError("goal check must be an object")
        text = str(raw.get("t", "")).strip()
        if not text:
            continue
        if len(text) > MAX_GOAL_CHECK_LENGTH:
            raise ValueError(f"goal check exceeds {MAX_GOAL_CHECK_LENGTH} characters")
        normalized.append({"t": text, "done": bool(raw.get("done", False))})
        if len(normalized) > MAX_GOAL_CHECKS:
            raise ValueError(f"at most {MAX_GOAL_CHECKS} goal checks are allowed")
    return tuple(normalized)


def normalize_progress_refs(refs: Iterable[object] | None) -> tuple[dict[str, object], ...]:
    """进展条目的证据链归一（task 08-25）：``[{"type": str, ...}]``。

    🔴 **有意宽松**：只校验「是一组对象、条数有上限、`type` 是非空字符串」。设计里列的三种
    形状（``email`` / ``resource`` / ``url``）各带各的键，把它们写死在这里就是第二处契约 ——
    前端加一种引用形态要改两边，而漏改的表现是「Agent 写了但存不进去」。渲染侧本来就得对
    认不出的形态兜底（存量行、未来形态），所以这里不做形状裁决。

    条数超限 / 条目不是对象 / 缺 ``type`` 一律 ``ValueError``：证据链是给人点开验证用的，
    静默吞掉坏引用会让「有证据」变成一句谎。
    """
    normalized: list[dict[str, object]] = []
    for raw in refs or ():
        if not isinstance(raw, dict):
            raise ValueError("progress ref must be an object")
        ref_type = str(raw.get("type", "")).strip()
        if not ref_type:
            raise ValueError("progress ref requires a non-empty type")
        normalized.append({**raw, "type": ref_type})
        if len(normalized) > MATTER_PROGRESS_MAX_REFS:
            raise ValueError(f"at most {MATTER_PROGRESS_MAX_REFS} progress refs are allowed")
    return tuple(normalized)


def normalize_waiting_context(value: Any) -> dict[str, Any] | None:
    """Normalize waiting_context to a JSON object (dict) or None.

    Legacy persisted rows and agent field proposals may provide a plain string
    (e.g. "等 Lucien 确认"); wrap non-empty strings as {"note": text} to match
    the REST/UI contract (MatterDetailControls reads `note` directly).
    """
    if value is None:
        return None
    if isinstance(value, Mapping):
        return dict(value)
    if isinstance(value, str):
        text = value.strip()
        return {"note": text} if text else None
    return {"note": str(value)}


COMPUTER_USE_CONNECTOR_IDS: tuple[str, ...] = ("browser_use", "desktop_use")
_COMPUTER_USE_DRAFT_KEYS = frozenset({"allowed_apps", "allowed_domains", "connectors"})
_UNSAFE_COMPUTER_USE_DOMAIN_SCHEMES = frozenset(
    {"about", "blob", "chrome", "data", "file", "javascript", "vbscript"}
)
_COMPUTER_USE_DOMAIN_LABEL_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")


def _normalize_computer_use_domain(raw: Any) -> str:
    """Validate and normalize one computer-use domain allowlist entry."""
    if not isinstance(raw, str):
        raise ValueError("allowed_domains entries must be strings")
    value = raw.strip().lower()
    if not value or any(ch.isspace() or ord(ch) < 32 for ch in value):
        raise ValueError("allowed_domains entries must be non-empty hostnames")
    if "://" in value:
        scheme = value.split("://", 1)[0]
        if scheme not in ("http", "https"):
            raise ValueError(f"unsupported domain scheme: {scheme}")
        parsed = urlsplit(value)
        if parsed.username or parsed.password:
            raise ValueError("allowed_domains entries must not contain credentials")
        value = (parsed.hostname or "").strip().lower()
        if not value:
            raise ValueError("allowed_domains URL missing hostname")
    elif ":" in value:
        prefix, rest = value.split(":", 1)
        if prefix in _UNSAFE_COMPUTER_USE_DOMAIN_SCHEMES or not rest.isdigit():
            raise ValueError(f"unsafe or invalid domain entry: {raw!r}")
        value = prefix

    value = value.rstrip(".")
    if not value or value in {"*", "*.*"}:
        raise ValueError(f"bare wildcard is not allowed in allowed_domains: {raw!r}")

    if "*" in value:
        if not value.startswith("*."):
            raise ValueError(f"invalid wildcard domain pattern: {raw!r}")
        check_host = value[2:]
        if not check_host or "*" in check_host or len(check_host.split(".")) < 2:
            raise ValueError(f"bare or top-level wildcard is not allowed: {raw!r}")
    else:
        check_host = value

    if any(ch in check_host for ch in "/\\?#@"):
        raise ValueError(f"invalid hostname characters in allowed_domains: {raw!r}")
    labels = check_host.split(".")
    if not all(_COMPUTER_USE_DOMAIN_LABEL_RE.fullmatch(label) for label in labels):
        raise ValueError(f"invalid domain hostname: {raw!r}")
    return value


def _dedupe_str_sequence(
    raw: Any, *, field_name: str, normalize_fn: Any
) -> list[str]:
    if raw is None:
        return []
    if isinstance(raw, (str, bytes)) or not isinstance(raw, Sequence):
        raise ValueError(f"{field_name} must be a list of strings")
    out: list[str] = []
    seen: set[str] = set()
    for item in raw:
        normalized = normalize_fn(item)
        if normalized not in seen:
            seen.add(normalized)
            out.append(normalized)
    return out


def _normalize_computer_use_app(raw: Any) -> str:
    if not isinstance(raw, str):
        raise ValueError("allowed_apps entries must be strings")
    app = raw.strip()
    if not app or any(ord(ch) < 32 for ch in app):
        raise ValueError("allowed_apps entries must be non-empty strings")
    if "*" in app:
        raise ValueError(f"wildcard is not allowed in allowed_apps: {raw!r}")
    return app


def _normalize_computer_use_connector(raw: Any) -> str:
    if not isinstance(raw, str):
        raise ValueError("connectors entries must be strings")
    connector = raw.strip().lower()
    if connector not in COMPUTER_USE_CONNECTOR_IDS:
        raise ValueError(f"unsupported computer-use connector: {raw!r}")
    return connector


def normalize_computer_use_draft(raw: Any) -> dict[str, list[str]]:
    """Validate and normalize explicit propose-only computer-use draft grants."""
    if not isinstance(raw, Mapping):
        raise ValueError("computer_use_draft must be an object")
    unknown = set(raw.keys()) - _COMPUTER_USE_DRAFT_KEYS
    if unknown:
        raise ValueError(f"unknown computer_use_draft keys: {sorted(unknown)}")

    allowed_apps = _dedupe_str_sequence(
        raw.get("allowed_apps"),
        field_name="allowed_apps",
        normalize_fn=_normalize_computer_use_app,
    )
    allowed_domains = _dedupe_str_sequence(
        raw.get("allowed_domains"),
        field_name="allowed_domains",
        normalize_fn=_normalize_computer_use_domain,
    )
    if not allowed_apps and not allowed_domains:
        raise ValueError(
            "computer_use_draft requires non-empty allowed_apps or allowed_domains"
        )

    raw_connectors = raw.get("connectors")
    if raw_connectors is None:
        connectors: list[str] = []
        if allowed_domains:
            connectors.append("browser_use")
        if allowed_apps:
            connectors.append("desktop_use")
    else:
        connectors = _dedupe_str_sequence(
            raw_connectors,
            field_name="connectors",
            normalize_fn=_normalize_computer_use_connector,
        )
        if not connectors:
            raise ValueError("connectors cannot be empty when specified")

    return {
        "allowed_apps": allowed_apps,
        "allowed_domains": allowed_domains,
        "connectors": connectors,
    }


def sql_check_clause(enum_or_values: EnumValues) -> str:
    values = _values(enum_or_values)
    if not values:
        raise ValueError("SQL CHECK values cannot be empty")
    quoted = ", ".join("'" + value.replace("'", "''") + "'" for value in values)
    return f"IN ({quoted})"
