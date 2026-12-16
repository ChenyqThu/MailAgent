"""Tests for TeamsPeopleResolver (100/batch, 30d TTL cache, idempotent contact projection)."""

from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any

import httpx
import pytest

from src.mail.sync_store_schema import CONTACT_INDEX_DDLS, CONTACT_TABLE_DDLS
from src.teams.bridge_client import TeamsBridgeClient
from src.teams.constants import PERSON_CACHE_TTL_MS
from src.teams.db import TeamsDb
from src.teams.people_resolver import TeamsPeopleResolver
from src.teams.repository import TeamsRepository


def _create_contacts_db(db_path: Path) -> None:
    conn = sqlite3.connect(db_path)
    try:
        conn.execute("PRAGMA foreign_keys = ON")
        # Create minimal email_metadata stub because contact_email_link references it
        conn.execute("CREATE TABLE IF NOT EXISTS email_metadata (internal_id INTEGER PRIMARY KEY)")
        for ddl in CONTACT_TABLE_DDLS:
            conn.execute(ddl)
        for ddl in CONTACT_INDEX_DDLS:
            conn.execute(ddl)
        conn.commit()
    finally:
        conn.close()


@pytest.mark.asyncio
async def test_people_resolver_batches_max_100_and_respects_30d_cache(tmp_path: Path) -> None:
    batches_seen: list[list[str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        import json

        body = json.loads(request.content.decode("utf-8"))
        mris = body["mris"]
        batches_seen.append(mris)
        profiles = [
            {
                "mri": m,
                "objectId": f"oid-{idx}",
                "displayName": f"User {m.split(':')[-1]}",
                "email": f"u{m.split(':')[-1]}@example.com",
                "companyName": "Omada",
                "department": "R&D",
                "jobTitle": "Engineer",
            }
            for idx, m in enumerate(mris)
        ]
        return httpx.Response(200, json={"ok": True, "data": {"profiles": profiles}})

    bridge = TeamsBridgeClient(token="tok", transport=httpx.MockTransport(handler))
    repo = TeamsRepository(TeamsDb(str(tmp_path / "teams_store.db")))
    sync_db = tmp_path / "sync_store.db"
    _create_contacts_db(sync_db)

    resolver = TeamsPeopleResolver(repo, bridge, sync_store_db_path=str(sync_db))

    mris = [f"8:orgid:{i:04d}" for i in range(250)]
    now = 1_770_000_000_000
    resolved = await resolver.resolve_mris(mris, now_ms=now)
    assert len(resolved) == 250
    assert [len(b) for b in batches_seen] == [100, 100, 50]

    # Within 30 days -> 0 bridge calls
    batches_seen.clear()
    resolved_cached = await resolver.resolve_mris(mris[:20], now_ms=now + 10 * 86_400_000)
    assert len(resolved_cached) == 20
    assert batches_seen == []

    # After 30 days -> refreshes
    resolved_expired = await resolver.resolve_mris(
        mris[:2], now_ms=now + PERSON_CACHE_TTL_MS + 1000
    )
    assert len(resolved_expired) == 2
    assert [len(b) for b in batches_seen] == [2]
    await bridge.aclose()


def test_project_to_contacts_idempotent_and_respects_locks(tmp_path: Path) -> None:
    sync_db = tmp_path / "sync_store.db"
    _create_contacts_db(sync_db)
    # Pre-seed an existing contact with a locked display_name
    with sqlite3.connect(sync_db) as conn:
        conn.execute(
            "INSERT INTO contact (id, display_name, identity_locks_json, created_at, updated_at) "
            "VALUES (10, 'Custom Name', '{\"display_name\": 1}', 100, 100)"
        )
        conn.execute(
            "INSERT INTO contact_email (contact_id, email_normalized, is_primary, created_at) "
            "VALUES (10, 'alice@example.com', 1, 100)"
        )
        conn.commit()

    repo = TeamsRepository(TeamsDb(str(tmp_path / "teams_store.db")))
    resolver = TeamsPeopleResolver(repo, sync_store_db_path=str(sync_db))

    profiles: list[dict[str, Any]] = [
        {
            "mri": "8:orgid:alice",
            "email": "ALICE@example.com",
            "display_name": "Alice Chen",
            "company_name": "TP-Link",
            "department": "Cloud",
            "job_title": "Staff Eng",
        },
        {
            "mri": "8:orgid:bob",
            "email": "bob@example.com",
            "display_name": "Bob Li",
            "company_name": "TP-Link",
            "department": "Infra",
            "job_title": "PM",
        },
    ]

    first = resolver.project_to_contacts(profiles, now_ms=5000)
    assert first["8:orgid:alice"] == 10
    bob_id = first["8:orgid:bob"]
    assert bob_id != 10

    # Second run is idempotent -> same IDs, no duplicate contacts
    second = resolver.project_to_contacts(profiles, now_ms=6000)
    assert second == first

    with sqlite3.connect(sync_db) as conn:
        conn.row_factory = sqlite3.Row
        alice = conn.execute("SELECT * FROM contact WHERE id = 10").fetchone()
        assert alice["display_name"] == "Custom Name"  # locked name preserved
        assert alice["organization"] == "TP-Link"  # NULL filled
        assert alice["department"] == "Cloud"
        assert conn.execute("SELECT COUNT(*) FROM contact").fetchone()[0] == 2
