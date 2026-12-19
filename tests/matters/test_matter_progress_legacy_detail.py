"""已落库的旧形状进展提案（正文在 progress.detail）：读取时带 body，接受时正文不丢。"""

from __future__ import annotations

import json

from src.mail.sync_store import SyncStore
from src.matters.repository import MatterRepository
from src.matters.service import Actor, MatterService

NOW = 1_760_000_000_000
ME = Actor(kind="user", actor_id="me")


def _setup(tmp_path):
    path = tmp_path / "legacy.db"
    SyncStore(str(path))
    repo = MatterRepository(str(path))
    service = MatterService(repo, clock_ms=lambda: NOW)
    matter = service.create_matter({"title": "t"}, idempotency_key="c", source="test")["matter"]
    return repo, service, matter


def _insert_update(repo, matter, progress: dict) -> int:
    changes = [
        {"id": "legacy-1", "kind": "progress", "progress": progress, "sources": []}
    ]
    with repo.transaction() as conn:
        return repo.insert_update(
            conn,
            {
                "matter_id": matter["id"],
                "review_status": "pending",
                "summary": "s",
                "from_event_id": None,
                "to_event_id": None,
                "anchored_matter_version": matter["version"],
                "original_proposal_json": json.dumps({"changes": changes}),
                "changes_json": json.dumps(changes),
                "citations_json": "[]",
                "confidence": None,
                "agent_run_id": None,
                "created_by_kind": "system",
                "created_by_id": "teams_digest",
                "created_at": NOW,
            },
        )


def _legacy_progress(**extra) -> dict:
    return {
        "kind": "progress",
        "title": "Teams 讨论进展：Phoenix",
        "detail": "旧形状里的正文",
        "happened_at": NOW - 1_000,
        "refs": [],
        **extra,
    }


def test_legacy_detail_is_exposed_as_body_by_detail_and_live_reads(tmp_path):
    repo, service, matter = _setup(tmp_path)
    update_id = _insert_update(repo, matter, _legacy_progress())

    detail = service.get_update_detail(matter["public_id"], update_id)["update"]
    assert detail["changes"][0]["progress"]["body"] == "旧形状里的正文"

    live = service.list_live_updates()["items"][0]["updates"][0]
    assert live["changes"][0]["progress"]["body"] == "旧形状里的正文"


def test_accepting_legacy_detail_proposal_keeps_the_body(tmp_path):
    repo, service, matter = _setup(tmp_path)
    update_id = _insert_update(repo, matter, _legacy_progress())

    service.accept_update(
        matter["public_id"], update_id, idempotency_key="a1", source="test",
        expected_version=matter["version"], actor=ME,
    )

    [progress] = service.list_progress(matter["public_id"])
    assert progress["body"] == "旧形状里的正文"


def test_body_wins_when_both_body_and_detail_are_present(tmp_path):
    repo, service, matter = _setup(tmp_path)
    update_id = _insert_update(repo, matter, _legacy_progress(body="新字段里的正文"))

    detail = service.get_update_detail(matter["public_id"], update_id)["update"]
    assert detail["changes"][0]["progress"]["body"] == "新字段里的正文"

    service.accept_update(
        matter["public_id"], update_id, idempotency_key="a1", source="test",
        expected_version=matter["version"], actor=ME,
    )
    [progress] = service.list_progress(matter["public_id"])
    assert progress["body"] == "新字段里的正文"
