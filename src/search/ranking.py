"""综合分：命中位置定基础分，全文分值只做同档内微调，再乘时间系数。

权重含义见 docs/plans/search-optimization/plan.md 3.1。
"""

from __future__ import annotations

from typing import Optional

#: 命中位置 → 基础分。
BASE_SCORES: dict[str, float] = {
    "name": 1.4,
    "title": 1.0,
    "who": 0.9,
    "filename": 0.7,
    "body": 0.6,
    "attachment": 0.4,
}
#: 小于相邻两档的差（0.1），同样新旧的两封邮件不会因为全文分值跨档。
RELEVANCE_BONUS = 0.09
HALF_LIFE_DAYS = 90.0


def time_factor(timestamp: Optional[float], now: Optional[float]) -> float:
    """今天 1.0，90 天前 0.75，最低 0.5；``now=None`` 表示不按时间衰减。"""
    if now is None:
        return 1.0
    if timestamp is None:
        return 0.5
    days = max(0.0, (now - timestamp) / 86400.0)
    return 0.5 + 0.5 * 0.5 ** (days / HALF_LIFE_DAYS)


def composite_score(
    matched: str, relevance: float, timestamp: Optional[float], now: Optional[float]
) -> float:
    """``relevance`` 是 0 到 1 的归一化全文分值。"""
    return (BASE_SCORES[matched] + RELEVANCE_BONUS * relevance) * time_factor(timestamp, now)
