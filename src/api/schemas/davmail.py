"""Pydantic response models for `/api/davmail/*` endpoints."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel


class DavMailReauthStartData(BaseModel):
    """Data payload of `POST /api/davmail/reauth/start`."""

    session_id: str
    authorize_url: str
    expires_at: int


DavMailReauthStage = Literal[
    "session",
    "parse",
    "exchange",
    "write",
    "verify",
    "done",
]


class DavMailReauthCompleteData(BaseModel):
    """Data payload of `POST /api/davmail/reauth/complete`."""

    ok: bool
    stage: DavMailReauthStage
    code: str
    message: str


__all__ = [
    "DavMailReauthStartData",
    "DavMailReauthStage",
    "DavMailReauthCompleteData",
]
