"""Tests for transcript markdown sanitization and Library projection safety (M6)."""

from __future__ import annotations

from pathlib import Path

from src.library.service import LibraryService
from src.mail.sync_store import SyncStore
from src.teams.db import teams_db_for
from src.teams.repository import TeamsRepository
from src.teams.transcripts import TeamsTranscriptService, render_transcript_markdown

ACCOUNT_ID = "tid-1:8:orgid:1111"
THREAD_ID = "19:meeting_secret_xyz@thread.v2"


def test_render_transcript_markdown_sanitizes_urls_and_raw_ids() -> None:
    detail = {
        "id": 42,
        "thread_id": THREAD_ID,
        "meeting_title": "Weekly Product Sync",
        "source": "working_set_files",
        "recording_start_ms": 1_770_000_000_000,
        "recording_end_ms": 1_770_001_800_000,
        "document_link": "https://contoso.sharepoint.com/sites/eng/Recordings/video.mp4?token=abc",
        "speakers": ["Alice", "8:orgid:99999999-aaaa-bbbb-cccc-111111111111"],
        "entries": [
            {
                "start_offset_ms": 5000,
                "speaker_name": "Alice",
                "text": "Let's finalize the release checklist.",
            },
            {
                "start_offset_ms": 12000,
                "speaker_name": "8:orgid:99999999-aaaa-bbbb-cccc-111111111111",
                "text": "Sounds good.",
            },
        ],
    }

    md = render_transcript_markdown(detail)
    assert "# Weekly Product Sync" in md
    assert "msteams:transcript:42" in md
    assert "Let's finalize the release checklist." in md

    # Zero leakage of raw SharePoint/AMS URLs or raw 19:/8:orgid: identifiers
    assert "sharepoint.com" not in md
    assert "asyncgw" not in md
    assert THREAD_ID not in md
    assert "19:" not in md
    assert "8:orgid:" not in md
    assert "Source Link" not in md
    assert "Thread ID" not in md


def test_render_transcript_markdown_cleans_raw_meeting_title() -> None:
    detail = {
        "id": 7,
        "thread_id": THREAD_ID,
        "meeting_title": "19:meeting_secret_xyz@thread.v2",
        "source": "ams_vtt",
        "recording_start_ms": 1_770_000_000_000,
        "document_link": "https://us-prod.asyncgw.teams.microsoft.com/v1/objects/abc/views/vtt",
        "speakers": [],
        "entries": [],
    }
    md = render_transcript_markdown(detail)
    assert "# Teams Meeting Transcript" in md
    assert "19:" not in md
    assert "asyncgw" not in md


def test_transcript_projection_to_library_keeps_source_chat_and_clean_markdown(
    tmp_path: Path,
) -> None:
    sync_path = str(tmp_path / "sync_store.db")
    SyncStore(sync_path)
    repo = TeamsRepository(teams_db_for(sync_path))
    repo.upsert_account(
        account_id=ACCOUNT_ID,
        tenant_id="tid-1",
        user_mri="8:orgid:1111",
        display_name="Alice",
        now_ms=1_770_000_000_000,
    )
    lib_svc = LibraryService(str(tmp_path / "library.db"), str(tmp_path / "library_root"), sync_path)
    svc = TeamsTranscriptService(repo, library_service=lib_svc, sync_store_db_path=sync_path)

    tr = svc.ingest_transcript_payload(
        ACCOUNT_ID,
        THREAD_ID,
        {
            "source": "working_set_files",
            "meetingTitle": "Architecture Review",
            "documentLink": "https://tplinkglobal.sharepoint.com/sites/arch/rec.mp4",
            "recordingStartDateTime": "2026-02-01T10:00:00Z",
            "entries": [
                {
                    "startOffset": "00:00:05.0000000",
                    "endOffset": "00:00:10.0000000",
                    "speakerDisplayName": "Alice",
                    "text": "Review passed.",
                }
            ],
        },
        propose_matter_update=False,
    )

    fid = int(tr["library_file_id"])
    lib_file = lib_svc.file(fid)
    assert lib_file["source"] == "chat"
    assert lib_file["source_ref"] == f"msteams:transcript:{tr['id']}"
    assert lib_file["parent_path"] == "my-docs/teams-transcripts"
    content = lib_file["content"] or ""
    assert "sharepoint.com" not in content
    assert "19:" not in content
    assert "Review passed." in content
