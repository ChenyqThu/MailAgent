"""隐藏 / 改类型 / 标记「我」/ 上下级的撤销: 写端点把旧值带回来, 再把旧值原样写回去,
数据库里那一行就和没动过一样 (更新时间除外)。"""

from __future__ import annotations

import pytest

from tests.contacts.test_contacts_api import (  # noqa: F401  (client 是 fixture)
    _conn,
    _data,
    _seed_contact,
    client,
)


def _row(path, cid):
    with _conn(path) as conn:
        row = dict(conn.execute("SELECT * FROM contact WHERE id=?", (cid,)).fetchone())
    row.pop("updated_at")
    return row


@pytest.fixture
def seeded(client):  # noqa: F811
    http, _, path = client
    for cid, name in ((1, "Alice"), (2, "Boss"), (3, "Carol")):
        _seed_contact(path, cid=cid, name=name, emails=[(f"p{cid}@x.com", 1)])
    return http, path


def test_unhide_undo_restores_the_original_hidden_time(seeded):
    http, path = seeded
    with _conn(path) as conn:
        conn.execute("UPDATE contact SET hidden_at=12345 WHERE id=1")
    before = _row(path, 1)
    result = _data(http.post("/api/contacts/1/hide", json={"hidden": False}))
    assert result == {"hidden": False, "previous_hidden_at": 12345}
    _data(http.post("/api/contacts/1/hide", json={"hidden": True, "hidden_at": 12345}))
    assert _row(path, 1) == before


@pytest.mark.parametrize("locked_at", [None, 777])
def test_kind_undo_restores_kind_and_lock(seeded, locked_at):
    http, path = seeded
    with _conn(path) as conn:
        conn.execute("UPDATE contact SET kind_locked_at=? WHERE id=1", (locked_at,))
    before = _row(path, 1)
    result = _data(http.post("/api/contacts/1/kind", json={"kind": "robot"}))
    assert result["previous_kind"] == "person"
    assert result["previous_kind_locked_at"] == locked_at
    assert _row(path, 1)["kind_locked_at"] not in (None, 777)
    _data(
        http.post(
            "/api/contacts/1/kind", json={"kind": "person", "kind_locked_at": locked_at}
        )
    )
    assert _row(path, 1) == before


def test_kind_without_lock_field_still_locks(seeded):
    http, path = seeded
    _data(http.post("/api/contacts/1/kind", json={"kind": "person"}))
    assert _row(path, 1)["kind_locked_at"] is not None


def test_mark_self_reports_who_was_replaced(seeded):
    http, path = seeded
    first = _data(http.post("/api/contacts/1/self", json={"is_self": True}))
    assert first == {"is_self": True, "previous_self_id": None}
    second = _data(http.post("/api/contacts/2/self", json={"is_self": True}))
    assert second["previous_self_id"] == 1
    _data(http.post("/api/contacts/1/self", json={"is_self": True}))
    assert (_row(path, 1)["is_self"], _row(path, 2)["is_self"]) == (1, 0)
    assert _data(http.post("/api/contacts/1/self", json={"is_self": False})) == {
        "is_self": False,
        "previous_self_id": 1,
    }


@pytest.mark.parametrize("src", ["auto", "manual"])
def test_manager_undo_restores_person_and_source(seeded, src):
    http, path = seeded
    with _conn(path) as conn:
        conn.execute(
            "UPDATE contact SET manager_contact_id=2, manager_src=? WHERE id=1", (src,)
        )
    before = _row(path, 1)
    for next_id in (3, None):
        result = _data(
            http.post("/api/contacts/1/manager", json={"manager_contact_id": next_id})
        )
        assert result["previous_manager"] == {
            "id": 2, "display_name": "Boss", "primary_email": "p2@x.com", "src": src,
        }
        _data(
            http.post(
                "/api/contacts/1/manager",
                json={"manager_contact_id": 2, "manager_src": src},
            )
        )
        assert _row(path, 1) == before


def test_first_manager_reports_no_previous(seeded):
    http, path = seeded
    result = _data(http.post("/api/contacts/1/manager", json={"manager_contact_id": 2}))
    assert result["previous_manager"] is None
    assert _row(path, 1)["manager_src"] == "manual"
