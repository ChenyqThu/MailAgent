"""`agent_job_cost` 的值域单源（阶段 3 契约 3.6、3.8、8.4）。

🔴 零依赖叶子模块，只放常量：`src/mail/sync_store_schema.py` 从这里取值拼 `CHECK`，
反向 import 任何带 SyncStore / worker 的模块都会成环（同 `src/proactive/models.py`）。
"""

from __future__ import annotations

from typing import Tuple

#: 一轮行动项运行的费用从哪来（契约 8.4）：价格表算出、有用量没价格按保守费率估、
#: 没有用量按每步兜底价计；没有回包（传输失败、进程被杀）时记 0、来源 `unknown`。
AGENT_JOB_COST_SOURCES: Tuple[str, ...] = ("catalog", "fallback_rate", "fallback_flat", "unknown")
