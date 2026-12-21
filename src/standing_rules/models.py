"""常设规则的词表和常量（阶段 4 契约 3.6、4.1、4.2、4.4、5.4）。

🔴 零依赖叶子模块，只放常量，只 import 标准库：`src/mail/sync_store_schema.py` 从这里取值拼
`CHECK`，反向 import 任何带 SyncStore 的模块都会成环（同 `src/agents/cost_models.py`）。

TS 镜像在 `frontend/src/shared/lib/standingRuleVocab.ts`，由
`tests/config/test_standing_rule_vocab_parity.py` 锁住。
"""

from __future__ import annotations

from typing import Dict, Tuple

#: 动作类别（契约 4.1）。
STANDING_ACTION_CLASSES: Tuple[str, ...] = (
    "email.send.internal",
    "email.send.external",
    "teams.send",
    "calendar.rsvp",
    "calendar.reschedule",
    "calendar.delete",
    "notion.agent",
    "browser.submit",
)

#: 能被规则或「本任务内」授权放行的类别（契约 4.3）。只有经后端延迟队列、能撤回、能用
#: 内容哈希绑定的邮件发送；往里加类别就是放宽，要按第 16 节重新过一遍。
RELEASABLE_ACTION_CLASSES: Tuple[str, ...] = ("email.send.internal", "email.send.external")

#: 档位，依次是「不做」「先问我」「不问直接做」「通常不问」。表上四个都允许，
#: 收紧批的服务层只接受前两个。
STANDING_RULE_LEVELS: Tuple[str, ...] = ("deny", "ask", "allow", "allow_if")

STANDING_SCOPE_KINDS: Tuple[str, ...] = ("global", "matter", "agent")

#: 规则从哪个界面入口建出（契约 7.1）。
STANDING_RULE_CREATED_VIA: Tuple[str, ...] = ("settings", "approval_card")

#: 硬性清单的代码（契约 4.4 的 F1 到 F7，按顺序）。
STANDING_FLOOR_CODES: Tuple[str, ...] = (
    "class_not_releasable",
    "not_owner_present",
    "external_origin",
    "external_content",
    "first_time_external",
    "risky_content",
    "release_rate",
)

#: 一条命中记录的依据和结果（契约 3.2）。
STANDING_HIT_BASES: Tuple[str, ...] = ("rule", "task_grant")
STANDING_HIT_OUTCOMES: Tuple[str, ...] = ("allowed", "denied", "asked", "floored")

#: `email_scheduled_send.release_basis`：人亲手批准，或被规则、授权放行（契约 3.4）。
SCHEDULED_SEND_RELEASE_BASES: Tuple[str, ...] = ("human", "rule", "task_grant")

#: `email_scheduled_send.cancel_reason`：人点撤销写 `user`，其余是系统撤回（契约 3.4、10.3）。
SCHEDULED_SEND_CANCEL_REASONS: Tuple[str, ...] = (
    "user",
    "rule_revoked",
    "grant_revoked",
    "restart",
    "app_quit",
    "stale",
)

#: 要去问规则的工具，值是这个工具能映射到的动作类别（契约 4.2）。具体落到哪一类由后端
#: `classify.derive_action_class` 按参数算；不在这里的工具不去问，阶梯不变。
STANDING_RULE_TOOLS: Dict[str, Tuple[str, ...]] = {
    "email_prepare_send": ("email.send.internal", "email.send.external"),
    "teams_prepare_send": ("teams.send",),
    "calendar_event_rsvp": ("calendar.rsvp",),
    "calendar_event_reschedule": ("calendar.reschedule",),
    "calendar_event_delete": ("calendar.delete",),
    "notion_agent_chat": ("notion.agent",),
    "computer_use_run": ("browser.submit",),
}

#: 会去问规则的语境模式（契约 3.6、5.2）。`matter_followup`、`contact_governance` 没有对外工具。
EVALUATED_CONTEXT_MODES: Tuple[str, ...] = (
    "manual_chat",
    "untrusted_trigger",
    "cron_headless",
    "im_chat",
)

#: 结果不算外部内容的工具（契约 5.4）。往里加工具就是放宽。
RULE_CLEAN_TOOLS: Tuple[str, ...] = ("plan_update", "suggest_followups", "email_prepare_send")

#: 公共邮箱域，TS 原件在 `assistant/tools/security/hashOutboundPayload.ts` 的
#: `PERSONAL_EMAIL_DOMAINS`。算「内部域」时从本人地址的域里去掉它们（契约 4.2）。
PERSONAL_EMAIL_DOMAINS: Tuple[str, ...] = (
    "gmail.com",
    "googlemail.com",
    "outlook.com",
    "hotmail.com",
    "live.com",
    "yahoo.com",
    "icloud.com",
    "me.com",
    "qq.com",
    "foxmail.com",
    "163.com",
    "126.com",
    "sina.com",
    "sohu.com",
    "aol.com",
    "protonmail.com",
    "proton.me",
)

#: 有效规则最多几条。
MAX_ACTIVE_RULES = 200
#: 一条规则的收件人清单最多几个地址。
MAX_RULE_RECIPIENTS = 20
#: 「本任务内」授权的有效期。
TASK_GRANT_TTL_MS = 4 * 3600 * 1000
#: `allowed` 命中记录生成后多久内能被 `send-approved` 用掉。
HIT_MAX_AGE_MS = 5 * 60 * 1000
#: 一小时内最多放行几次（F7）。
RELEASE_RATE_PER_HOUR = 10
#: 被放行的排队行到点后超过这么多秒还没被认领，一律撤回不发。
STALE_GRACE_SECONDS = 20
#: 命中记录保留天数。
HIT_RETENTION_DAYS = 90
