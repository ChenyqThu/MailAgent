"""邮件线程订阅的自动关联走事项服务层：提交后广播、版本账本完整、失败不外泄。"""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from src.mail import new_watcher
from src.mail.sync_store import SyncStore
from src.matters.repository import MatterRepository
from src.matters.service import MatterService

NOW = 1_760_000_000_000


def _mutation(version: int, key: str) -> dict:
    return {"expected_version": version, "idempotency_key": key, "source": "desktop_ui"}


def _subscribe(service: MatterService, title: str, key: str) -> dict:
    created = service.create_matter({"title": title}, idempotency_key=f"create-{key}", source="desktop_ui")
    return service.add_resource(
        created["matter"]["public_id"],
        {"provider": "mailagent", "external_key": "thread:thread-1", "kind": "thread", "sub_state": "active"},
        **_mutation(created["version"], f"thread-{key}"),
    )["matter"]


@pytest.fixture
def env(tmp_path):
    path = tmp_path / "watcher.db"
    SyncStore(str(path))
    service = MatterService(MatterRepository(path), clock_ms=lambda: NOW)
    matter = _subscribe(service, "Subscribed", "a")
    watcher = new_watcher.NewWatcher.__new__(new_watcher.NewWatcher)
    watcher.sync_store = SimpleNamespace(db_path=str(path))
    return watcher, service, matter


def _email(subject: str = "New reply") -> SimpleNamespace:
    return SimpleNamespace(thread_id="thread-1", subject=subject)


def _published(mock) -> list[str]:
    return [
        call.kwargs["data"]["public_id"]
        for call in mock.call_args_list
        if call.args and call.args[0] == "matter.changed"
    ]


def _version(service: MatterService, public_id: str) -> int:
    return int(service.get_matter(public_id)["matter"]["version"])


@pytest.mark.asyncio
async def test_stale_base_child_append_rebases_after_autolink(env):
    """自动关联推进了版本，之后拿关联前的版本号追加行动项应自动重放成功，而不是判冲突。"""
    watcher, service, matter = env
    before = _version(service, matter["public_id"])
    await watcher._maybe_link_matter_thread_subscriptions(_email(), 99)
    assert _version(service, matter["public_id"]) == before + 1

    item = service.create_item(
        matter["public_id"],
        {"kind": "action", "title": "回复客户"},
        **_mutation(before, "item-after-autolink"),
    )
    assert item["item"]["title"] == "回复客户"


@pytest.mark.asyncio
async def test_autolink_publishes_matter_changed_once(env):
    watcher, _, matter = env
    with patch("src.matters.service.safe_publish") as publish:
        await watcher._maybe_link_matter_thread_subscriptions(_email(), 99)
    assert _published(publish) == [matter["public_id"]]


@pytest.mark.asyncio
async def test_repeat_autolink_writes_nothing_and_publishes_nothing(env):
    watcher, service, matter = env
    await watcher._maybe_link_matter_thread_subscriptions(_email(), 99)
    version = _version(service, matter["public_id"])
    with service.repository.connect() as conn:
        counts = [
            conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
            for table in ("resource", "matter_resource", "matter_event")
        ]
    with patch("src.matters.service.safe_publish") as publish:
        await watcher._maybe_link_matter_thread_subscriptions(_email(), 99)
    assert _published(publish) == []
    assert _version(service, matter["public_id"]) == version
    with service.repository.connect() as conn:
        assert [
            conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
            for table in ("resource", "matter_resource", "matter_event")
        ] == counts


@pytest.mark.asyncio
async def test_email_already_linked_by_user_is_left_alone(env):
    watcher, service, matter = env
    current = service.add_resource(
        matter["public_id"],
        {"provider": "mailagent", "external_key": "email:99", "kind": "email"},
        **_mutation(matter["version"], "manual-email"),
    )["matter"]
    with patch("src.matters.service.safe_publish") as publish:
        await watcher._maybe_link_matter_thread_subscriptions(_email(), 99)
    assert _published(publish) == []
    assert _version(service, matter["public_id"]) == current["version"]
    with service.repository.connect() as conn:
        assert conn.execute(
            "SELECT COUNT(*) FROM matter_event WHERE source='thread_subscription'"
        ).fetchone()[0] == 0


@pytest.mark.asyncio
async def test_relink_after_unlink_reuses_event_key_without_failing(env):
    """用户取消关联后同一封邮件再次被自动关联：关联恢复、版本推进，事件去重键已用过就不再写。"""
    watcher, service, matter = env
    await watcher._maybe_link_matter_thread_subscriptions(_email(), 99)
    linked = next(
        row for row in service.list_resources(matter["public_id"])
        if row["resource"]["external_key"] == "email:99"
    )
    unlinked = service.unlink_resource(
        matter["public_id"], linked["resource"]["id"],
        **_mutation(_version(service, matter["public_id"]), "unlink-email"),
    )["matter"]
    with patch("src.matters.service.safe_publish") as publish:
        await watcher._maybe_link_matter_thread_subscriptions(_email(), 99)
    assert _published(publish) == [matter["public_id"]]
    assert _version(service, matter["public_id"]) == unlinked["version"] + 1
    assert any(
        row["resource"]["external_key"] == "email:99"
        for row in service.list_resources(matter["public_id"])
    )
    with service.repository.connect() as conn:
        assert conn.execute(
            "SELECT COUNT(*) FROM matter_event WHERE source='thread_subscription'"
        ).fetchone()[0] == 1


@pytest.mark.asyncio
async def test_autolink_rows_match_contract(env):
    watcher, service, matter = env
    before = _version(service, matter["public_id"])
    await watcher._maybe_link_matter_thread_subscriptions(_email("Re: 报价"), 99)
    with service.repository.connect() as conn:
        resource = dict(conn.execute("SELECT * FROM resource WHERE external_key='email:99'").fetchone())
        link = dict(conn.execute(
            "SELECT * FROM matter_resource WHERE resource_id=?", (resource["id"],)
        ).fetchone())
        event = dict(conn.execute(
            "SELECT * FROM matter_event WHERE source='thread_subscription'"
        ).fetchone())
        row = dict(conn.execute("SELECT * FROM matter WHERE id=?", (matter["id"],)).fetchone())

    assert (resource["kind"], resource["provider"], resource["title"], resource["access_policy"]) == (
        "email", "mailagent", "Re: 报价", "allowed",
    )
    assert json.loads(resource["metadata_json"]) == {"internal_id": 99}
    assert (link["matter_id"], link["added_by_kind"], link["sub_state"], link["deleted_at"]) == (
        matter["id"], "system", "none", None,
    )
    assert json.loads(link["provenance_json"]) == {"via": "thread_subscription", "thread_key": "thread:thread-1"}
    assert (
        event["matter_id"], event["kind"], event["actor_kind"], event["actor_id"],
        event["resource_id"], event["dedupe_key"],
    ) == (
        matter["id"], "resource_linked", "system", None,
        resource["id"], f"matter:{matter['id']}:auto_link:email:99",
    )
    payload = json.loads(event["payload_json"])
    assert payload["via"] == "thread_subscription"
    assert payload["thread_key"] == "thread:thread-1"
    # 钩子里的服务用真实时钟：同一笔写入的几个时间戳必须是同一个 now。
    now = event["happened_at"]
    assert now > NOW
    assert {event["created_at"], link["created_at"], resource["created_at"]} == {now}
    assert (row["version"], row["last_activity_at"], row["updated_at"]) == (before + 1, now, now)


@pytest.mark.asyncio
async def test_autolink_does_not_stale_pending_proposals(env):
    """新关联的资料不可能被已有提案引用 —— 自动关联不该把待审提案标成过期。"""
    watcher, service, matter = env
    with service.repository.transaction() as conn:
        conn.execute(
            "INSERT INTO matter_update (matter_id, review_status, summary, anchored_matter_version, "
            "original_proposal_json, changes_json, citations_json, created_by_kind, created_by_id, created_at) "
            "VALUES (?, 'pending', 's', ?, '{}', ?, '[]', 'system', 'teams_digest', ?)",
            (
                matter["id"], matter["version"],
                json.dumps([{"id": "c1", "kind": "field", "target": {"field": "status"}, "after": "active"}]),
                NOW,
            ),
        )
    await watcher._maybe_link_matter_thread_subscriptions(_email(), 99)
    with service.repository.connect() as conn:
        assert conn.execute("SELECT is_stale FROM matter_update").fetchone()[0] == 0


@pytest.mark.asyncio
async def test_service_failure_is_contained_per_matter(env):
    """一个事项写失败：不向外抛、不广播、不留半截行，其余事项照常关联。"""
    watcher, service, first = env
    second = _subscribe(service, "Also subscribed", "b")
    real = MatterService.link_subscribed_thread_email

    def flaky(self, matter_id, **kwargs):
        if matter_id == first["id"]:
            raise RuntimeError("boom")
        return real(self, matter_id, **kwargs)

    with patch.object(MatterService, "link_subscribed_thread_email", flaky), patch(
        "src.matters.service.safe_publish"
    ) as publish:
        await watcher._maybe_link_matter_thread_subscriptions(_email(), 99)
    assert _published(publish) == [second["public_id"]]
    keys = {
        public_id: [row["resource"]["external_key"] for row in service.list_resources(public_id)]
        for public_id in (first["public_id"], second["public_id"])
    }
    assert "email:99" not in keys[first["public_id"]]
    assert "email:99" in keys[second["public_id"]]


@pytest.mark.asyncio
async def test_rollback_inside_transaction_publishes_nothing(env):
    """事务里中途失败（事件已登记待广播）→ 回滚，不广播，也不留下资料关联。"""
    watcher, service, matter = env
    with patch.object(
        MatterRepository, "insert_event", side_effect=RuntimeError("event write failed")
    ), patch("src.matters.service.safe_publish") as publish:
        await watcher._maybe_link_matter_thread_subscriptions(_email(), 99)
    assert _published(publish) == []
    assert all(
        row["resource"]["external_key"] != "email:99"
        for row in service.list_resources(matter["public_id"])
    )
    with service.repository.connect() as conn:
        assert conn.execute(
            "SELECT COUNT(*) FROM matter_event WHERE source='thread_subscription'"
        ).fetchone()[0] == 0
