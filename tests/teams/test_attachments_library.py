"""Tests for TeamsBridgeClient.download_sharepoint_file and TeamsAttachmentLibraryService (M6)."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

import httpx
import pytest

from src.library.constants import UPLOAD_MAX_BYTES
from src.library.service import LibraryService
from src.mail.sync_store import SyncStore
from src.teams.attachments_library import TeamsAttachmentLibraryService
from src.teams.bridge_client import TeamsBridgeClient, TeamsBridgeError
from src.teams.db import teams_db_for
from src.teams.repository import TeamsRepository

ACCOUNT_ID = "tid-1:8:orgid:1111"
SELF_MRI = "8:orgid:1111"
PEER_MRI = "8:orgid:2222"
CONV_GROUP = "19:group_abc@thread.v2"
CONV_1ON1 = "19:1111_2222@unq.gbl.spaces"


def _seed_teams_base(sync_path: str) -> TeamsRepository:
    SyncStore(sync_path)
    repo = TeamsRepository(teams_db_for(sync_path))
    repo.upsert_account(
        account_id=ACCOUNT_ID,
        tenant_id="tid-1",
        user_mri=SELF_MRI,
        display_name="Alice",
        now_ms=1_770_000_000_000,
    )
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": CONV_GROUP,
            "chat_type": "group",
            "display_name": "Q4 Launch Team",
            "sync_policy_effective": "full",
            "roster_known": 1,
            "member_count": 3,
            "has_external_members": 0,
        },
        now_ms=1_770_000_000_000,
    )
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": CONV_1ON1,
            "chat_type": "oneOnOne",
            "display_name": "19:1111_2222@unq.gbl.spaces",  # intentionally raw to test cleaning
            "sync_policy_effective": "full",
        },
        now_ms=1_770_000_000_000,
    )
    with repo.db.transaction() as conn:
        conn.execute(
            """
            INSERT INTO teams_person_cache (mri, display_name, email, resolved_at_ms)
            VALUES (?, 'Bob Chen', 'bob@example.com', 1770000000000)
            """,
            (PEER_MRI,),
        )
        conn.execute(
            """
            INSERT INTO teams_conversation_member (account_id, conversation_id, mri, display_name, resolved_at_ms)
            VALUES (?, ?, ?, NULL, 1770000000000)
            """,
            (ACCOUNT_ID, CONV_1ON1, PEER_MRI),
        )
    return repo


def _insert_message_and_attachment(
    repo: TeamsRepository,
    *,
    conversation_id: str,
    message_id: int,
    sent_at_ms: int,
    kind: str = "file",
    name: str | None = "report.pdf",
    mime: str | None = "application/pdf",
    size_bytes: int | None = 128,
    remote_ref: dict | None = None,
    deleted_at_ms: int | None = None,
    cache_state: str = "remote",
    cache_path: str | None = None,
) -> int:
    ref = remote_ref if remote_ref is not None else {
        "objectUrl": f"https://contoso.sharepoint.com/sites/eng/{name or 'file'}",
        "fileName": name,
    }
    with repo.db.transaction() as conn:
        cur = conn.execute(
            """
            INSERT INTO teams_message (
                account_id, conversation_id, message_id, version, kind, message_type,
                sender_mri, sender_name, is_from_me, sent_at_ms, deleted_at_ms,
                content_text, mentions_me, has_attachments, normalizer_version, ingested_at_ms
            ) VALUES (?, ?, ?, 1, 'user', 'RichText/Html', ?, 'Bob Chen', 0, ?, ?, 'see file', 0, 1, 3, ?)
            """,
            (ACCOUNT_ID, conversation_id, message_id, PEER_MRI, sent_at_ms, deleted_at_ms, sent_at_ms),
        )
        msg_rowid = int(cur.lastrowid)
        att_cur = conn.execute(
            """
            INSERT INTO teams_attachment (
                message_rowid, ordinal, kind, name, mime, size_bytes,
                remote_ref_json, cache_state, cache_path
            ) VALUES (?, 0, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                msg_rowid,
                kind,
                name,
                mime,
                size_bytes,
                json.dumps(ref),
                cache_state,
                cache_path,
            ),
        )
        return int(att_cur.lastrowid)


@pytest.mark.asyncio
async def test_bridge_client_download_sharepoint_file_and_errors() -> None:
    seen_bodies: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/internal/v1/files/download"
        assert request.headers.get("X-MailAgent-Local-Token") == "tok-1"
        body = json.loads(request.content.decode("utf-8"))
        seen_bodies.append(body)
        if body.get("shareUrl") == "https://contoso.sharepoint.com/forbidden":
            return httpx.Response(
                403, json={"ok": False, "error": {"code": "FORBIDDEN", "message": "Denied"}}
            )
        if body.get("driveId") == "oversize":
            return httpx.Response(
                413, json={"ok": False, "error": {"code": "INVALID_INPUT", "message": "Too large"}}
            )
        return httpx.Response(
            200,
            content=b"hello-sharepoint-bytes",
            headers={"Content-Type": "text/plain", "X-File-Size": "22"},
        )

    bridge = TeamsBridgeClient(token="tok-1", transport=httpx.MockTransport(handler))
    try:
        data, ctype = await bridge.download_sharepoint_file(
            share_url="https://contoso.sharepoint.com/doc.txt",
            priority="p0",
        )
        assert data == b"hello-sharepoint-bytes"
        assert ctype == "text/plain"
        assert seen_bodies[-1]["priority"] == "p0"
        assert seen_bodies[-1]["maxBytes"] == 15 * 1024 * 1024

        with pytest.raises(TeamsBridgeError) as err403:
            await bridge.download_sharepoint_file(
                share_url="https://contoso.sharepoint.com/forbidden"
            )
        assert err403.value.code == "FORBIDDEN"
        assert err403.value.http_status == 403

        with pytest.raises(TeamsBridgeError) as err413:
            await bridge.download_sharepoint_file(drive_id="oversize", item_id="i1")
        assert err413.value.http_status == 413
    finally:
        await bridge.aclose()


@pytest.mark.asyncio
async def test_archive_pending_files_ingest_skip_and_idempotency(tmp_path: Path) -> None:
    sync_path = str(tmp_path / "sync_store.db")
    repo = _seed_teams_base(sync_path)
    lib_svc = LibraryService(str(tmp_path / "library.db"), str(tmp_path / "library_root"), sync_path)

    # 2026-02-15T12:00:00Z -> UTC 2026-02
    sent_feb_ms = int(datetime(2026, 2, 15, 12, 0, 0, tzinfo=timezone.utc).timestamp() * 1000)

    att_ok = _insert_message_and_attachment(
        repo,
        conversation_id=CONV_GROUP,
        message_id=101,
        sent_at_ms=sent_feb_ms,
        kind="file",
        name="notes/../budget.txt",
        mime="text/plain",
        remote_ref={"objectUrl": "https://contoso.sharepoint.com/sites/eng/budget.txt"},
    )
    att_403 = _insert_message_and_attachment(
        repo,
        conversation_id=CONV_GROUP,
        message_id=102,
        sent_at_ms=sent_feb_ms + 1000,
        kind="file",
        name="secret.pdf",
        remote_ref={"objectUrl": "https://contoso.sharepoint.com/sites/eng/secret.pdf"},
    )
    att_404 = _insert_message_and_attachment(
        repo,
        conversation_id=CONV_GROUP,
        message_id=103,
        sent_at_ms=sent_feb_ms + 2000,
        kind="file",
        name="missing.pdf",
        remote_ref={"objectUrl": "https://contoso.sharepoint.com/sites/eng/missing.pdf"},
    )
    att_oversize_meta = _insert_message_and_attachment(
        repo,
        conversation_id=CONV_GROUP,
        message_id=104,
        sent_at_ms=sent_feb_ms + 3000,
        kind="file",
        name="huge.zip",
        size_bytes=UPLOAD_MAX_BYTES + 1,
        remote_ref={"objectUrl": "https://contoso.sharepoint.com/sites/eng/huge.zip"},
    )
    att_413 = _insert_message_and_attachment(
        repo,
        conversation_id=CONV_GROUP,
        message_id=105,
        sent_at_ms=sent_feb_ms + 4000,
        kind="file",
        name="stream_huge.pdf",
        size_bytes=1024,
        remote_ref={"objectUrl": "https://contoso.sharepoint.com/sites/eng/stream_huge.pdf"},
    )
    att_unsupported = _insert_message_and_attachment(
        repo,
        conversation_id=CONV_GROUP,
        message_id=106,
        sent_at_ms=sent_feb_ms + 5000,
        kind="file",
        name="broken.bin",
        remote_ref={},
    )
    # Inline image should NOT be auto-archived
    att_image = _insert_message_and_attachment(
        repo,
        conversation_id=CONV_GROUP,
        message_id=107,
        sent_at_ms=sent_feb_ms + 6000,
        kind="image",
        name="snap.png",
        mime="image/png",
        remote_ref={"authMode": "skypetoken", "url": "https://us-prod.asyncgw.teams.microsoft.com/v1/objects/1/views/img"},
    )
    # Deleted message attachment should NOT be archived
    att_deleted = _insert_message_and_attachment(
        repo,
        conversation_id=CONV_GROUP,
        message_id=108,
        sent_at_ms=sent_feb_ms + 7000,
        kind="file",
        name="recalled.txt",
        deleted_at_ms=sent_feb_ms + 8000,
    )

    download_calls: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/internal/v1/files/download":
            body = json.loads(request.content.decode("utf-8"))
            download_calls.append(body)
            su = body.get("shareUrl", "")
            if su.endswith("budget.txt"):
                return httpx.Response(
                    200,
                    content=b"Q4 budget line item alpha",
                    headers={"Content-Type": "text/plain"},
                )
            if su.endswith("secret.pdf"):
                return httpx.Response(
                    403, json={"ok": False, "error": {"code": "FORBIDDEN", "message": "No access"}}
                )
            if su.endswith("missing.pdf"):
                return httpx.Response(
                    404, json={"ok": False, "error": {"code": "NOT_FOUND", "message": "Gone"}}
                )
            if su.endswith("stream_huge.pdf"):
                return httpx.Response(
                    413, json={"ok": False, "error": {"code": "INVALID_INPUT", "message": "Oversize"}}
                )
        if request.url.path == "/internal/v1/media/fetch":
            return httpx.Response(
                200, content=b"\x89PNG\r\n\x1a\npngbytes", headers={"Content-Type": "image/png"}
            )
        raise AssertionError(f"Unexpected bridge call: {request.url.path}")

    bridge = TeamsBridgeClient(token="tok-1", transport=httpx.MockTransport(handler))
    svc = TeamsAttachmentLibraryService(repo, bridge, lib_svc)
    try:
        res1 = await svc.archive_pending_files(account_id=ACCOUNT_ID, limit=5)
        assert res1["archived"] == 1
        assert res1["skipped"] == 5
        assert res1["errors"] == 0
        assert len(res1["file_ids"]) == 1

        # Verify all background downloads used priority='p2'
        assert all(c["priority"] == "p2" for c in download_calls)

        # Verify saved file metadata, folder path, created_by, and extracted text in library_text
        fid = res1["file_ids"][0]
        fobj = lib_svc.file(fid)
        assert fobj["source"] == "chat"
        assert fobj["source_ref"] == f"msteams:attachment:{att_ok}"
        assert fobj["created_by"] == "teams_sync"
        assert fobj["parent_path"] == "my-docs/teams-files/2026-02"
        assert fobj["filename"].endswith(".txt")
        assert "/" not in fobj["filename"]
        assert "\\" not in fobj["filename"]
        assert fobj["path"].startswith("my-docs/teams-files/2026-02/")
        text_res = lib_svc.file_text(fid)
        assert text_res["text_status"] == "extracted"
        assert "Q4 budget line item alpha" in (text_res["markdown"] or "")

        # Terminal skip keys recorded
        assert repo.get_sync_state(f"library.att_skip.{att_403}") is not None
        assert repo.get_sync_state(f"library.att_skip.{att_404}") is not None
        assert repo.get_sync_state(f"library.att_skip.{att_oversize_meta}") == "1:oversize"
        assert repo.get_sync_state(f"library.att_skip.{att_413}") is not None
        assert repo.get_sync_state(f"library.att_skip.{att_unsupported}") is not None

        # Image and deleted attachment untouched
        with lib_svc.db.connect() as lconn:
            img_row = lconn.execute(
                "SELECT id FROM library_file WHERE source_ref = ?",
                (f"msteams:attachment:{att_image}",),
            ).fetchone()
            del_row = lconn.execute(
                "SELECT id FROM library_file WHERE source_ref = ?",
                (f"msteams:attachment:{att_deleted}",),
            ).fetchone()
            assert img_row is None
            assert del_row is None

        # 2nd cycle: zero bridge calls (already archived + terminal skipped)
        download_calls.clear()
        res2 = await svc.archive_pending_files(account_id=ACCOUNT_ID, limit=5)
        assert res2 == {"archived": 0, "skipped": 0, "errors": 0, "file_ids": []}
        assert download_calls == []

        # Manual save_attachment_to_library works for inline image (and is idempotent)
        img_saved = await svc.save_attachment_to_library(att_image, created_by="user")
        assert img_saved["already_archived"] is False
        assert img_saved["virtual_path"].startswith("my-docs/teams-files/2026-02/")
        img_saved_again = await svc.save_attachment_to_library(att_image, created_by="user")
        assert img_saved_again["already_archived"] is True
        assert img_saved_again["file_id"] == img_saved["file_id"]

        # Manual save on already-archived file returns already_archived=True with p0 never triggered
        file_again = await svc.save_attachment_to_library(att_ok)
        assert file_again == {
            "file_id": fid,
            "virtual_path": fobj["path"],
            "already_archived": True,
        }
    finally:
        await bridge.aclose()


@pytest.mark.asyncio
async def test_resolve_library_provenance_and_p0_manual_save(tmp_path: Path) -> None:
    sync_path = str(tmp_path / "sync_store.db")
    repo = _seed_teams_base(sync_path)
    lib_svc = LibraryService(str(tmp_path / "library.db"), str(tmp_path / "library_root"), sync_path)

    sent_ms = int(datetime(2026, 3, 1, 8, 0, 0, tzinfo=timezone.utc).timestamp() * 1000)
    att_1on1 = _insert_message_and_attachment(
        repo,
        conversation_id=CONV_1ON1,
        message_id=501,
        sent_at_ms=sent_ms,
        kind="file",
        name="contract.md",
        mime="text/markdown",
        remote_ref={"driveId": "drv-9", "itemId": "itm-9"},
    )

    with repo.db.transaction() as conn:
        tr_cur = conn.execute(
            """
            INSERT INTO teams_transcript (
                account_id, thread_id, recording_start_ms, meeting_title, source, ingested_at_ms
            ) VALUES (?, ?, ?, '19:raw_should_never_leak@thread.v2', 'working_set_files', ?)
            """,
            (ACCOUNT_ID, CONV_GROUP, sent_ms, sent_ms),
        )
        tid = int(tr_cur.lastrowid)

    seen_priorities: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        seen_priorities.append(body["priority"])
        return httpx.Response(200, content=b"# Contract", headers={"Content-Type": "text/markdown"})

    bridge = TeamsBridgeClient(token="tok-1", transport=httpx.MockTransport(handler))
    svc = TeamsAttachmentLibraryService(repo, bridge, lib_svc)
    try:
        saved = await svc.save_attachment_to_library(att_1on1)
        assert saved["already_archived"] is False
        assert seen_priorities == ["p0"]
    finally:
        await bridge.aclose()

    # Attachment provenance resolves 1:1 peer name cleanly without raw 19:/8:orgid:
    prov_att = TeamsAttachmentLibraryService.resolve_library_provenance(
        repo, f"msteams:attachment:{att_1on1}"
    )
    assert prov_att == {
        "kind": "attachment",
        "source_ref": f"msteams:attachment:{att_1on1}",
        "conversation_id": CONV_1ON1,
        "conversation_title": "Bob Chen",
        "chat_type": "oneOnOne",
        "message_id": 501,
        "transcript_id": None,
        "attachment_id": att_1on1,
    }

    # Transcript provenance resolves conversation title cleanly
    prov_tr = TeamsAttachmentLibraryService.resolve_library_provenance(
        repo, f"msteams:transcript:{tid}"
    )
    assert prov_tr == {
        "kind": "transcript",
        "source_ref": f"msteams:transcript:{tid}",
        "conversation_id": CONV_GROUP,
        "conversation_title": "Q4 Launch Team",
        "chat_type": "group",
        "message_id": None,
        "transcript_id": tid,
        "attachment_id": None,
    }

    # Unknown or non-Teams source_ref returns None
    assert TeamsAttachmentLibraryService.resolve_library_provenance(repo, "msteams:attachment:999999") is None
    assert TeamsAttachmentLibraryService.resolve_library_provenance(repo, "msteams:transcript:999999") is None
    assert TeamsAttachmentLibraryService.resolve_library_provenance(repo, "123:msg-1") is None


@pytest.mark.asyncio
async def test_archive_pending_files_policy_gates_and_delete_archived_attachments(
    tmp_path: Path,
) -> None:
    sync_path = str(tmp_path / "sync_store.db")
    repo = _seed_teams_base(sync_path)
    lib_svc = LibraryService(str(tmp_path / "library.db"), str(tmp_path / "library_root"), sync_path)

    # Disallowed conversations for background auto-archiving:
    # 1) sync_policy_effective != 'full'
    # 2) ai_policy == 'disabled'
    # 3) has_external_members == 1
    conv_mentions = "19:mentions_only@thread.v2"
    conv_ai_off = "19:ai_disabled@thread.v2"
    conv_ext = "19:external@thread.v2"
    for cid, sync_pol, ai_pol, has_ext in [
        (conv_mentions, "mentions_only", "enabled", 0),
        (conv_ai_off, "full", "disabled", 0),
        (conv_ext, "full", "enabled", 1),
    ]:
        repo.upsert_conversation(
            {
                "account_id": ACCOUNT_ID,
                "conversation_id": cid,
                "chat_type": "group",
                "display_name": cid,
                "sync_policy_effective": sync_pol,
                "ai_policy": ai_pol,
                "has_external_members": has_ext,
            },
            now_ms=1_770_000_000_000,
        )

    sent_ms = int(datetime(2026, 4, 1, 9, 0, 0, tzinfo=timezone.utc).timestamp() * 1000)
    att_mentions = _insert_message_and_attachment(
        repo,
        conversation_id=conv_mentions,
        message_id=701,
        sent_at_ms=sent_ms,
        name="mentions.txt",
        mime="text/plain",
    )
    att_ai_off = _insert_message_and_attachment(
        repo,
        conversation_id=conv_ai_off,
        message_id=702,
        sent_at_ms=sent_ms,
        name="ai_off.txt",
        mime="text/plain",
    )
    att_ext = _insert_message_and_attachment(
        repo,
        conversation_id=conv_ext,
        message_id=703,
        sent_at_ms=sent_ms,
        name="external.txt",
        mime="text/plain",
    )
    att_ok = _insert_message_and_attachment(
        repo,
        conversation_id=CONV_GROUP,
        message_id=704,
        sent_at_ms=sent_ms,
        name="eligible_secret_token_xyz.txt",
        mime="text/plain",
    )

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        su = body.get("shareUrl", "")
        if su.endswith("eligible_secret_token_xyz.txt"):
            return httpx.Response(
                200,
                content=b"unique_searchable_teams_payload_9911",
                headers={"Content-Type": "text/plain"},
            )
        if su.endswith("ai_off.txt"):
            return httpx.Response(
                200,
                content=b"manual save still works",
                headers={"Content-Type": "text/plain"},
            )
        raise AssertionError(f"Disallowed background download for {su}")

    bridge = TeamsBridgeClient(token="tok-1", transport=httpx.MockTransport(handler))
    svc = TeamsAttachmentLibraryService(repo, bridge, lib_svc)
    try:
        res = await svc.archive_pending_files(account_id=ACCOUNT_ID, limit=10)
        assert res["archived"] == 1
        assert len(res["file_ids"]) == 1
        fid = res["file_ids"][0]

        # Confirm FTS search finds the archived file before purge
        hits_before = lib_svc.search("unique_searchable_teams_payload_9911")["hits"]
        assert any(int(h["id"]) == fid for h in hits_before)

        # Manual save_attachment_to_library still works for ai_off / mentions / external
        manual_res = await svc.save_attachment_to_library(att_ai_off, created_by="user")
        assert manual_res["already_archived"] is False

        # Verify disallowed rows were never auto-archived
        for dis_id in (att_mentions, att_ext):
            with lib_svc.db.connect() as lconn:
                assert (
                    lconn.execute(
                        "SELECT 1 FROM library_file WHERE source_ref = ?",
                        (f"msteams:attachment:{dis_id}",),
                    ).fetchone()
                    is None
                )

        # Purge archived attachment via delete_archived_attachments -> disk, library_file, library_text, FTS5 all gone
        disk_path = Path(lib_svc.root_path) / lib_svc.file(fid)["rel_path"]
        assert disk_path.is_file()
        purged = TeamsAttachmentLibraryService.delete_archived_attachments(lib_svc, [att_ok])
        assert purged == 1
        assert not disk_path.exists()
        assert lib_svc.search("unique_searchable_teams_payload_9911")["hits"] == []
        with lib_svc.db.connect() as lconn:
            assert (
                lconn.execute("SELECT 1 FROM library_file WHERE id = ?", (fid,)).fetchone() is None
            )
            assert (
                lconn.execute("SELECT 1 FROM library_text WHERE file_id = ?", (fid,)).fetchone()
                is None
            )
    finally:
        await bridge.aclose()


@pytest.mark.asyncio
async def test_round2_archive_recall_rollback_and_mark_gone_version_guard(tmp_path: Path) -> None:
    sync_path = str(tmp_path / "sync_store.db")
    repo = _seed_teams_base(sync_path)
    lib_svc = LibraryService(str(tmp_path / "library.db"), str(tmp_path / "library_root"), sync_path)
    sent_ms = 1_770_000_000_000
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": CONV_GROUP,
            "chat_type": "group",
            "display_name": "Group Live",
            "sync_policy_effective": "full",
            "ai_policy": "enabled",
            "has_external_members": 0,
            "member_count": 3,
            "roster_known": 1,
        },
        now_ms=sent_ms,
    )
    att_live = _insert_message_and_attachment(
        repo,
        conversation_id=CONV_GROUP,
        message_id=750,
        sent_at_ms=sent_ms,
        name="race_recall.txt",
        mime="text/plain",
    )

    def handler(request: httpx.Request) -> httpx.Response:
        # Simulate recall/deletion occurring mid-download before archive completes
        repo.mark_message_deleted_local(CONV_GROUP, 750, ACCOUNT_ID)
        return httpx.Response(200, content=b"recalled content", headers={"Content-Type": "text/plain"})

    bridge = TeamsBridgeClient(token="tok-r2", transport=httpx.MockTransport(handler))
    svc = TeamsAttachmentLibraryService(repo, bridge, lib_svc)
    try:
        res = await svc.archive_pending_files(account_id=ACCOUNT_ID, limit=10)
        assert res["archived"] == 0
        assert res["skipped"] == 1
        with lib_svc.db.connect() as lconn:
            assert (
                lconn.execute(
                    "SELECT 1 FROM library_file WHERE source_ref = ?",
                    (f"msteams:attachment:{att_live}",),
                ).fetchone()
                is None
            )

        att_v = _insert_message_and_attachment(
            repo,
            conversation_id=CONV_GROUP,
            message_id=751,
            sent_at_ms=sent_ms + 1000,
            name="versioned.txt",
            mime="text/plain",
        )
        assert (
            repo.mark_attachment_gone(
                att_v, expected_message_version=999999, expected_source_version=1
            )
            is False
        )
        assert repo.get_attachment(att_v)["cache_state"] != "gone"
        assert repo.mark_attachment_gone(att_v, expected_source_version=1) is True
        assert repo.get_attachment(att_v)["cache_state"] == "gone"

        # Verify roster_known=0, member_count=0 is skipped without archiving
        conv_unk = "19:round2_unknown_roster@thread.v2"
        repo.upsert_conversation(
            {
                "account_id": ACCOUNT_ID,
                "conversation_id": conv_unk,
                "chat_type": "group",
                "display_name": "Unknown R2",
                "sync_policy_effective": "full",
                "ai_policy": "enabled",
                "has_external_members": 0,
                "member_count": 0,
                "roster_known": 0,
            },
            now_ms=sent_ms + 2000,
        )
        att_unk = _insert_message_and_attachment(
            repo,
            conversation_id=conv_unk,
            message_id=752,
            sent_at_ms=sent_ms + 2000,
            name="unk_r2.txt",
            mime="text/plain",
        )
        res_unk = await svc.archive_pending_files(account_id=ACCOUNT_ID, limit=10)
        assert res_unk["archived"] == 0
        with lib_svc.db.connect() as lconn:
            assert (
                lconn.execute(
                    "SELECT 1 FROM library_file WHERE source_ref = ?",
                    (f"msteams:attachment:{att_unk}",),
                ).fetchone()
                is None
            )

        # P1-R3-03 + P1-15: _purge_library_attachments(only_file_ids=...) preserves newer archive rows
        att_ver = _insert_message_and_attachment(
            repo,
            conversation_id=CONV_GROUP,
            message_id=753,
            sent_at_ms=sent_ms + 3000,
            name="replacement.txt",
            mime="text/plain",
        )
        repo.set_sync_state(f"library.att_skip.{att_ver}", "1:transient")
        assert svc._list_skipped_attachment_versions().get(att_ver) == 1
        repo.set_sync_state(f"library.att_skip.{att_ver}", "2:transient")
        assert svc._list_skipped_attachment_versions().get(att_ver) == 2

        with lib_svc.db.transaction() as lconn:
            mounts = lib_svc.repo.list_mounts(lconn)
            mount_id = (
                mounts[0]["id"]
                if mounts
                else lib_svc.repo.insert_mount(
                    lconn,
                    label="managed",
                    abs_path=str(tmp_path / "library_root"),
                    mode="rw",
                    added_at=1.0,
                )
            )
            old_fid = lib_svc.repo.insert_file(
                lconn,
                mount_id=mount_id,
                rel_path="my-docs/teams-files/2026-06/old.txt",
                rel_key="my-docs/teams-files/2026-06/old.txt",
                parent_path="my-docs/teams-files/2026-06",
                filename="old.txt",
                kind="text",
                size_bytes=3,
                mtime=1.0,
                content_hash="oldhash",
                source="chat",
                source_ref=f"msteams:attachment:{att_ver}",
                status="present",
                text_status="extracted",
                created_at=1.0,
                updated_at=1.0,
            )
            new_fid = lib_svc.repo.insert_file(
                lconn,
                mount_id=mount_id,
                rel_path="my-docs/teams-files/2026-06/new.txt",
                rel_key="my-docs/teams-files/2026-06/new.txt",
                parent_path="my-docs/teams-files/2026-06",
                filename="new.txt",
                kind="text",
                size_bytes=3,
                mtime=2.0,
                content_hash="newhash",
                source="chat",
                source_ref=f"msteams:attachment:{att_ver}",
                status="present",
                text_status="extracted",
                created_at=2.0,
                updated_at=2.0,
            )
        purged = repo._purge_library_attachments([att_ver], only_file_ids=[old_fid])
        assert purged == 1
        with lib_svc.db.connect() as lconn:
            assert lconn.execute("SELECT 1 FROM library_file WHERE id = ?", (old_fid,)).fetchone() is None
            assert lconn.execute("SELECT 1 FROM library_file WHERE id = ?", (new_fid,)).fetchone() is not None
    finally:
        await bridge.aclose()
