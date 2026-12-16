"""Pydantic response models for `/api/library/*` routes."""

from __future__ import annotations

from typing import Any, Optional

from pydantic import BaseModel, ConfigDict, Field

from src.api.schemas.envelope import ListCoverageFields


class LibraryFolderNodeDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    path: str
    parent_path: Optional[str] = None
    name: str
    mount_id: Optional[int] = None
    file_count: Optional[int] = None


class LibraryMountSummaryDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: int
    label: str
    path: Optional[str] = None
    mode: str
    status: str
    file_count: Optional[int] = None


class LibraryTreeData(BaseModel):
    folders: list[LibraryFolderNodeDto]
    mounts: list[LibraryMountSummaryDto]
    file_count: int


class LibraryFileItemDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: Optional[int] = None
    mount_id: Optional[int] = None
    path: str
    rel_path: Optional[str] = None
    parent_path: Optional[str] = None
    filename: str
    kind: str
    mime: Optional[str] = None
    size_bytes: Optional[int] = None
    mtime: Optional[float] = None
    content_hash: Optional[str] = None
    source: Optional[str] = None
    source_ref: Optional[str] = None
    created_by: Optional[str] = None
    status: str
    text_status: Optional[str] = None
    created_at: Optional[float] = None
    updated_at: Optional[float] = None
    content: Optional[str] = None
    truncated: Optional[bool] = None
    is_utf8: Optional[bool] = None
    is_projection: Optional[bool] = None


class LibraryFolderData(BaseModel):
    model_config = ConfigDict(extra="allow")

    path: str
    mount_id: Optional[int] = None
    is_projection: Optional[bool] = None
    files: list[LibraryFileItemDto]
    folders: list[LibraryFolderNodeDto]
    total: int
    offset: int
    limit: int
    has_more: bool


class LibraryRecentData(BaseModel):
    files: list[LibraryFileItemDto]
    limit: int


class LibrarySearchSemanticStatusDto(BaseModel):
    available: bool
    model: Optional[str] = None
    chunks: int


class LibrarySearchData(ListCoverageFields):
    model_config = ConfigDict(extra="allow")

    query: str
    mode: str
    search_mode: str
    semantic: LibrarySearchSemanticStatusDto
    hits: list[LibraryFileItemDto]
    warnings: list[str] = Field(default_factory=list)
    files_has_more: bool
    attachments_has_more: bool


class LibraryEmbedStatusData(BaseModel):
    model_config = ConfigDict(extra="allow")

    model: dict[str, Any]
    provider: dict[str, Any]
    index: dict[str, Any]
    job: Optional[dict[str, Any]] = None
    email_semantic: Optional[dict[str, Any]] = None


class LibraryEmbedProvidersProbeData(BaseModel):
    servers: list[dict[str, Any]]
    current: dict[str, Any]


class LibraryFileTextData(BaseModel):
    model_config = ConfigDict(extra="allow")

    file_id: Optional[int] = None
    attachment_id: Optional[int] = None
    text_status: str
    markdown: Optional[str] = None
    extractor: Optional[str] = None
    truncated: bool
    source_hash: Optional[str] = None
    content_hash: Optional[str] = None
    stale: Optional[bool] = None
    hint: Optional[str] = None


class LibraryFileImageData(BaseModel):
    available: bool
    media_type: Optional[str] = None
    data: Optional[str] = None
    size_bytes: Optional[int] = None
    hint: Optional[str] = None


class _LibraryFileHistoryBaseDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: int
    file_id: int
    old_hash: Optional[str]
    new_hash: str
    changed_by: str
    change_note: Optional[str]
    session_id: Optional[int]
    message_id: Optional[int]
    created_at: float


class LibraryFileHistoryEntryDto(_LibraryFileHistoryBaseDto):
    snapshot_bytes: int


class LibraryFileHistorySnapshotData(_LibraryFileHistoryBaseDto):
    content_snapshot: str


class LibraryFilePurgeOrTrashData(BaseModel):
    id: int
    purged: bool


class LibraryFolderTrashData(BaseModel):
    path: str
    trashed: int
    removed: bool


class LibraryRescanData(BaseModel):
    scanned: int
    added: int
    updated: int
    missing: int
    elapsed_ms: int


class LibraryMountRecordData(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: int
    label: str
    abs_path: Optional[str] = None
    mode: str
    status: str


class LibraryPreviewTokenData(BaseModel):
    ok: bool
    token: str
    slug: str
    version: int
    entry_path: str
    preview_url: str
    ttl_seconds: int


class LibraryPublishBundleData(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool
    slug: str
    title: str
    version: Optional[Any] = None
    local_version: int
    file_count: int


__all__ = [
    "LibraryEmbedProvidersProbeData",
    "LibraryEmbedStatusData",
    "LibraryFileHistoryEntryDto",
    "LibraryFileHistorySnapshotData",
    "LibraryFileImageData",
    "LibraryFileItemDto",
    "LibraryFilePurgeOrTrashData",
    "LibraryFileTextData",
    "LibraryFolderData",
    "LibraryFolderNodeDto",
    "LibraryMountRecordData",
    "LibraryMountSummaryDto",
    "LibraryPreviewTokenData",
    "LibraryPublishBundleData",
    "LibraryRecentData",
    "LibraryRescanData",
    "LibrarySearchData",
    "LibrarySearchSemanticStatusDto",
    "LibraryTreeData",
]
