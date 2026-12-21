"""邮件搜索的默认排序（命中位置 × 时间系数）和命中片段。"""

from __future__ import annotations

from pathlib import Path

import pytest

from src.repository.email_repository import EmailRepository
from src.repository.search_query import parse_search_query
from src.search.snippet import Highlighter, build_snippet, highlight, to_marked
from tests.api.search_mailbox import Mailbox

NOW = "2026-12-21T12:00:00+00:00"
RECENT = "2026-12-20T00:00:00Z"
OLD = "2024-01-01T00:00:00Z"


@pytest.fixture
def box(tmp_path: Path) -> Mailbox:
    return Mailbox(tmp_path)


def _hits(box: Mailbox, query: str, **kwargs):
    repo = EmailRepository(str(box.path), trigram_enabled=True, latin_trigram_enabled=True)
    return repo.search_email_bodies_with_meta(query, now=NOW, **kwargs).hits


def _ids(box: Mailbox, query: str, **kwargs) -> list[int]:
    return [h.internal_id for h in _hits(box, query, **kwargs)]


@pytest.mark.parametrize("word", ["报价", "报价方案", "quotation"])
def test_match_position_decides_order_among_equally_recent(box, word):
    box.add(1, "其他", "见附件", date=RECENT, attachments=[("a.txt", f"内含 {word} 说明")])
    box.add(2, "其他", f"正文提到 {word}", date=RECENT)
    box.add(3, "其他", "见附件", date=RECENT, attachments=[(f"{word}.txt", "表格")])
    box.add(4, "其他", "你好", date=RECENT, sender_name=f"{word} 小组")
    box.add(5, f"关于{word}" if word != "quotation" else "About quotation", "你好", date=RECENT)
    assert _ids(box, word) == [5, 4, 3, 2, 1]


def test_old_title_match_ranks_between_recent_and_old_body_matches(box):
    box.add(1, "报价", "你好", date=OLD)
    box.add(2, "周会", "讨论报价", date=RECENT)
    box.add(3, "周会", "讨论报价", date=OLD)
    assert _ids(box, "报价") == [2, 1, 3]


@pytest.mark.parametrize(
    ("query", "kwargs"),
    [
        ("报价 before:2026-12-31", {}),
        ("报价 newer_than:9y", {}),
        ("报价", {"since_date": "2020-01-01"}),
        ("报价 2024年", {}),
        ("报价 2024", {}),
    ],
)
def test_year_or_date_condition_disables_decay(box, query, kwargs):
    box.add(1, "报价 2024年 归档", "你好", date=OLD)
    box.add(2, "周会", "讨论报价 2024年 归档", date=RECENT)
    assert _ids(box, query, **kwargs) == [1, 2]


def test_model_number_is_not_a_year():
    assert not parse_search_query("ER2024 固件").has_date_condition
    assert not parse_search_query("v6.2024 固件").has_date_condition
    assert not parse_search_query("20240101").has_date_condition


@pytest.mark.parametrize("words", ["报价", "omada", "omada 报价", "omada controller"])
def test_field_filter_only_narrows_the_plain_result(box, words):
    """加条件只会减少结果，不会让留下的邮件换一套匹配规则。"""
    box.add(1, "Omada 报价", "controller", sender="nora@example.com")
    box.add(2, "其他", "你好", sender="nora@example.com",
            attachments=[("omada-controller.txt", "omada controller 报价")])
    box.add(3, "Omada 报价", "omada controller", sender="lee@example.com")
    box.add(4, "其他", "Omada固件 报价", sender="nora@example.com")
    plain = _ids(box, words)
    assert _ids(box, f"{words} from:nora") == [i for i in plain if i != 3]


def test_highlight_two_char_chinese_english_and_attachment(box):
    box.add(1, "其他", "开头" * 60 + "，新的报价单已更新")
    box.add(2, "其他", "你好", attachments=[("a.txt", "最终报价见表格")])
    box.add(3, "Release", "we are releasing it next week")
    by_id = {h.internal_id: h for h in _hits(box, "报价")}
    assert "<mark>报价</mark>单已更新" in by_id[1].snippet
    assert by_id[1].snippet.startswith("…")
    assert by_id[2].source == "attachment"
    assert by_id[2].snippet == "最终<mark>报价</mark>见表格"
    assert "<mark>releasing</mark>" in _hits(box, "release")[0].snippet


def test_snippet_skips_link_targets_and_markdown():
    text = "![图](https://x.test/报价.png) 正文 **第二轮** [报价](https://x.test/a) 已发"
    assert to_marked(build_snippet(text, Highlighter(["报价"]))) == (
        "图 正文 第二轮 <mark>报价</mark> 已发"
    )
    assert to_marked(build_snippet("只有链接 https://x.test/报价", Highlighter(["报价"]))) == "只有链接"


def test_highlight_reports_whether_every_word_is_in_title():
    words = Highlighter(["omada", "报价"])
    assert words.hits_all("Omada 第二轮报价")
    assert not words.hits_all("Omada 固件")
    assert highlight("Omada 报价", words) == [
        {"t": "Omada", "hit": True}, {"t": " "}, {"t": "报价", "hit": True},
    ]
