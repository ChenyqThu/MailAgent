"""Teams 会话摘要 / 会议纪要生成的事项「进展」提案：接受后正文必须落进进展的 body。"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from src.mail.sync_store import SyncStore
from src.matters.repository import MatterRepository
from src.matters.resource_identity import set_teams_resource_resolver
from src.matters.service import Actor, MatterService
from src.teams.db import teams_db_for
from src.teams.digest import TeamsDigestEngine
from src.teams.repository import TeamsRepository
from src.teams.resource_resolver import make_teams_resource_resolver
from src.teams.transcripts import TeamsTranscriptService

NOW = 1_770_000_000_000
ACCOUNT_ID = "tid-1:8:orgid:1111"
CONV_ID = "19:linked_proj@thread.v2"
ME = Actor(kind="user", actor_id="me")


@pytest.fixture
def env(tmp_path: Path):
    sync_path = str(tmp_path / "sync_store.db")
    SyncStore(sync_path)
    repo = TeamsRepository(teams_db_for(sync_path), sync_store_db_path=sync_path)
    repo.upsert_account(
        account_id=ACCOUNT_ID, tenant_id="tid-1", user_mri="8:orgid:1111", display_name="Bob"
    )
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": CONV_ID,
            "chat_type": "group",
            "display_name": "Project Phoenix",
            "sync_policy_effective": "full",
            "ai_policy": "enabled",
        },
        now_ms=NOW,
    )
    matter_repo = MatterRepository(sync_path)
    matter_svc = MatterService(matter_repo, clock_ms=lambda: NOW)
    set_teams_resource_resolver(make_teams_resource_resolver(repo))
    matter = matter_svc.create_matter(
        {"title": "Phoenix Delivery"}, idempotency_key="phx-1", source="desktop_ui"
    )["matter"]
    matter_svc.add_resource(
        matter["public_id"],
        {"provider": "msteams", "kind": "thread", "external_key": f"conv:{CONV_ID}"},
        expected_version=matter["version"],
        idempotency_key="phx-link-1",
        source="desktop_ui",
    )
    try:
        yield repo, matter_repo, matter_svc, matter["public_id"], sync_path
    finally:
        set_teams_resource_resolver(None)


def _stored_progress_spec(matter_repo: MatterRepository) -> dict:
    with matter_repo.connect() as conn:
        raw = conn.execute("SELECT changes_json FROM matter_update").fetchone()[0]
    return json.loads(raw)[0]["progress"]


def _accept_only_update(matter_svc: MatterService, public_id: str) -> dict:
    page = matter_svc.list_updates_page(public_id, review_status="pending")
    assert len(page["items"]) == 1
    version = matter_svc.get_matter(public_id)["matter"]["version"]
    matter_svc.accept_update(
        public_id,
        page["items"][0]["id"],
        expected_version=version,
        idempotency_key="accept-1",
        source="test",
        actor=ME,
    )
    progress = matter_svc.list_progress(public_id)
    assert len(progress) == 1
    return progress[0]


def test_accepting_digest_proposal_keeps_summary_as_progress_body(env) -> None:
    repo, matter_repo, matter_svc, public_id, sync_path = env
    engine = TeamsDigestEngine(repo, matter_repository=matter_repo, sync_store_db_path=sync_path)
    digest = {
        "id": 7,
        "conversation_id": CONV_ID,
        "account_id": ACCOUNT_ID,
        "ai_summary": "里程碑 A 已签收，下周开始 B 阶段联调。",
        "updated_at_ms": NOW - 5_000,
    }

    created = engine.propose_matter_updates_for_digest(digest, now_ms=NOW)
    assert len(created) == 1

    stored = _stored_progress_spec(matter_repo)
    assert "里程碑 A 已签收，下周开始 B 阶段联调。" in stored["body"]
    assert "detail" not in stored

    progress = _accept_only_update(matter_svc, public_id)
    assert "里程碑 A 已签收，下周开始 B 阶段联调。" in (progress["body"] or "")
    assert progress["happened_at"] == NOW - 5_000


def test_accepting_transcript_proposal_keeps_summary_as_progress_body(env) -> None:
    repo, matter_repo, matter_svc, public_id, sync_path = env
    svc = TeamsTranscriptService(repo, matter_repository=matter_repo, sync_store_db_path=sync_path)

    tr = svc.ingest_transcript_payload(
        ACCOUNT_ID,
        CONV_ID,
        {
            "source": "working_set_files",
            "meetingTitle": "Phoenix 周会",
            "recordingStartDateTime": "2026-02-01T10:00:00Z",
            "entries": [
                {
                    "startOffset": "00:00:05.0000000",
                    "endOffset": "00:00:10.0000000",
                    "speakerDisplayName": "Alice",
                    "text": "发布清单已确认。",
                }
            ],
        },
        project_library=False,
        now_ms=NOW,
    )
    assert len(tr["matter_proposals"]) == 1

    stored = _stored_progress_spec(matter_repo)
    assert "Phoenix 周会" in stored["body"]
    assert "detail" not in stored

    progress = _accept_only_update(matter_svc, public_id)
    assert "Phoenix 周会" in (progress["body"] or "")
    assert "1 条发言" in (progress["body"] or "")
