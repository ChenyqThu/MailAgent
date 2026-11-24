"""Pydantic response models for `/api/jobs/*` endpoints."""

from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel

JobStatus = Literal[
    "queued",
    "running",
    "succeeded",
    "partial_failure",
    "failed",
    "aborted",
]


class JobEnqueueData(BaseModel):
    """Data payload of `POST /api/jobs`."""

    job_id: int
    status: Literal["queued"] = "queued"
    was_created: bool
    job_type: str
    target_kind: str
    target_key: str


class JobDetailData(BaseModel):
    """Data payload of `GET /api/jobs/{job_id}`."""

    job_id: int
    job_type: str
    target_kind: str
    target_key: str
    status: JobStatus
    progress_done: int
    progress_total: int
    checkpoint_internal_id: Optional[int] = None
    result: Optional[dict[str, Any]] = None
    last_error: Optional[str] = None
    created_at: float
    updated_at: float
    started_at: Optional[float] = None
    finished_at: Optional[float] = None


__all__ = [
    "JobStatus",
    "JobEnqueueData",
    "JobDetailData",
]
