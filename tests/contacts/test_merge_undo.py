"""撤销联系人合并: 前像逐项还原 / 只撤仍然干净的合并 / 幂等与并发。"""

from __future__ import annotations

import sqlite3
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

import pytest

from src.contacts.repository import ContactRepository
from src.contacts.scanner import run_scan
from src.contacts.service import (
    MERGE_RECORD_RETENTION_MS,
    ContactError,
    mark_email_former,
    merge_contacts,
    set_is_self,
    set_manager,
    set_primary_email,
    undo_merge,
    unmark_email_former,
)
from src.mail.email_address import derive_sender_email
from src.mail.sync_store import SyncStore
from src.matters.service_stakeholders import matter_changes_after_commit

SELF = frozenset({"me@corp.com"})
NOW_MS = 1_800_000_000_000

MAILS = (
    (1, "alice@old.com", "Alice", "me@corp.com", "2026-06-01T08:00:00+00:00", "收件箱"),
    (2, "me@corp.com", "Me", "alice@old.com", "2026-06-03T08:00:00+00:00", "发件箱"),
    (3, "alice@new.com", "Alice Chen", "me@corp.com", "2026-08-10T08:00:00+00:00", "收件箱"),
    (4, "me@corp.com", "Me", "alice@new.com", "2026-08-11T08:00:00+00:00", "发件箱"),
    (5, "alice@alt.com", "Alice Chen", "me@corp.com", "2026-08-12T08:00:00+00:00", "收件箱"),
    (6, "carol@x.com", "Carol", "me@corp.com", "2026-08-12T08:00:00+00:00", "收件箱"),
)


def _rows(db, sql, params=()):
    with sqlite3.connect(db) as conn:
        conn.row_factory = sqlite3.Row
        return [dict(r) for r in conn.execute(sql, params)]


def _state(db):
    """合并会动到的全部事实 (updated_at 除外: 撤销本身也是一次写)。"""
    return {
        "contact": _rows(
            db,
            "SELECT id, manager_contact_id, manager_src, is_self, merged_into, mail_count, "
            "sent_to_count, first_seen_at, last_seen_at FROM contact ORDER BY id",
        ),
        "email": _rows(db, "SELECT * FROM contact_email ORDER BY id"),
        "stakeholder": _rows(
            db, "SELECT id, contact_id, deleted_at FROM matter_stakeholder ORDER BY id"
        ),
    }


@pytest.fixture
def setup(tmp_path):
    """winner 名下一个地址; loser 名下一个主邮箱和一个曾用; loser 被事项 (含软删行)、
    第三人和 winner 的上级引用。"""
    db = str(tmp_path / "sync.db")
    SyncStore(db)
    with sqlite3.connect(db) as conn:
        for internal_id, sender, name, to, date, mailbox in MAILS:
            conn.execute(
                "INSERT INTO email_metadata (internal_id, sender, sender_email, "
                "sender_name, to_addr, date_received, mailbox) VALUES (?,?,?,?,?,?,?)",
                (internal_id, sender, derive_sender_email(sender), name, to, date, mailbox),
            )
        conn.commit()
    run_scan(db, self_addresses=SELF, now_ms=NOW_MS)

    def contact_id(email):
        return _rows(
            db, "SELECT contact_id FROM contact_email WHERE email_normalized=?", (email,)
        )[0]["contact_id"]

    winner, loser, carol = (
        contact_id("alice@old.com"), contact_id("alice@new.com"), contact_id("carol@x.com"),
    )
    repo = ContactRepository(db)
    with repo.transaction() as conn:
        # alt 地址早先已经并进 loser 并标为曾用
        merge_contacts(
            conn, loser, contact_id("alice@alt.com"), now=NOW_MS,
            primary_email="alice@new.com", former_emails=("alice@alt.com",),
            self_addresses=SELF,
        )
        conn.execute(
            "INSERT INTO matter(id, public_id, title, created_at, updated_at) "
            "VALUES (1, 'MAT-0001', 'M', 1, 1)"
        )
        for key, contact, deleted in (
            ("a", loser, None), ("b", loser, 5), ("c", winner, None),
        ):
            conn.execute(
                "INSERT INTO matter_stakeholder (matter_id, person_key, contact_id, "
                "deleted_at, created_at, updated_at) VALUES (1, ?, ?, ?, 1, 1)",
                (key, contact, deleted),
            )
        set_manager(conn, carol, loser, src="auto", now_ms=NOW_MS)
        set_manager(conn, winner, loser, src="manual", now_ms=NOW_MS)
    return repo, db, winner, loser, carol


def _merge(repo, winner, loser, **kwargs):
    options = {"primary_email": "alice@new.com", "former_emails": ("alice@old.com",)}
    options.update(kwargs)
    with matter_changes_after_commit(), repo.transaction() as conn:
        return merge_contacts(
            conn, winner, loser, now=NOW_MS, self_addresses=SELF, **options
        )


def _undo(repo, merge_id, now=NOW_MS + 5):
    with matter_changes_after_commit(), repo.transaction() as conn:
        return undo_merge(conn, merge_id, now=now, self_addresses=SELF)


def _conflict(repo, db, merge_id):
    before = _state(db)
    with pytest.raises(ContactError) as e:
        _undo(repo, merge_id)
    assert e.value.code == "E_CONFLICT"
    assert _state(db) == before, "有冲突时一行都不能动"
    assert _rows(db, "SELECT undone_at FROM contact_merge WHERE id=?", (merge_id,)) == [
        {"undone_at": None}
    ]
    return e.value.data["reasons"]


def test_undo_restores_every_touched_row(setup):
    repo, db, winner, loser, _ = setup
    before = _state(db)
    merge_id = _merge(repo, winner, loser)
    assert _state(db) != before
    result = _undo(repo, merge_id)
    assert _state(db) == before
    assert result == {
        "merge_id": merge_id, "winner_id": winner, "loser_id": loser,
        "undone_at": NOW_MS + 5, "already_undone": False,
    }


def test_undo_recalculates_both_sides_from_the_ledger(setup):
    """合并期间到的信跟着地址走, 撤销后算在 loser 头上, 不是照搬合并前的数字。"""
    repo, db, winner, loser, _ = setup
    merge_id = _merge(repo, winner, loser)
    with sqlite3.connect(db) as conn:
        conn.execute(
            "INSERT INTO email_metadata (internal_id, sender, sender_email, sender_name, "
            "to_addr, date_received, mailbox) VALUES (7, 'me@corp.com', 'me@corp.com', 'Me', "
            "'alice@new.com', '2026-08-13T08:00:00+00:00', '发件箱')"
        )
        conn.commit()
    run_scan(db, self_addresses=SELF, now_ms=NOW_MS)
    _undo(repo, merge_id)
    counts = {
        r["id"]: (r["mail_count"], r["sent_to_count"])
        for r in _rows(db, "SELECT id, mail_count, sent_to_count FROM contact")
    }
    assert counts[winner] == (2, 1)
    assert counts[loser] == (4, 2)


def test_undo_gives_me_back_to_the_loser(setup):
    repo, db, winner, loser, _ = setup
    with repo.transaction() as conn:
        set_is_self(conn, loser, is_self=True, now=NOW_MS)
    merge_id = _merge(repo, winner, loser)
    assert _rows(db, "SELECT id FROM contact WHERE is_self=1") == [{"id": winner}]
    _undo(repo, merge_id)
    assert _rows(db, "SELECT id FROM contact WHERE is_self=1") == [{"id": loser}]


def test_undo_twice_is_idempotent(setup):
    repo, db, winner, loser, _ = setup
    merge_id = _merge(repo, winner, loser)
    _undo(repo, merge_id)
    again_id = _merge(repo, winner, loser)
    merged = _state(db)
    repeat = _undo(repo, merge_id, now=NOW_MS + 99)
    assert repeat["already_undone"] is True and repeat["undone_at"] == NOW_MS + 5
    assert _state(db) == merged, "旧记录的重复撤销不能把后来的合并拆掉"
    assert again_id != merge_id


def test_concurrent_undo_takes_effect_once(setup):
    repo, _, winner, loser, _ = setup
    merge_id = _merge(repo, winner, loser)
    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda _: _undo(repo, merge_id), range(2)))
    assert sorted(r["already_undone"] for r in results) == [False, True]


def test_undo_unknown_record(setup):
    repo, *_ = setup
    with pytest.raises(ContactError) as e:
        _undo(repo, 999)
    assert e.value.code == "E_NOT_FOUND"


def test_undo_conflicts_once_the_winner_was_merged_away(setup):
    repo, db, winner, loser, carol = setup
    merge_id = _merge(repo, winner, loser)
    _merge(repo, carol, winner, primary_email="carol@x.com", former_emails=())
    reasons = _conflict(repo, db, merge_id)
    assert "winner_merged" in reasons and "emails_changed" in reasons


def test_undo_conflicts_once_an_anchor_moved(setup):
    repo, db, winner, loser, carol = setup
    merge_id = _merge(repo, winner, loser)
    with repo.transaction() as conn:
        conn.execute(
            "UPDATE contact_email SET contact_id=? WHERE email_normalized='alice@alt.com'",
            (carol,),
        )
    assert _conflict(repo, db, merge_id) == ["emails_changed"]


def test_undo_conflicts_once_the_email_status_was_edited(setup):
    """合并后用户又改了主邮箱 / 曾用: 还原会盖掉这次编辑, 也可能留下两个主邮箱。"""
    repo, db, winner, loser, _ = setup
    merge_id = _merge(repo, winner, loser)
    with repo.transaction() as conn:
        set_primary_email(conn, winner, "alice@old.com", now=NOW_MS + 1)
        mark_email_former(conn, winner, "alice@new.com", now=NOW_MS + 1)
    assert _conflict(repo, db, merge_id) == ["emails_changed"]


def test_undo_survives_the_merge_dialog_restoring_a_former_email(setup):
    """合并对话框里取消勾选的旧曾用地址, 是合并提交之后才单独恢复在用的 ——
    这一步属于同一次合并, 不能让撤销被自己挡住。"""
    repo, db, winner, loser, _ = setup
    before = _state(db)
    merge_id = _merge(repo, winner, loser)
    with repo.transaction() as conn:
        unmark_email_former(conn, winner, "alice@alt.com", now=NOW_MS + 1)
    _undo(repo, merge_id)
    assert _state(db) == before


def test_undo_conflicts_once_a_former_email_kept_by_the_merge_was_restored(setup):
    """合并时仍勾选为曾用的地址, 对话框不会去恢复它: 之后恢复在用是用户另外的编辑。"""
    repo, db, winner, loser, _ = setup
    with matter_changes_after_commit(), repo.transaction() as conn:
        merge_id = merge_contacts(
            conn, winner, loser, now=NOW_MS + 1, self_addresses=SELF,
            primary_email="alice@new.com",
            former_emails=("alice@old.com", "alice@alt.com"),
        )
    with repo.transaction() as conn:
        unmark_email_former(conn, winner, "alice@alt.com", now=NOW_MS + 2)
    assert _conflict(repo, db, merge_id) == ["emails_changed"]


def test_undo_conflicts_once_a_stakeholder_was_repointed(setup):
    repo, db, winner, loser, carol = setup
    merge_id = _merge(repo, winner, loser)
    with repo.transaction() as conn:
        conn.execute(
            "UPDATE matter_stakeholder SET contact_id=? WHERE person_key='a'", (carol,)
        )
    assert _conflict(repo, db, merge_id) == ["stakeholders_changed"]


@pytest.mark.parametrize("who", ["third_party", "winner"])
def test_undo_conflicts_once_a_manager_was_changed(setup, who):
    repo, db, winner, loser, carol = setup
    merge_id = _merge(repo, winner, loser)
    boss = _rows(
        db, "SELECT contact_id FROM contact_email WHERE email_normalized='me@corp.com'"
    )[0]["contact_id"]
    target = carol if who == "third_party" else winner
    with repo.transaction() as conn:
        set_manager(conn, target, boss, src="manual", now_ms=NOW_MS + 1)
    assert _conflict(repo, db, merge_id) == ["managers_changed"]


def test_undo_conflicts_once_me_was_reassigned(setup):
    repo, db, winner, loser, carol = setup
    with repo.transaction() as conn:
        set_is_self(conn, loser, is_self=True, now=NOW_MS)
    merge_id = _merge(repo, winner, loser)
    with repo.transaction() as conn:
        set_is_self(conn, carol, is_self=True, now=NOW_MS + 1)
    assert _conflict(repo, db, merge_id) == ["self_changed"]


def test_merge_prunes_records_past_retention(setup):
    repo, db, winner, loser, _ = setup
    with repo.transaction() as conn:
        conn.execute("DELETE FROM contact_merge")
        for merged_at in (NOW_MS - MERGE_RECORD_RETENTION_MS - 1, NOW_MS - 1):
            conn.execute(
                "INSERT INTO contact_merge (winner_id, loser_id, snapshot_json, merged_at) "
                "VALUES (1, 2, '{}', ?)",
                (merged_at,),
            )
    _merge(repo, winner, loser)
    assert [r["merged_at"] for r in _rows(db, "SELECT merged_at FROM contact_merge")] == [
        NOW_MS - 1, NOW_MS,
    ]


# ==================== 干系人改挂走事项服务层 ====================


def _published_matters(publish):
    return [
        call.kwargs["data"]["public_id"]
        for call in publish.call_args_list
        if call.args and call.args[0] == "matter.changed"
    ]


def test_merge_publishes_matter_changed_after_commit(setup):
    """合并改挂了 MAT-0001 的干系人：提交后发一条 matter.changed，发的时候别的连接已经读得到。"""
    repo, db, winner, loser, _ = setup
    seen = []

    def publish(event_type, **kwargs):
        seen.append(
            _rows(db, "SELECT contact_id FROM matter_stakeholder WHERE person_key='a'")
        )

    with patch("src.matters.service.safe_publish", side_effect=publish) as spy:
        _merge(repo, winner, loser)
    assert _published_matters(spy) == ["MAT-0001"]
    assert seen == [[{"contact_id": winner}]], "事件先到、库后提交，前端会读到旧值"


def test_undo_publishes_matter_changed(setup):
    repo, db, winner, loser, _ = setup
    merge_id = _merge(repo, winner, loser)
    with patch("src.matters.service.safe_publish") as spy:
        _undo(repo, merge_id)
    assert _published_matters(spy) == ["MAT-0001"]


def test_failed_merge_rolls_back_stakeholders_and_publishes_nothing(setup):
    """合并在改挂干系人之后失败（主邮箱不在 winner 名下）：干系人一行不动，也不发事件。"""
    repo, db, winner, loser, _ = setup
    before = _state(db)
    with patch("src.matters.service.safe_publish") as spy:
        with pytest.raises(ContactError) as e:
            _merge(repo, winner, loser, primary_email="nobody@example.test")
    assert e.value.code == "E_CONTACT_EMAIL_NOT_FOUND"
    assert _state(db) == before
    assert _published_matters(spy) == []


def test_merge_without_the_scope_fails_and_writes_nothing(setup):
    """调用方漏套 matter_changes_after_commit()：直接报错、整笔回滚，不留只写不发的合并。"""
    repo, db, winner, loser, _ = setup
    before = _state(db)
    with pytest.raises(RuntimeError, match="matter_changes_after_commit"):
        with repo.transaction() as conn:
            merge_contacts(conn, winner, loser, now=NOW_MS, self_addresses=SELF)
    assert _state(db) == before


def test_merge_does_not_bump_matter_version_or_log_events(setup):
    """改挂是联系人层面的事实：不撞事项的乐观锁，不进事项时间线。"""
    repo, db, winner, loser, _ = setup
    before = _rows(db, "SELECT version FROM matter WHERE id=1")
    _merge(repo, winner, loser)
    assert _rows(db, "SELECT version FROM matter WHERE id=1") == before
    assert _rows(db, "SELECT COUNT(*) AS n FROM matter_event") == [{"n": 0}]
