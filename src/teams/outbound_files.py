"""Stage files the owner already has (library files, email attachments) for a Teams message.

Shared by ``POST /api/teams/attachments/stage-existing`` and the MCP ``teams`` skill.
"""

from __future__ import annotations

import hashlib
from pathlib import Path
from typing import TYPE_CHECKING, Any, Optional

from src.library.service import LibraryError
from src.services.compose_staging import retain_staged, stage_attachment, sweep_stale
from src.teams.outbound import INLINE_IMAGE_MIMES, TeamsOutboundError

if TYPE_CHECKING:
    from src.config import Config

MAX_TEAMS_ATTACHMENT_BYTES = 15 * 1024 * 1024
MAX_TEAMS_ATTACHMENTS = 10
PROPOSAL_ATTACHMENT_TTL_SECONDS = 30 * 24 * 3600


def _too_large(filename: str) -> TeamsOutboundError:
    cap_mb = MAX_TEAMS_ATTACHMENT_BYTES // (1024 * 1024)
    return TeamsOutboundError(
        "E_ATTACHMENT_TOO_LARGE",
        f"{filename!r} is larger than the {cap_mb} MB Teams attachment limit",
        http_status=413,
    )


def _read_library_file(library: Any, file_id: int) -> tuple[str, bytes]:
    try:
        abs_path, filename, _mime, size = library.stream_target(file_id)
    except LibraryError as exc:
        status = 404 if exc.code.endswith("NOT_FOUND") else 409
        raise TeamsOutboundError(exc.code, str(exc), http_status=status) from exc
    if size > MAX_TEAMS_ATTACHMENT_BYTES:
        raise _too_large(filename)
    try:
        return filename, Path(abs_path).read_bytes()
    except OSError as exc:
        raise TeamsOutboundError(
            "E_NOT_FOUND", f"library file {file_id} cannot be read", http_status=404
        ) from exc


def _read_email_attachment(email_repo: Any, attachment_id: int) -> tuple[str, bytes]:
    record = email_repo.get_attachment_record(attachment_id)
    content = email_repo.get_attachment_bytes(attachment_id) if record else None
    if record is None or content is None:
        raise TeamsOutboundError(
            "E_NOT_FOUND", f"email attachment {attachment_id} not found", http_status=404
        )
    return record.filename, content


def stage_existing_file(
    cfg: "Config",
    *,
    library: Any,
    email_repo: Any,
    library_file_id: Optional[int] = None,
    email_attachment_id: Optional[int] = None,
) -> dict[str, Any]:
    """Copy one file into ``compose_staging``; returns the outbound attachment descriptor."""
    if (library_file_id is None) == (email_attachment_id is None):
        raise TeamsOutboundError(
            "E_INVALID_ARG",
            "each attachment needs exactly one of library_file_id or email_attachment_id",
        )
    if library_file_id is not None:
        filename, content = _read_library_file(library, library_file_id)
    else:
        assert email_attachment_id is not None
        filename, content = _read_email_attachment(email_repo, email_attachment_id)
    if not content:
        raise TeamsOutboundError("E_INVALID_ARG", f"{filename!r} is empty")
    if len(content) > MAX_TEAMS_ATTACHMENT_BYTES:
        raise _too_large(filename)

    sweep_stale(cfg)
    staged = stage_attachment(cfg, filename, content)
    return {
        "stageId": staged["stage_id"],
        "sha256": hashlib.sha256(content).hexdigest(),
        "filename": staged["filename"],
        "size": staged["size"],
        "mime": staged["mime"],
    }


def ensure_conversation_accepts(chat_type: str, attachments: list[dict[str, Any]]) -> None:
    """Channels take inline images only; the bridge cannot upload files to a channel."""
    if chat_type != "channel":
        return
    for att in attachments:
        if att["mime"] not in INLINE_IMAGE_MIMES:
            raise TeamsOutboundError(
                "E_CHANNEL_FILE_UNSUPPORTED",
                f"{att['filename']!r} cannot be sent: channels support inline images only",
            )


def retain_proposal_files(cfg: "Config", attachments: list[dict[str, Any]]) -> None:
    """Drafts wait for the owner's review, so their files must outlive the normal staging TTL."""
    for att in attachments:
        retain_staged(cfg, str(att["stageId"]), PROPOSAL_ATTACHMENT_TTL_SECONDS)
