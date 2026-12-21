"""通讯录合并改挂干系人的服务层入口，和它配套的「提交后广播」作用域。

`reassign_stakeholder_contact` 写在调用方的连接和事务里，`matter_changes_after_commit()`
包在调用方事务的外层，负责在提交后发 `matter.changed`。这里钉住作用域本身的语义；
四个真实调用方各自的测试在 `tests/contacts/` 下。
"""

from __future__ import annotations

import sqlite3
import threading
from unittest.mock import patch

import pytest

from src.mail.sync_store import SyncStore
from src.matters.repository import MatterRepository
from src.matters.service import MatterService, _pending_changed
from src.matters.service_stakeholders import matter_changes_after_commit

NOW = 1_760_000_000_000


@pytest.fixture
def db(tmp_path):
    """两个事项各挂一个干系人：MAT-0001 挂联系人 1，MAT-0002 挂联系人 2。"""
    path = str(tmp_path / "reassign.db")
    SyncStore(path)
    with sqlite3.connect(path) as conn:
        for cid in (1, 2, 3):
            conn.execute(
                "INSERT INTO contact (id, display_name, kind, created_at, updated_at) "
                "VALUES (?, ?, 'person', 1, 1)",
                (cid, f"P{cid}"),
            )
        for mid in (1, 2):
            conn.execute(
                "INSERT INTO matter (id, public_id, title, created_at, updated_at) "
                "VALUES (?, ?, 'M', 1, 1)",
                (mid, f"MAT-000{mid}"),
            )
            conn.execute(
                "INSERT INTO matter_stakeholder (id, matter_id, person_key, contact_id, "
                "created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)",
                (mid, mid, f"pk-{mid}", mid),
            )
    return path


def _published(publish) -> list[str]:
    return [
        call.kwargs["data"]["public_id"]
        for call in publish.call_args_list
        if call.args and call.args[0] == "matter.changed"
    ]


def _contact_of(path, stakeholder_id):
    with sqlite3.connect(path) as conn:
        return conn.execute(
            "SELECT contact_id FROM matter_stakeholder WHERE id=?", (stakeholder_id,)
        ).fetchone()[0]


def _reassign(conn, ids, contact_id):
    MatterService.reassign_stakeholder_contact(conn, ids, contact_id=contact_id, now=NOW)


def test_reassign_publishes_only_the_touched_matter_after_commit(db):
    repo = MatterRepository(db)
    seen = []
    with patch(
        "src.matters.service.safe_publish",
        side_effect=lambda *a, **k: seen.append(_contact_of(db, 1)),
    ) as publish:
        with matter_changes_after_commit(), repo.transaction() as conn:
            _reassign(conn, [1], 3)
    assert _published(publish) == ["MAT-0001"]
    assert seen == [3], "发事件时别的连接已经读得到新值"
    assert _contact_of(db, 2) == 2


def test_reassign_outside_the_scope_raises_before_writing(db):
    """有受影响的事项却没套作用域：写之前就报错，事务回滚。"""
    repo = MatterRepository(db)
    with pytest.raises(RuntimeError, match="matter_changes_after_commit"):
        with repo.transaction() as conn:
            _reassign(conn, [1], 3)
    assert _contact_of(db, 1) == 1
    # 没有要改挂的行就没有要刷新的事项，不套作用域也照常通过。
    with repo.transaction() as conn:
        _reassign(conn, [], 3)


def test_scope_discards_on_exception_and_resets(db):
    repo = MatterRepository(db)
    with patch("src.matters.service.safe_publish") as publish:
        with pytest.raises(ValueError):
            with matter_changes_after_commit(), repo.transaction() as conn:
                _reassign(conn, [1], 3)
                raise ValueError("boom")
    assert _published(publish) == []
    assert _contact_of(db, 1) == 1
    assert _pending_changed.get() is None
    # 下一次作用域从空集合开始，不带上一次丢掉的登记。
    with patch("src.matters.service.safe_publish") as publish:
        with matter_changes_after_commit(), repo.transaction() as conn:
            _reassign(conn, [2], 3)
    assert _published(publish) == ["MAT-0002"]
    assert _pending_changed.get() is None


def test_nested_scopes_publish_once_from_the_outermost(db):
    repo = MatterRepository(db)
    with patch("src.matters.service.safe_publish") as publish:
        with matter_changes_after_commit():
            with matter_changes_after_commit(), repo.transaction() as conn:
                _reassign(conn, [1], 3)
            assert _published(publish) == [], "内层退出不发"
            with matter_changes_after_commit(), repo.transaction() as conn:
                _reassign(conn, [1], 2)
            assert _pending_changed.get() == {"MAT-0001"}
    assert _published(publish) == ["MAT-0001"]
    assert _pending_changed.get() is None


def test_scope_nested_inside_a_service_transaction_defers_to_it(db):
    """和 `MatterService._transaction()` 共用待发集合：外层是服务层事务时由它统一发。"""
    service = MatterService(MatterRepository(db), clock_ms=lambda: NOW)
    with patch("src.matters.service.safe_publish") as publish:
        with service._transaction() as conn:
            with matter_changes_after_commit():
                _reassign(conn, [1], 3)
            assert _published(publish) == []
    assert _published(publish) == ["MAT-0001"]


def test_concurrent_scopes_do_not_share_pending_sets(db):
    """两个线程同时开作用域，各发各的（ContextVar 按线程隔离）。"""
    barrier = threading.Barrier(2)
    results: dict[int, set[str]] = {}

    def worker(stakeholder_id):
        repo = MatterRepository(db)
        with matter_changes_after_commit():
            with repo.transaction() as conn:
                _reassign(conn, [stakeholder_id], 3)
            barrier.wait(timeout=5)
            results[stakeholder_id] = set(_pending_changed.get() or ())
            barrier.wait(timeout=5)

    with patch("src.matters.service.safe_publish") as publish:
        threads = [threading.Thread(target=worker, args=(sid,)) for sid in (1, 2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=10)
    assert results == {1: {"MAT-0001"}, 2: {"MAT-0002"}}
    assert sorted(_published(publish)) == ["MAT-0001", "MAT-0002"]
