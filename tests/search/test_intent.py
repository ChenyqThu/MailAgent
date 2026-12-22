"""自然说法和条件的解析，今天固定在 2026-01-07（星期三）。"""

from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from src.search.intent import interpret

TZ = ZoneInfo("America/Los_Angeles")
NOW = datetime(2026, 1, 7, 12, tzinfo=TZ)


def _dates(query: str, now: datetime = NOW) -> list[tuple[str, str, str]]:
    return [
        (c["raw"], c["since"], c["until"])
        for c in interpret(query, now=now).conditions
        if c["field"] == "date"
    ]


@pytest.mark.parametrize(
    ("phrase", "since", "until"),
    [
        ("今天", "2026-01-07", "2026-01-07"),
        ("昨天", "2026-01-06", "2026-01-06"),
        ("前天", "2026-01-05", "2026-01-05"),
        ("本周", "2026-01-05", "2026-01-11"),
        ("这周", "2026-01-05", "2026-01-11"),
        ("上周", "2025-12-29", "2026-01-04"),
        ("本月", "2026-01-01", "2026-01-31"),
        ("这个月", "2026-01-01", "2026-01-31"),
        ("上个月", "2025-12-01", "2025-12-31"),
        ("今年", "2026-01-01", "2026-12-31"),
        ("去年", "2025-01-01", "2025-12-31"),
        ("最近 7 天", "2026-01-01", "2026-01-07"),
        ("最近十二天", "2025-12-27", "2026-01-07"),
        ("1月", "2026-01-01", "2026-01-31"),
        ("9月", "2025-09-01", "2025-09-30"),
        ("1月7日", "2026-01-07", "2026-01-07"),
        ("1月8日", "2025-01-08", "2025-01-08"),
        ("2024年", "2024-01-01", "2024-12-31"),
        ("2024年2月", "2024-02-01", "2024-02-29"),
        ("today", "2026-01-07", "2026-01-07"),
        ("Yesterday", "2026-01-06", "2026-01-06"),
        ("this week", "2026-01-05", "2026-01-11"),
        ("last week", "2025-12-29", "2026-01-04"),
        ("this month", "2026-01-01", "2026-01-31"),
        ("last month", "2025-12-01", "2025-12-31"),
        ("last 30 days", "2025-12-09", "2026-01-07"),
    ],
)
def test_date_phrases(phrase, since, until):
    intent = interpret(f"{phrase} 报价", now=NOW)
    assert intent.conditions == [
        {"raw": phrase, "field": "date", "since": since, "until": until}
    ]
    assert intent.words == ["报价"]


def test_week_starts_on_monday():
    monday, sunday = datetime(2026, 1, 5, tzinfo=TZ), datetime(2026, 1, 4, tzinfo=TZ)
    assert _dates("本周", monday) == [("本周", "2026-01-05", "2026-01-11")]
    assert _dates("本周", sunday) == [("本周", "2025-12-29", "2026-01-04")]


@pytest.mark.parametrize(
    "text",
    ['"上周"', '"9月 报价"', "#6月", "大前天", "上上周", "上周五", "上周末", "本月底", "今年初",
     "上周报", "今天气温", "9月31日", "13月", "2024年报", "subject:今天", "todayish",
     "以上周期", "来自客户的反馈", "没有附件", "今天 OR 昨天"],
)
def test_text_that_only_looks_like_a_condition(text):
    intent = interpret(text, now=NOW)
    assert [c for c in intent.conditions if c["field"] != "subject"] == []


def test_phrase_at_the_start_of_a_question():
    intent = interpret("上周谁提到了价格调整", now=NOW)
    assert intent.conditions == [
        {"raw": "上周", "field": "date", "since": "2025-12-29", "until": "2026-01-04"}
    ]
    assert intent.words == ["谁提到了价格调整"]


def test_conditions_keep_input_order_and_original_text():
    query = "报价  9月 from:  lucien 来自张三 有附件 after:2026-01-02 -from:bob in:inbox"
    intent = interpret(query, now=NOW)
    assert intent.conditions == [
        {"raw": "9月", "field": "date", "since": "2025-09-01", "until": "2025-09-30"},
        {"raw": "from:  lucien", "field": "from", "value": "lucien"},
        {"raw": "来自张三", "field": "from", "value": "张三"},
        {"raw": "有附件", "field": "has_attachment"},
        {"raw": "after:2026-01-02", "field": "date", "since": "2026-01-02"},
        {"raw": "-from:bob", "field": "-from", "value": "bob"},
        {"raw": "in:inbox", "field": "mailbox", "value": "inbox"},
    ]
    assert all(c["raw"] in query for c in intent.conditions)


def test_or_conditions_are_one_condition():
    query = "报价 from:nora OR from:lee"
    intent = interpret(query, now=NOW)
    assert intent.conditions == [{"raw": "from:nora OR from:lee", "field": "or"}]
    assert intent.allows_sender("Lee Wong") and not intent.allows_sender("Bob")


def test_dates_follow_daylight_saving():
    """时区是夏令时地区时，夏天的一天从夏令时的零点开始。"""
    intent = interpret("after:2025-07-01 before:2025-07-01", now=NOW)
    midnight = datetime(2025, 7, 1, tzinfo=TZ).timestamp()
    assert intent.allows_time(midnight) and intent.allows_time(midnight + 86399)
    assert not intent.allows_time(midnight - 1) and not intent.allows_time(midnight + 86400)


def test_invalid_field_is_ignored_with_warning():
    intent = interpret("报价 after:nope", now=NOW)
    assert intent.conditions == []
    assert intent.parsed.warnings == ["invalid_date:after:nope"]
