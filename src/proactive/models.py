"""`proactive_run` 的值域单源（阶段 2 契约 2.4、2.7）。

🔴 零依赖叶子模块，只放常量：`src/mail/sync_store_schema.py` 从这里取值拼 `CHECK`，
反向 import 任何带 SyncStore / worker 的模块都会成环（同 `src/notify/center_models.py`）。
"""

from __future__ import annotations

from typing import Tuple

#: 一次分诊调用 / 一次简报 / 一次日间查看 / 一次事件直达的投递决定 / 一次快速添加调用。
PROACTIVE_RUN_KINDS: Tuple[str, ...] = ("triage", "brief", "check_in", "direct", "quick_add")

PROACTIVE_RUN_STATUSES: Tuple[str, ...] = ("running", "ok", "skipped", "failed", "blocked")

#: `skipped`、`blocked` 两种状态的原因。
PROACTIVE_RUN_REASONS: Tuple[str, ...] = (
    "no_change",
    "nothing_queued",
    "paused",
    "quiet",
    "off_hours",
    "non_work_day",
    "budget",
    "missed",
)

#: 一次调用的费用从哪来（契约 7.2 的三级取值）。
PROACTIVE_COST_SOURCES: Tuple[str, ...] = ("gateway", "catalog", "fallback")
