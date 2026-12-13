"""compose 收件人补全的通讯录 lane（`EmailRepository.suggest_contacts`）。

远程 web 的 `GET /api/email/contacts` 与桌面 Electron main 的 `email:contactSuggest`
是同一产品行为的两份实现 —— 本文件与 `frontend/tests/main/contact_suggest.test.ts`
覆盖同一批判据（改过名的人显示通讯录名字 / 中文名·formal_name·organization·曾用邮箱
可搜 / 零往来的人也能搜到 / 三类排除 / 主邮箱先于曾用 / 通讯录空或表不存在时
逐字节回到今天的行为）。
"""

from __future__ import annotations

import json
import sqlite3
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from src.mail.sync_store import SyncStore
from src.repository.email_repository import (
    _CONTACT_MERGED_CACHE,
    _CONTACT_SUGGEST_CACHE,
    EmailRepository,
)


# ============================================================
# Fixtures
# ============================================================

_MAILS = [
    # (internal_id, sender, sender_name, to_addr, cc_addr, mailbox, date_received)
    (
        1,
        "Alice <alice@example.com>",
        "Alice A",
        "Me <me@example.com>",
        "",
        "收件箱",
        "2026-06-01T09:00:00+08:00",
    ),
    (
        2,
        "me@example.com",
        "Me",
        "Doe, Jane <jane@example.com>, Bob <bob@example.com>",
        "Project Team <team@example.com>",
        "发件箱",
        "2026-06-10T10:00:00+08:00",
    ),
    (
        3,
        "jane@example.com",
        "Jane Latest",
        "Me <me@example.com>",
        "",
        "收件箱",
        "2026-06-12T12:00:00+08:00",
    ),
    (
        4,
        "me@example.com",
        "Me",
        "Alice Old <alice@example.com>, Bob <bob@example.com>",
        "",
        "发件箱",
        "2026-06-11T08:00:00+08:00",
    ),
    (
        5,
        "me@example.com",
        "Me",
        "Adam <adam@example.com>",
        "",
        "发件箱",
        "2026-06-09T08:00:00+08:00",
    ),
]


def _seed_mail(db: Path) -> None:
    now = time.time()
    conn = sqlite3.connect(str(db))
    try:
        for row in _MAILS:
            internal_id, sender, sender_name, to_addr, cc_addr, mailbox, received = row
            conn.execute(
                """INSERT INTO email_metadata
                   (internal_id, message_id, subject, sender, sender_name, to_addr,
                    cc_addr, date_received, mailbox, is_read, is_flagged, sync_status,
                    retry_count, created_at, updated_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    internal_id,
                    f"<mail-{internal_id}@example.com>",
                    f"subject {internal_id}",
                    sender,
                    sender_name,
                    to_addr,
                    cc_addr,
                    received,
                    mailbox,
                    1,
                    0,
                    "synced",
                    0,
                    now,
                    now,
                ),
            )
        conn.commit()
    finally:
        conn.close()


def _seed_contact(
    conn: sqlite3.Connection,
    *,
    display_name=None,
    formal_name=None,
    organization=None,
    name_variants=None,
    is_self=0,
    hidden_at=None,
    merged_into=None,
    emails=(),
) -> int:
    now = int(time.time() * 1000)
    cur = conn.execute(
        """INSERT INTO contact
           (display_name, formal_name, organization, name_variants_json, kind, is_self,
            hidden_at, merged_into, created_at, updated_at)
           VALUES (?,?,?,?,'person',?,?,?,?,?)""",
        (
            display_name,
            formal_name,
            organization,
            json.dumps(name_variants) if name_variants else None,
            is_self,
            hidden_at,
            merged_into,
            now,
            now,
        ),
    )
    contact_id = int(cur.lastrowid)
    for email, is_primary, former_at in emails:
        conn.execute(
            """INSERT INTO contact_email
               (contact_id, email_normalized, is_primary, former_at, created_at)
               VALUES (?,?,?,?,?)""",
            (contact_id, email, is_primary, former_at, now),
        )
    return contact_id


def _seed_directory(db: Path) -> None:
    """改过名 + 组织 + 曾用邮箱 + 零往来 + 三类排除各一条。"""
    conn = sqlite3.connect(str(db))
    try:
        _seed_contact(
            conn,
            display_name="张三",
            formal_name="Alice Zhang",
            organization="Acme Networks",
            name_variants=["Alice Old"],
            emails=[
                ("alice@example.com", 1, None),
                ("alice.legacy@example.com", 0, 1_700_000_000_000),
            ],
        )
        _seed_contact(
            conn,
            display_name="李四",
            formal_name="Lisi Li",
            organization="Acme Networks",
            emails=[("lisi@example.com", 1, None)],
        )
        _seed_contact(
            conn, display_name="Me", is_self=1, emails=[("me@example.com", 1, None)]
        )
        _seed_contact(
            conn,
            display_name="Project Team",
            hidden_at=1_700_000_000_000,
            emails=[("team@example.com", 1, None)],
        )
        _seed_contact(
            conn,
            display_name="Jane Ghost",
            merged_into=1,
            emails=[("jane.ghost@example.com", 0, None)],
        )
        conn.commit()
    finally:
        conn.close()


@pytest.fixture(autouse=True)
def _clear_contact_cache():
    _CONTACT_SUGGEST_CACHE.clear()
    _CONTACT_MERGED_CACHE.clear()
    yield
    _CONTACT_SUGGEST_CACHE.clear()
    _CONTACT_MERGED_CACHE.clear()


@pytest.fixture
def repo(tmp_path: Path) -> EmailRepository:
    """完整 schema（含通讯录三表），只灌邮件不灌通讯录。"""
    db = tmp_path / "sync_store.db"
    SyncStore(str(db))
    _seed_mail(db)
    return EmailRepository(db_path=str(db))


def _emails(repo: EmailRepository, q: str, **kw) -> list[str]:
    return [item.email for item in repo.suggest_contacts(q, **kw)]


# ============================================================
# 邮件头 lane（无通讯录行 = 今天的行为）
# ============================================================

class TestHistoryLaneUnchanged:
    def test_empty_directory_keeps_history_ranking(self, repo: EmailRepository):
        items = repo.suggest_contacts("", limit=3, exclude="me@example.com")
        assert items[0].email == "bob@example.com"
        assert items[0].score == 6

    def test_missing_directory_tables_do_not_raise(self, tmp_path: Path):
        """老库 / 精简 schema：contact 两表根本不存在 → 与有表但空表逐字节一致。"""
        bare = tmp_path / "bare.db"
        conn = sqlite3.connect(str(bare))
        conn.execute(
            """CREATE TABLE email_metadata (
                   internal_id INTEGER PRIMARY KEY, message_id TEXT, subject TEXT,
                   sender TEXT, sender_name TEXT, to_addr TEXT, cc_addr TEXT,
                   date_received TEXT, mailbox TEXT, is_read INTEGER, is_flagged INTEGER,
                   sync_status TEXT, retry_count INTEGER, created_at REAL, updated_at REAL)"""
        )
        conn.commit()
        conn.close()
        _seed_mail(bare)
        bare_repo = EmailRepository(db_path=str(bare))

        assert [
            (i.email, i.name, i.score)
            for i in bare_repo.suggest_contacts("", limit=10, exclude="me@example.com")
        ] == [
            (i.email, i.name, i.score)
            for i in EmailRepository(
                db_path=str(_full_schema_twin(tmp_path))
            ).suggest_contacts("", limit=10, exclude="me@example.com")
        ]


def _full_schema_twin(tmp_path: Path) -> Path:
    """同样的邮件，但库是完整 schema（通讯录三表存在且为空）。"""
    db = tmp_path / "twin.db"
    SyncStore(str(db))
    _seed_mail(db)
    return db


# ============================================================
# 通讯录 lane
# ============================================================

class TestDirectoryLane:
    def test_directory_display_name_wins(self, repo: EmailRepository, tmp_path: Path):
        _seed_directory(tmp_path / "sync_store.db")
        _CONTACT_SUGGEST_CACHE.clear()

        hit = repo.suggest_contacts("alice@", limit=5, exclude="me@example.com")[0]

        # 邮件头里最后一次见到的名字是 "Alice Old"，通讯录改成了「张三」。
        assert (hit.email, hit.name, hit.score) == ("alice@example.com", "张三", 4)

    def test_searchable_by_directory_fields(
        self, repo: EmailRepository, tmp_path: Path
    ):
        _seed_directory(tmp_path / "sync_store.db")
        _CONTACT_SUGGEST_CACHE.clear()

        assert "alice@example.com" in _emails(repo, "张", limit=10)
        assert "alice@example.com" in _emails(repo, "alice zhang", limit=10)
        acme = _emails(repo, "acme", limit=10)
        assert {"alice@example.com", "lisi@example.com"} <= set(acme)
        # 曾用邮箱按地址也能搜到，且带的是这个人的 display_name。
        former = repo.suggest_contacts("alice.legacy", limit=5)[0]
        assert (former.email, former.name) == ("alice.legacy@example.com", "张三")

    def test_directory_org_rides_along_history_only_has_none(
        self, repo: EmailRepository, tmp_path: Path
    ):
        """organization 只跟着通讯录候选出来（补全行的次要标识）。

        🔴 与 Electron main `handlers/contacts.ts` 的同名断言成对 —— 两侧是同一
        产品行为的两份实现（桌面走 IPC / 远程 web 走 GET /api/email/contacts）。
        """
        _seed_directory(tmp_path / "sync_store.db")
        _CONTACT_SUGGEST_CACHE.clear()

        alice = repo.suggest_contacts("alice@", limit=5, exclude="me@example.com")[0]
        assert alice.org == "Acme Networks"
        # 只在邮件头里出现过的人没有组织可报（不臆造）。
        adam = repo.suggest_contacts("adam", limit=5)[0]
        assert (adam.email, adam.org) == ("adam@example.com", None)

    def test_directory_only_person_is_suggestible(
        self, repo: EmailRepository, tmp_path: Path
    ):
        _seed_directory(tmp_path / "sync_store.db")
        _CONTACT_SUGGEST_CACHE.clear()

        hit = repo.suggest_contacts("李四", limit=5)[0]

        assert (hit.email, hit.name, hit.score, hit.last_seen) == (
            "lisi@example.com",
            "李四",
            0,
            None,
        )

    def test_merged_hidden_self_never_enter_candidates(
        self, repo: EmailRepository, tmp_path: Path
    ):
        _seed_directory(tmp_path / "sync_store.db")
        _CONTACT_SUGGEST_CACHE.clear()

        # 合并墓碑（通讯录侧条目）不出现。
        assert _emails(repo, "jane.ghost", limit=20) == []
        # 隐藏 / 自己：连**邮件头聚合出来的同一地址**也一并压掉（不传 exclude 也不出现）。
        assert _emails(repo, "team", limit=20) == []
        assert _emails(repo, "me@", limit=20) == []

    def test_primary_sorts_before_former(self, repo: EmailRepository, tmp_path: Path):
        _seed_directory(tmp_path / "sync_store.db")
        _CONTACT_SUGGEST_CACHE.clear()

        hits = repo.suggest_contacts("张三", limit=10)

        assert [(h.email, h.name) for h in hits] == [
            ("alice@example.com", "张三"),
            ("alice.legacy@example.com", "张三"),
        ]

    def test_frequent_contact_still_outranks_zero_traffic_directory_hit(
        self, repo: EmailRepository, tmp_path: Path
    ):
        _seed_directory(tmp_path / "sync_store.db")
        _CONTACT_SUGGEST_CACHE.clear()

        emails = _emails(repo, "a", limit=10, exclude="me@example.com")

        assert emails.index("alice@example.com") < emails.index("lisi@example.com")
        assert emails.index("adam@example.com") < emails.index("lisi@example.com")
        assert "lisi@example.com" in emails

    def test_history_cache_clear_also_invalidates_the_merged_lane(
        self, repo: EmailRepository, tmp_path: Path
    ):
        """两份缓存不会各自过期到互相矛盾（合流缓存挂历史列表身份）。"""
        assert repo.suggest_contacts("alice@", limit=5)[0].name == "Alice Old"

        _seed_directory(tmp_path / "sync_store.db")
        _CONTACT_SUGGEST_CACHE.clear()  # 老测试只清这一份

        assert repo.suggest_contacts("alice@", limit=5)[0].name == "张三"

    def test_exclude_still_applies_to_directory_entries(
        self, repo: EmailRepository, tmp_path: Path
    ):
        _seed_directory(tmp_path / "sync_store.db")
        _CONTACT_SUGGEST_CACHE.clear()

        assert _emails(repo, "李四", limit=5, exclude="lisi@example.com") == []


class TestExactAddressFirst:
    def test_full_address_query_ranks_the_exact_match_first(self, tmp_path: Path):
        """打完整地址时，往来更多、只是包含这串地址的人不能排到它前面。"""
        db = tmp_path / "sync_store.db"
        SyncStore(str(db))
        _seed_mail(db)
        now = time.time()
        conn = sqlite3.connect(str(db))
        try:
            rows = [(100 + i, "Wang Li <wang.li@corp.com>") for i in range(5)]
            rows.append((200, "Li <li@corp.com>"))
            for internal_id, to_addr in rows:
                conn.execute(
                    """INSERT INTO email_metadata
                       (internal_id, message_id, subject, sender, sender_name, to_addr,
                        cc_addr, date_received, mailbox, is_read, is_flagged,
                        sync_status, retry_count, created_at, updated_at)
                       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                    (
                        internal_id,
                        f"<mail-{internal_id}@example.com>",
                        "s",
                        "me@example.com",
                        "Me",
                        to_addr,
                        "",
                        "2026-06-15T09:00:00+08:00",
                        "发件箱",
                        1,
                        0,
                        "synced",
                        0,
                        now,
                        now,
                    ),
                )
            conn.commit()
        finally:
            conn.close()
        repo = EmailRepository(db_path=str(db))

        assert _emails(repo, "li@corp.com", limit=5)[:2] == [
            "li@corp.com",
            "wang.li@corp.com",
        ]
        # 大小写不同也算同一个地址。
        assert _emails(repo, "LI@corp.com", limit=5)[0] == "li@corp.com"


class TestContactCacheConcurrencyAndWarmup:
    def test_stale_while_revalidate_returns_stale_immediately_and_refreshes(
        self, repo: EmailRepository, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ):
        assert "bob@example.com" in _emails(repo, "bob", limit=5)

        cache_key = str(repo.db_path.resolve())
        _, old_items = _CONTACT_SUGGEST_CACHE[cache_key]
        _CONTACT_SUGGEST_CACHE[cache_key] = (time.time() - 1.0, old_items)

        conn = sqlite3.connect(str(tmp_path / "sync_store.db"))
        try:
            now = time.time()
            conn.execute(
                """INSERT INTO email_metadata
                   (internal_id, message_id, subject, sender, sender_name, to_addr,
                    cc_addr, date_received, mailbox, is_read, is_flagged, sync_status,
                    retry_count, created_at, updated_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    99,
                    "<mail-99@example.com>",
                    "subject 99",
                    "Zed New <zed.new@example.com>",
                    "Zed New",
                    "Me <me@example.com>",
                    "",
                    "2026-06-15T10:00:00+08:00",
                    "收件箱",
                    0,
                    0,
                    "synced",
                    0,
                    now,
                    now,
                ),
            )
            conn.commit()
        finally:
            conn.close()

        orig_agg = repo._aggregate_contact_suggestions
        allow_refresh = threading.Event()
        refresh_started = threading.Event()

        def gated_agg():
            refresh_started.set()
            assert allow_refresh.wait(timeout=2.0)
            return orig_agg()

        monkeypatch.setattr(repo, "_aggregate_contact_suggestions", gated_agg)

        # Even while background refresh is blocked, caller gets stale hit immediately.
        assert _emails(repo, "zed.new", limit=5) == []
        assert refresh_started.wait(timeout=1.0)
        allow_refresh.set()

        refreshed_hits: list[str] = []
        deadline = time.time() + 2.0
        while time.time() < deadline:
            refreshed_hits = _emails(repo, "zed.new", limit=5)
            if refreshed_hits:
                break
            time.sleep(0.02)
        assert refreshed_hits == ["zed.new@example.com"]

    def test_concurrent_cold_miss_aggregates_once(
        self, repo: EmailRepository, monkeypatch: pytest.MonkeyPatch
    ):
        orig_agg = repo._aggregate_contact_suggestions
        calls = 0
        calls_lock = threading.Lock()

        def counted_agg():
            nonlocal calls
            time.sleep(0.05)
            with calls_lock:
                calls += 1
            return orig_agg()

        monkeypatch.setattr(repo, "_aggregate_contact_suggestions", counted_agg)

        barrier = threading.Barrier(4, timeout=2.0)

        def worker() -> list[str]:
            barrier.wait()
            return _emails(repo, "a", limit=10, exclude="me@example.com")

        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda _: worker(), range(4)))

        assert calls == 1
        assert all(r == results[0] for r in results)
        assert "alice@example.com" in results[0]

    def test_warm_contact_suggest_cache_avoids_cold_db_scan(
        self, repo: EmailRepository, monkeypatch: pytest.MonkeyPatch
    ):
        repo.warm_contact_suggest_cache()

        def fail_rescan():
            raise AssertionError("_aggregate_contact_suggestions should not run after warmup")

        monkeypatch.setattr(repo, "_aggregate_contact_suggestions", fail_rescan)
        assert _emails(repo, "alice", limit=5) == ["alice@example.com"]
