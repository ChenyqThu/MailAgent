"""``GET /api/search`` 与 ``/similar``：约定见 docs/plans/search-optimization/contract.md。

数据全部虚构，「现在」固定在 2026-12-21（星期一）洛杉矶时间中午。
"""

from __future__ import annotations

import asyncio
import sqlite3
import threading
import time
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import httpx
import pytest
from fastapi.testclient import TestClient

from src.api.app import app
from src.api.auth import verify_cf_access
from src.api.deps import get_repository, get_settings
from src.api.routers import search as search_router
from src.library.db import LibraryDb, resolve_library_db_path
from src.search import sources, unified
from src.teams.db import teams_db_for
from src.teams.normalizer import normalize_message
from src.teams.repository import TeamsRepository
from tests.api.search_mailbox import Mailbox

TZ = "America/Los_Angeles"
NOW = datetime(2026, 12, 21, 12, tzinfo=ZoneInfo(TZ))
ACCOUNT = "tenant:8:orgid:me"


class World(Mailbox):
    """一套真实表结构的数据：邮件、Teams、事项、资料库、联系人。"""

    def __init__(self, root: Path) -> None:
        super().__init__(root)
        self.teams = TeamsRepository(teams_db_for(str(self.path)))
        self.teams.upsert_account(
            account_id=ACCOUNT, tenant_id="tenant", user_mri="8:orgid:me", auth_state="ok"
        )
        self.library_path = resolve_library_db_path(str(self.path))
        LibraryDb(self.library_path)

    def chat(self, message_id: int, text: str, *, sender="Nora Lin", at="2026-12-18T18:00:00Z",
             conversation="19:team@thread.v2", chat_type="group", title="固件小组") -> None:
        self.teams.upsert_conversation({
            "account_id": ACCOUNT, "conversation_id": conversation, "chat_type": chat_type,
            "display_name": title, "sync_policy_effective": "full",
        })
        message = normalize_message(
            {"id": str(message_id), "version": str(message_id), "from": "8:orgid:other",
             "imdisplayname": sender, "messagetype": "RichText/Html", "content": f"<p>{text}</p>",
             "composetime": at, "originalarrivaltime": at},
            conversation_id=conversation, account_id=ACCOUNT, self_mri="8:orgid:me",
        )
        self.teams.ingest_normalized_message(ACCOUNT, conversation, message)

    def matter(self, matter_id: int, title: str, summary: str = "", *,
               at: str = "2026-12-10T00:00:00+00:00") -> None:
        ms = int(datetime.fromisoformat(at).timestamp() * 1000)
        with self.connect() as conn:
            conn.execute(
                "INSERT INTO matter (id, public_id, title, status, created_at, updated_at)"
                " VALUES (?, ?, ?, 'active', ?, ?)",
                (matter_id, f"MAT-{matter_id:04d}", title, ms, ms),
            )
            conn.execute(
                "INSERT OR REPLACE INTO matter_search_document"
                " (matter_id, title, current_summary, updated_at) VALUES (?, ?, ?, ?)",
                (matter_id, title, summary, ms),
            )

    def file(self, file_id: int, filename: str, text: str = "", *, folder: str = "projects/specs",
             at: str = "2026-12-05T00:00:00+00:00") -> None:
        ts = datetime.fromisoformat(at).timestamp()
        with sqlite3.connect(self.library_path) as conn:
            conn.execute(
                "INSERT INTO library_file (id, parent_path, filename, kind, mtime, source,"
                " rel_path, rel_key, created_at, updated_at)"
                " VALUES (?, ?, ?, 'office', ?, 'user', ?, ?, ?, ?)",
                (file_id, folder, filename, ts, f"{folder}/{filename}", str(file_id), ts, ts),
            )
            if text:
                conn.execute(
                    "INSERT INTO library_text (file_id, filename, text_content, extractor,"
                    " source_hash, extracted_at) VALUES (?, ?, ?, 'test', 'h', ?)",
                    (file_id, filename, text, ts),
                )

    def person(self, contact_id: int, name: str, email: str, *, org: str = "Example Labs",
               is_self: int = 0, kind: str = "person", mails: int = 1) -> None:
        with self.connect() as conn:
            conn.execute(
                "INSERT INTO contact (id, display_name, organization, kind, is_self, mail_count,"
                " created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, 0)",
                (contact_id, name, org, kind, is_self, mails),
            )
            conn.execute(
                "INSERT INTO contact_email (contact_id, email_normalized, is_primary, created_at)"
                " VALUES (?, ?, 1, 0)",
                (contact_id, email),
            )

    def fill(self, count: int, word: str = "报价", *, start: int = 9000) -> None:
        """凑够显示最佳匹配的数量：很久以前、只在正文里命中。"""
        for i in range(count):
            self.add(start + i, f"旧邮件 {start + i}", f"正文提到{word}",
                     date=f"2024-{i % 12 + 1:02d}-10T10:00:00Z")


@pytest.fixture
def world(tmp_path, monkeypatch):
    world = World(tmp_path)
    monkeypatch.setattr(unified, "snapshots", unified.SnapshotStore())
    monkeypatch.setattr(search_router, "_now_in", lambda tz: NOW.astimezone(ZoneInfo(tz or TZ)))
    app.dependency_overrides[verify_cf_access] = lambda: "test"
    app.dependency_overrides[get_repository] = lambda: world.repo
    app.dependency_overrides[get_settings] = lambda: SimpleNamespace(teams_enabled=True)
    app.dependency_overrides[search_router.library_allowed] = lambda: True
    yield world
    app.dependency_overrides.clear()


def _get(path: str, **params):
    return TestClient(app).get(path, params=params)


def _search(q: str, **params) -> dict:
    response = _get("/api/search", q=q, **params)
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    # 每个返回都必须成立的约定（契约第 2 节）。
    assert sum(m["count"] for m in data["months"]) == (0 if params.get("kind") == "person" else data["total"])
    counts = data["counts"]
    assert counts["all"] == sum(counts[k] for k in unified.KINDS)
    dates = [i["date"] for i in data["items"] if i["date"]]
    stamps = [datetime.fromisoformat(d).timestamp() for d in dates]
    assert stamps == sorted(stamps, reverse=data["query"]["sort"] != "oldest")
    return data


def _ids(data: dict, key: str = "items") -> list[str]:
    return [item["id"] for item in data[key]]


def _text(segments: list[dict]) -> str:
    return "".join(f"[{s['t']}]" if s.get("hit") else s["t"] for s in segments)


# ---------------------------------------------------------------------------
# 合并与条目字段
# ---------------------------------------------------------------------------


def test_five_kinds_share_one_timeline(world):
    world.add(1, "第二轮报价", "请查收", sender_name="许嘉宁", date="2026-12-17T10:00:00Z")
    world.chat(100, "最新的报价发你了")
    world.matter(5, "供应商报价", at="2026-12-10T00:00:00+00:00")
    world.file(7, "报价单.XLSX", at="2026-12-05T00:00:00+00:00")
    world.person(3, "报价小组", "quotes@example.com")
    data = _search("报价")
    assert _ids(data) == ["teams:1", "mail:1", "matter:5", "file:7"]
    assert data["counts"] == {
        "all": 5, "mail": 1, "teams": 1, "matter": 1, "file": 1, "person": 1, "weak": 0,
    }
    assert data["query"] == {
        "terms": ["报价"], "conditions": [], "sort": "default", "warnings": [],
    }
    assert data["failed"] == []
    chat, mail, matter, file = data["items"]
    assert mail == {
        "id": "mail:1", "kind": "mail", "who": "许嘉宁", "who_hit": False,
        "title": [{"t": "第二轮"}, {"t": "报价", "hit": True}], "snippet": [],
        "matched": "title", "date": "2026-12-17T02:00:00-08:00",
        "ref": {"internal_id": 1, "mailbox": "收件箱"},
    }
    assert chat == {
        "id": "teams:1", "kind": "teams", "who": "Nora Lin", "who_hit": False,
        "title": [{"t": "最新的"}, {"t": "报价", "hit": True}, {"t": "发你了"}], "snippet": [],
        "matched": "body", "date": "2026-12-18T10:00:00-08:00",
        "ref": {"conversation_id": "19:team@thread.v2", "message_id": 100,
                "thread_root_id": None, "chat_type": "group"},
        "chat_title": "固件小组", "day_count": 1,
    }
    assert (matter["ref"], matter["status"], matter["matched"]) == (
        {"public_id": "MAT-0005"}, "active", "title",
    )
    assert (file["ref"], file["ext"], file["folder"], file["who"], file["matched"]) == (
        {"file_id": 7}, "xlsx", "projects/specs", "specs", "title",
    )
    people = _search("报价", kind="person")
    assert (people["total"], people["months"]) == (1, [])
    assert people["items"][0] | {"title": []} == {
        "id": "person:3", "kind": "person", "who": "报价小组", "who_hit": True, "title": [],
        "snippet": [], "matched": "name", "date": None, "ref": {"contact_id": 3},
        "email": "quotes@example.com", "org": "Example Labs",
    }


def test_kind_only_changes_the_list(world):
    world.add(1, "报价", "正文")
    world.chat(100, "报价")
    everything, chats = _search("报价"), _search("报价", kind="teams")
    assert chats["counts"] == everything["counts"]
    assert (_ids(chats), chats["total"]) == (["teams:1"], 1)


def test_snippet_when_title_lacks_a_word(world):
    world.add(1, "Omada 周报", "新的报价见附件", sender="lee@example.com")
    world.add(2, "其他", "你好", sender_name="报价小组")
    items = {i["id"]: i for i in _search("omada 报价")["items"]}
    assert _text(items["mail:1"]["title"]) == "[Omada] 周报"
    assert _text(items["mail:1"]["snippet"]) == "新的[报价]见附件"
    sender = _search("报价小组")["items"][0]
    assert (sender["who_hit"], sender["matched"]) == (True, "who")


def test_file_without_text_is_found_by_name(world):
    world.file(1, "报价扫描件.png")
    world.file(2, "会议纪要.docx", "讨论了第二轮报价")
    items = _search("报价")["items"]
    assert {(i["id"], i["matched"]) for i in items} == {("file:1", "title"), ("file:2", "body")}


# ---------------------------------------------------------------------------
# 最佳匹配
# ---------------------------------------------------------------------------


def test_best_needs_eight_results(world):
    world.add(1, "报价", "正文")
    world.fill(6)
    assert _search("报价")["best"] == []
    world.fill(1, start=9500)
    assert len(_search("报价")["best"]) == 3


def test_recent_title_matches_beat_body_matches(world):
    """验收 Q1。"""
    world.fill(8)
    for i in range(10, 20):
        world.add(i, f"周会 {i}", "讨论报价 报价 报价", date="2026-12-20T10:00:00Z")
    for i, day in ((1, "09-25"), (2, "11-01"), (3, "12-01")):
        world.add(i, f"报价确认 {i}", "你好", date=f"2026-{day}T10:00:00Z")
    data = _search("报价")
    assert _ids(data, "best") == ["mail:3", "mail:2", "mail:1"]
    assert set(_ids(data, "best")) <= set(_ids(data))


def test_mail_without_received_time_is_ranked_by_when_it_was_stored(world):
    """刚发出的邮件可能还没有收件时间，不能当成很久以前的邮件。"""
    for i in range(10, 20):
        world.add(i, f"周会 {i}", "讨论报价", date="2026-12-20T10:00:00Z")
    world.add(1, "报价确认", "你好", date=None)
    with world.connect() as conn:
        conn.execute(
            "UPDATE email_metadata SET created_at = ? WHERE internal_id = 1", (NOW.timestamp(),)
        )
    assert _ids(_search("报价"), "best")[0] == "mail:1"


def test_best_is_empty_with_explicit_sort_or_without_terms(world):
    world.fill(9)
    for query in ("报价 sort:date", "报价 sort:oldest", "after:2024-01-01"):
        assert _search(query)["best"] == []
    data = _search("报价 sort:oldest")
    assert data["query"]["sort"] == "oldest"
    assert [m["month"] for m in data["months"]] == sorted(m["month"] for m in data["months"])


def test_person_name_always_reaches_best(world):
    world.person(1, "Nora Lin", "nora@example.com")
    world.person(2, "Eleanora Fox", "fox@example.com")
    world.add(1, "Hi", "Nora joined")
    data = _search("nora")
    assert _ids(data, "best") == ["person:1"]
    assert (data["counts"]["all"], data["total"], data["counts"]["person"]) == (3, 1, 2)
    assert _ids(_search("nora sort:date"), "best") == ["person:1"]


def test_word_shared_by_many_names_keeps_one_person_in_best(world):
    for i in range(1, 6):
        world.person(i, f"Omada Reseller {i}", f"r{i}@example.com", mails=i)
    world.fill(8, "omada")
    kinds = [item["kind"] for item in _search("omada")["best"]]
    assert kinds == ["person", "mail", "mail"]


# ---------------------------------------------------------------------------
# 只在附件内容里命中
# ---------------------------------------------------------------------------


def test_weak_matches_are_counted_but_hidden(world):
    world.add(1, "报价", "正文")
    world.add(2, "周会", "见附件", attachments=[("纪要.txt", "附件里写了报价")])
    data = _search("报价")
    assert (_ids(data), data["counts"]["all"], data["counts"]["weak"]) == (["mail:1"], 1, 1)
    shown = _search("报价", include_weak=True)
    assert set(_ids(shown)) == {"mail:1", "mail:2"}
    assert (shown["counts"]["all"], shown["counts"]["mail"], shown["counts"]["weak"]) == (2, 2, 1)
    weak = next(i for i in shown["items"] if i["id"] == "mail:2")
    assert (weak["matched"], weak["filename"]) == ("attachment", "纪要.txt")
    assert _text(weak["snippet"]) == "附件里写了[报价]"


def test_only_weak_matches_are_shown_directly(world):
    world.add(2, "周会", "见附件", attachments=[("纪要.txt", "附件里写了报价")])
    data = _search("报价")
    assert (_ids(data), data["counts"]["all"], data["counts"]["weak"]) == (["mail:2"], 1, 0)


def test_attachment_filename_match_is_not_weak(world):
    world.add(1, "周会", "见附件", attachments=[("报价单.pdf", "表格")])
    item = _search("报价")["items"][0]
    assert (item["matched"], item["filename"]) == ("filename", "报价单.pdf")


# ---------------------------------------------------------------------------
# 会话和对话合并
# ---------------------------------------------------------------------------


def test_thread_is_one_row(world):
    """得分最高的那封代表，日期取命中邮件里最新的一封。"""
    world.add(1, "报价", "第一封", thread="t", date="2026-12-01T10:00:00Z", sender_name="甲")
    world.add(2, "回复：安排", "报价已改", thread="t", date="2026-12-19T10:00:00Z", sender_name="乙")
    world.add(3, "回复：安排", "没有那个词", thread="t", date="2026-12-20T10:00:00Z")
    data = _search("报价")
    assert _ids(data) == ["mail:1"]
    item = data["items"][0]
    assert item["date"].startswith("2026-12-19")
    assert [(m["internal_id"], m["who"]) for m in item["thread"]] == [(2, "乙"), (1, "甲")]
    assert _text(item["thread"][0]["snippet"]) == "[报价]已改"
    assert item["thread_count"] == 2


def test_long_thread_lists_twenty_mails(world):
    for i in range(1, 26):
        world.add(i, "报价", "正文", thread="t", date=f"2026-11-{i:02d}T10:00:00Z")
    item = _search("报价")["items"][0]
    assert (len(item["thread"]), item["thread_count"]) == (20, 25)
    assert item["thread"][0]["internal_id"] == 25


def test_same_title_threads_merge_only_with_shared_people_and_near_dates(world):
    world.person(1, "Me", "me@example.com", is_self=1)
    me = "me@example.com"
    world.add(1, "报价确认", sender="nora@example.com", to=me, date="2026-12-10T10:00:00Z")
    world.add(2, "回复：Re: 报价确认", sender=me, to="nora@example.com", date="2026-12-12T10:00:00Z")
    # 同名但只有自己是共同的参与人。
    world.add(3, "FW: 报价确认", sender="lee@example.com", to=me, date="2026-12-11T10:00:00Z")
    # 同名同人，但早了 30 天以上。
    world.add(4, "报价确认", sender="nora@example.com", to=me, date="2026-11-01T10:00:00Z")
    data = _search("报价")
    merged = next(i for i in data["items"] if i["id"] in ("mail:1", "mail:2"))
    assert [m["internal_id"] for m in merged["thread"]] == [2, 1]
    assert data["total"] == 3
    assert {"mail:3", "mail:4"} <= set(_ids(data))


def test_untitled_mails_are_not_merged(world):
    world.add(1, "", "报价一")
    world.add(2, "", "报价二")
    assert _search("报价")["total"] == 2


def test_chat_messages_merge_by_conversation_and_local_day(world):
    # 洛杉矶时间 12-17 的 23:30 和 12-18 的 00:30，UTC 是同一天。
    world.chat(100, "报价一", at="2026-12-18T07:30:00Z")
    world.chat(101, "报价二", at="2026-12-18T08:30:00Z")
    world.chat(102, "报价三", at="2026-12-18T20:00:00Z")
    world.chat(103, "报价四", at="2026-12-18T21:00:00Z", conversation="19:b", chat_type="oneOnOne", title="Lee")
    items = _search("报价")["items"]
    assert [(i["chat_title"], i["day_count"]) for i in items] == [
        (None, 1), ("固件小组", 2), ("固件小组", 1),
    ]
    assert len(_search("报价", tz="UTC")["items"]) == 2


# ---------------------------------------------------------------------------
# 分页与快照
# ---------------------------------------------------------------------------


def _walk(q: str, limit: int, **params) -> dict:
    """翻完全部页，返回第一页的数据，``items`` 换成全部条目。"""
    first = _search(q, limit=limit, **params)
    items = list(first["items"])
    while len(items) < first["total"]:
        page = _search(q, limit=limit, offset=len(items), snapshot=first["snapshot"], **params)
        assert page["snapshot"] == first["snapshot"]
        assert page["months"] == first["months"]
        items += page["items"]
    return first | {"items": items}


@pytest.mark.parametrize("sort", ["", " sort:oldest"])
def test_months_line_up_with_items_across_pages(world, sort):
    """验收 Q3、Q4：各月起始行和条目的月份逐条一致，没有重复会话。"""
    world.fill(40)
    world.add(1, "报价", date="2026-12-01T05:00:00Z")  # 洛杉矶时间是 11 月 30 日。
    world.add(2, "没有日期的报价", date=None)
    data = _walk(f"报价{sort}", 7)
    expected = [m["month"] for m in data["months"] for _ in range(m["count"])]
    assert [i["date"][:7] for i in data["items"]] == expected
    assert "2026-11" in expected and "2026-12" in expected
    assert len(set(_ids(data))) == len(data["items"]) == data["total"] == 42


def test_snapshot_keeps_pages_stable_until_it_expires(world, monkeypatch):
    world.fill(5)
    first = _search("报价", limit=2)
    world.add(1, "报价", "新邮件")
    same = _search("报价", limit=2, offset=2, snapshot=first["snapshot"])
    assert (same["snapshot"], same["total"]) == (first["snapshot"], 5)
    clock = time.monotonic() + unified.SNAPSHOT_SECONDS + 1
    monkeypatch.setattr(unified.time, "monotonic", lambda: clock)
    fresh = _search("报价", limit=2, offset=2, snapshot=first["snapshot"])
    assert fresh["snapshot"] != first["snapshot"]
    assert (fresh["total"], fresh["offset"]) == (6, 2)


def test_snapshot_of_another_query_is_not_used(world):
    world.fill(3)
    world.add(1, "评审")
    first = _search("报价")
    other = _search("评审", snapshot=first["snapshot"])
    assert _ids(other) == ["mail:1"]


def test_deleted_mail_invalidates_the_snapshot(world):
    world.fill(4)
    first = _search("报价", limit=2)
    gone = _ids(_search("报价", limit=2, offset=2, snapshot=first["snapshot"]))[0]
    with world.connect() as conn:
        conn.execute("DELETE FROM email_metadata WHERE internal_id = ?", (int(gone[5:]),))
    page = _search("报价", limit=2, offset=2, snapshot=first["snapshot"])
    assert page["snapshot"] != first["snapshot"]
    assert (page["total"], len(page["items"])) == (3, 1)


def test_only_eight_snapshots_are_kept(world):
    world.fill(2)
    first = _search("报价")
    for _ in range(unified.SNAPSHOT_MAX):
        _search("报价")
    assert _search("报价", snapshot=first["snapshot"])["snapshot"] != first["snapshot"]


# ---------------------------------------------------------------------------
# 条件对各类型的作用（契约第 6 节，验收 Q5）
# ---------------------------------------------------------------------------


@pytest.fixture
def mixed(world):
    world.add(1, "报价 omada", sender="nora@example.com", sender_name="Nora Lin",
              date="2026-12-15T18:00:00Z", attachments=[("a.pdf", "表格")])
    world.add(2, "报价", sender="lee@example.com", date="2026-09-10T18:00:00Z")
    world.chat(100, "报价 omada", sender="Nora Lin", at="2026-12-16T18:00:00Z")
    world.chat(101, "报价", sender="Lee Wong", at="2026-09-11T18:00:00Z")
    world.matter(1, "报价 omada", at="2026-12-17T18:00:00+00:00")
    world.matter(2, "报价", at="2026-09-12T18:00:00+00:00")
    world.file(1, "报价 omada.docx", at="2026-12-18T18:00:00+00:00")
    world.file(2, "报价.docx", at="2026-09-13T18:00:00+00:00")
    world.person(1, "报价 omada", "a@example.com")
    world.person(2, "报价", "b@example.com")
    return world


@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("报价 -omada", {"mail:2", "teams:2", "matter:2", "file:2", "person:2"}),
        ("报价 上周", {"mail:1", "teams:1", "matter:1", "file:1"}),
        ("报价 9月", {"mail:2", "teams:2", "matter:2", "file:2"}),
        ("报价 after:2026-10-01", {"mail:1", "teams:1", "matter:1", "file:1"}),
        ("报价 -after:2026-10-01", {"mail:2", "teams:2", "matter:2", "file:2"}),
        ("报价 before:2026-09-11", {"mail:2", "teams:2"}),
        ("报价 from:nora", {"mail:1", "teams:1"}),
        ("报价 -from:nora", {"mail:2", "teams:2"}),
        ("报价 来自Nora", {"mail:1", "teams:1"}),
        ("报价 from:nora OR from:lee", {"mail:1", "mail:2", "teams:1", "teams:2"}),
        ("报价 from:nora 9月", set()),
        ("报价 有附件", {"mail:1"}),
        ("报价 in:inbox", {"mail:1", "mail:2"}),
        ("报价 subject:omada", {"mail:1"}),
        ("subject~:omada", {"mail:1"}),
        ("上周", {"mail:1", "teams:1", "matter:1", "file:1"}),
        ("from:nora", {"mail:1", "teams:1"}),
    ],
)
def test_conditions_hold_everywhere(mixed, query, expected):
    timeline = {k for k in expected if not k.startswith("person")}
    data = _search(query)
    assert set(_ids(data)) == timeline
    assert set(_ids(data, "best")) <= expected
    for kind in unified.KINDS:
        tab = _search(query, kind=kind)
        assert set(_ids(tab)) == {k for k in expected if k.startswith(f"{kind}:")}


def test_all_words_are_required_in_every_kind(mixed):
    assert set(_ids(_search("报价 omada"))) == {"mail:1", "teams:1", "matter:1", "file:1"}


def test_single_character_warns_and_finds_nothing(mixed):
    data = _search("报")
    assert (data["items"], data["counts"]["all"]) == ([], 0)
    assert data["query"]["warnings"] == ["cjk_too_short:报"]


# ---------------------------------------------------------------------------
# 未启用、部分失败、参数错误
# ---------------------------------------------------------------------------


def test_disabled_or_missing_sources_are_quietly_empty(mixed):
    app.dependency_overrides[get_settings] = lambda: SimpleNamespace(teams_enabled=False)
    app.dependency_overrides[search_router.library_allowed] = lambda: False
    data = _search("报价")
    assert (data["counts"]["teams"], data["counts"]["file"], data["failed"]) == (0, 0, [])
    assert _search("报价", kinds="mail,matter")["counts"]["person"] == 0


def test_missing_databases_are_not_created(tmp_path, world):
    bare = Mailbox(tmp_path / "bare") if (tmp_path / "bare").mkdir() is None else None
    app.dependency_overrides[get_repository] = lambda: bare.repo
    bare.add(1, "报价")
    data = _search("报价")
    assert (_ids(data), data["failed"]) == (["mail:1"], [])
    assert not list((tmp_path / "bare").glob("teams*")) and not list((tmp_path / "bare").glob("library*"))


def test_one_broken_source_does_not_break_the_rest(mixed, monkeypatch):
    def broken(*_args):
        raise sqlite3.DatabaseError("malformed")

    monkeypatch.setattr(sources, "search_teams", broken)
    data = _search("报价")
    assert data["failed"] == ["teams"]
    assert "mail:1" in _ids(data) and data["counts"]["teams"] == 0
    assert _get("/api/search", q="报价", kinds="teams").status_code == 500


@pytest.mark.parametrize(
    "params", [{"q": ""}, {"q": "  "}, {"q": "报价", "kinds": "mail,nope"}]
)
def test_bad_parameters(world, params):
    response = _get("/api/search", **params)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "E_INVALID_ARG"


def test_unknown_time_zone():
    with pytest.raises(Exception, match="unknown time zone"):
        search_router._now_in("Mars/Base")


def test_library_needs_the_local_token(monkeypatch):
    from src.api import auth

    monkeypatch.setattr(auth, "AUTH_DISABLED", False)
    monkeypatch.setattr(auth, "_LOCAL_API_TOKEN", "secret")

    def allowed(headers: dict) -> bool:
        request = SimpleNamespace(headers=headers, state=SimpleNamespace())
        return asyncio.run(search_router.library_allowed(request))

    assert allowed({auth.LOCAL_TOKEN_HEADER: "secret"})
    assert not allowed({auth.LOCAL_TOKEN_HEADER: "wrong"})
    assert not allowed({"Cf-Access-Jwt-Assertion": "remote"})


# ---------------------------------------------------------------------------
# 断开与并发
# ---------------------------------------------------------------------------

_ENDLESS = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n"


def test_disconnect_interrupts_the_running_query(world, monkeypatch):
    started, stopped = threading.Event(), threading.Event()

    def endless(conn, *_args):
        started.set()
        try:
            conn.execute(_ENDLESS).fetchone()
        finally:
            stopped.set()

    monkeypatch.setattr(sources, "search_mail", endless)

    async def run() -> None:
        sent = False

        async def receive():
            nonlocal sent
            if not sent:
                sent = True
                return {"type": "http.request", "body": b"", "more_body": False}
            while not started.is_set():
                await asyncio.sleep(0.01)
            return {"type": "http.disconnect"}

        async def send(_message):
            return None

        scope = {
            "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "GET",
            "scheme": "http", "path": "/api/search", "raw_path": b"/api/search",
            "query_string": b"q=omada", "root_path": "", "headers": [(b"host", b"test")],
            "client": ("127.0.0.1", 1), "server": ("test", 80),
        }
        await asyncio.wait_for(app(scope, receive, send), 10)

    asyncio.run(run())
    assert stopped.is_set()


def test_slow_search_does_not_block_other_requests(world, monkeypatch):
    """验收 S5。"""
    started, release = threading.Event(), threading.Event()

    def slow(*_args):
        started.set()
        release.wait(5)
        return []

    monkeypatch.setattr(sources, "search_mail", slow)

    async def run() -> None:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            running = asyncio.create_task(client.get("/api/search", params={"q": "omada"}))
            await asyncio.to_thread(started.wait, 5)
            assert (await client.get("/api/health")).status_code == 200
            assert not running.done()
            release.set()
            assert (await running).status_code == 200

    asyncio.run(run())


# ---------------------------------------------------------------------------
# 意思相近
# ---------------------------------------------------------------------------


@pytest.fixture
def lanes(monkeypatch):
    """语义命中由测试指定；默认模型可用。"""
    found = SimpleNamespace(mail=[], file=[], asked=[])

    def lane(kind):
        def run(text, limit):
            found.asked.append((kind, text))
            return getattr(found, kind)[:limit]
        return run

    monkeypatch.setattr(search_router, "_mail_lane", lambda _repo: lane("mail"))
    monkeypatch.setattr(search_router, "_file_lane", lambda: lane("file"))
    return found


def _similar(q: str, **params) -> dict:
    response = _get("/api/search/similar", q=q, **params)
    assert response.status_code == 200, response.text
    return response.json()["data"]


def test_similar_excludes_main_results_and_their_threads(world, lanes):
    world.add(1, "报价", thread="a")
    world.add(2, "价格讨论", thread="a")
    world.add(3, "价格调整", "正文开头", thread="b", sender_name="许嘉宁")
    world.add(4, "回复：价格调整", thread="b")
    world.add(5, "附件", "见附件", attachments=[("x.txt", "报价")])
    world.file(1, "报价.docx")
    world.file(2, "成本.docx", "成本说明")
    lanes.mail = [(1, 0.9), (5, 0.88), (2, 0.85), (3, 0.8), (4, 0.7)]
    lanes.file = [(1, 0.95), (2, 0.75)]
    data = _similar("报价")
    assert (data["available"], data["has_more"]) == (True, False)
    assert _ids(data) == ["mail:3", "file:2"]
    item = data["items"][0]
    assert (item["matched"], _text(item["snippet"]), _text(item["title"])) == (
        "body", "正文开头", "价格调整",
    )


@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("成本", {"mail:1", "mail:2", "file:1", "file:2"}),
        ("成本 上周", {"mail:1", "file:1"}),
        ("成本 from:nora", {"mail:1"}),
        ("成本 -omada", {"mail:2", "file:2"}),
        ("成本 有附件", {"mail:1"}),
        ("上周", set()),
    ],
)
def test_similar_obeys_every_condition(mixed, lanes, query, expected):
    lanes.mail = [(1, 0.9), (2, 0.8)]
    lanes.file = [(1, 0.7), (2, 0.6)]
    assert set(_ids(_similar(query))) == expected


def test_question_goes_to_semantic_search_without_its_conditions(mixed, lanes):
    """验收 Q6：整句提问没有字面命中时，由语义结果回答，时间条件仍然生效。"""
    lanes.mail = [(2, 0.9), (1, 0.8)]
    assert _search("上周谁提到了价格调整")["counts"]["all"] == 0
    assert _ids(_similar("上周谁提到了价格调整")) == ["mail:1"]
    assert lanes.asked[0] == ("mail", "谁提到了价格调整")


def test_similar_limit_and_kinds(mixed, lanes):
    lanes.mail = [(1, 0.9), (2, 0.8)]
    lanes.file = [(1, 0.7)]
    data = _similar("成本", limit=1)
    assert (_ids(data), data["has_more"]) == (["mail:1"], True)
    assert _ids(_similar("成本", kinds="file,person")) == ["file:1"]


def test_similar_without_model(world, monkeypatch):
    monkeypatch.setattr(search_router, "_mail_lane", lambda _repo: None)
    monkeypatch.setattr(search_router, "_file_lane", lambda: None)
    assert _similar("报价") == {"available": False, "items": [], "has_more": False}


def test_file_lane_reads_the_library_vectors(tmp_path, monkeypatch):
    from src.api.routers import library as library_router
    from src.library import service as service_module
    from tests.library.test_embed import FakeEncoder

    service = service_module.LibraryService(str(tmp_path / "library.db"), str(tmp_path / "library"))
    created = service.create_file("my-docs/cost.md", ("这份文档只谈开销与费用。" * 30).encode())
    service.search("开销", mode="fts")  # 触发文本提取。
    monkeypatch.setattr(library_router, "get_library_service", lambda: service)
    monkeypatch.setattr(service_module.E, "load_encoder", lambda _root, **_kw: FakeEncoder())
    monkeypatch.setattr(service_module.E, "model_present", lambda _root: False)
    assert search_router._file_lane() is None
    monkeypatch.setattr(service_module.E, "model_present", lambda _root: True)
    assert search_router._file_lane() is None  # 有模型，但还没有向量。
    service.embed_pending(max_files=8)
    lane = search_router._file_lane()
    assert lane is not None
    [(file_id, score)] = lane("预算", 5)
    assert file_id == created["id"] and score > 0
