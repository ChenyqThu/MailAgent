"""Pydantic response models for `/api/kos/*` endpoints."""

from __future__ import annotations

from typing import Optional

from pydantic import BaseModel, ConfigDict, Field


class KosHealthSnapshot(BaseModel):
    """Projection of `sync_state` `kos.health.*` keys."""

    model_config = ConfigDict(extra="allow")

    ok: Optional[bool] = None
    checked_at: Optional[float] = None
    detail: Optional[str] = None
    consecutive_failed_rounds: Optional[int] = None


class KosDailyBucket(BaseModel):
    """Per-day ledger ingest bucket."""

    date: str
    pushed: int
    failed: int


class KosStatsData(BaseModel):
    """Data payload of `GET /api/kos/stats` (`extra='allow'` preserves `_source`)."""

    model_config = ConfigDict(extra="allow")

    enabled: bool
    gate: Optional[str] = None
    missing_keys: Optional[list[str]] = None
    days: int
    since_ts: Optional[float] = None
    total: int = 0
    total_all: Optional[int] = None
    by_status: dict[str, int] = Field(default_factory=dict)
    by_status_all: Optional[dict[str, int]] = None
    by_error_code: dict[str, int] = Field(default_factory=dict)
    pending_retry: int = 0
    dead_count: int = 0
    # issue #80 — 近期 synced 却无台账行 (推送从未发起) 的邮件数; 自动对账会补记。
    unledgered_recent: int = 0
    last_success_ts: Optional[float] = None
    health: Optional[KosHealthSnapshot] = None
    daily: list[KosDailyBucket] = Field(default_factory=list)


__all__ = [
    "KosHealthSnapshot",
    "KosDailyBucket",
    "KosStatsData",
]
