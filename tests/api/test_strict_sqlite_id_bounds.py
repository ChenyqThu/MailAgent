"""Boundary tests for shared strict SQLite int64 ID and strict bool guards."""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from pydantic import BaseModel, ValidationError

from src.api.app import app
from src.api.auth import verify_cf_access
from src.api.deps import get_settings
from src.api.routers.contacts import get_contact_repository
from src.api.schemas import (
    SQLITE_INT64_MAX,
    StrictBool,
    StrictNonNegativeSQLiteId,
    StrictPositiveSQLiteId,
    is_strict_sqlite_id,
)
from src.api.schemas.contacts import ContactGovernanceProposalRequest, ContactHideRequest, ContactMergeRequest
from src.contacts.repository import ContactRepository
from src.mail.sync_store import SyncStore
from src.today.service import dismiss_replies
from fastapi.testclient import TestClient


class _ProbeModel(BaseModel):
    pos_id: StrictPositiveSQLiteId
    nonneg_id: StrictNonNegativeSQLiteId
    flag: StrictBool


def test_strict_sqlite_id_helper_bounds_and_types():
    assert is_strict_sqlite_id(1) is True
    assert is_strict_sqlite_id(SQLITE_INT64_MAX) is True
    assert is_strict_sqlite_id(0) is False
    assert is_strict_sqlite_id(0, allow_zero=True) is True
    assert is_strict_sqlite_id(-1, allow_zero=True) is False
    assert is_strict_sqlite_id(SQLITE_INT64_MAX + 1, allow_zero=True) is False
    for bad in (True, False, "1", 1.0, None):
        assert is_strict_sqlite_id(bad, allow_zero=True) is False


def test_pydantic_strict_models_reject_coercion_and_int64_overflow():
    valid = _ProbeModel(pos_id=SQLITE_INT64_MAX, nonneg_id=0, flag=True)
    assert valid.pos_id == SQLITE_INT64_MAX

    schema = _ProbeModel.model_json_schema()
    assert schema["properties"]["pos_id"]["minimum"] == 1
    assert schema["properties"]["pos_id"]["maximum"] == SQLITE_INT64_MAX
    assert schema["properties"]["nonneg_id"]["minimum"] == 0
    assert schema["properties"]["nonneg_id"]["maximum"] == SQLITE_INT64_MAX

    for bad_pos in (0, -1, SQLITE_INT64_MAX + 1, True, False, "1", 1.5):
        with pytest.raises(ValidationError):
            _ProbeModel(pos_id=bad_pos, nonneg_id=1, flag=True)  # type: ignore[arg-type]

    for bad_flag in ("true", "false", 1, 0, "1"):
        with pytest.raises(ValidationError):
            _ProbeModel(pos_id=1, nonneg_id=1, flag=bad_flag)  # type: ignore[arg-type]

    with pytest.raises(ValidationError):
        ContactMergeRequest(loser_id=SQLITE_INT64_MAX + 1, primary_email="a@x.com")
    with pytest.raises(ValidationError):
        ContactHideRequest(hidden="true")  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        ContactGovernanceProposalRequest(
            type="identity",
            contact_ids=[0],
            payload={},
            evidence=[{"message_id": "m1", "quote": "q"}],
        )


def test_today_dismiss_rejects_int64_overflow_without_500(tmp_path):
    db = tmp_path / "sync.db"
    SyncStore(str(db))
    with pytest.raises(ValueError, match="int64"):
        dismiss_replies(str(db), [SQLITE_INT64_MAX + 1])

    app.dependency_overrides[verify_cf_access] = lambda: None
    app.dependency_overrides[get_settings] = lambda: SimpleNamespace(sync_store_db_path=str(db))
    try:
        with TestClient(app, raise_server_exceptions=False) as c:
            r = c.post("/api/today/reply/dismiss", json={"internalIds": [SQLITE_INT64_MAX + 1]})
            assert r.status_code == 422
    finally:
        app.dependency_overrides.clear()


def test_email_flag_and_pin_reject_coercive_bool_and_int64_overflow(tmp_path):
    db = tmp_path / "sync.db"
    SyncStore(str(db))
    app.dependency_overrides[verify_cf_access] = lambda: None
    app.dependency_overrides[get_settings] = lambda: SimpleNamespace(sync_store_db_path=str(db))
    try:
        with TestClient(app, raise_server_exceptions=False) as c:
            r_batch_over = c.post(
                "/api/email/flag",
                json={"ids": [SQLITE_INT64_MAX + 1], "isRead": True},
            )
            assert r_batch_over.status_code == 400
            assert r_batch_over.json()["error"]["code"] == "E_INVALID_ARG"

            r_single_over = c.post(
                f"/api/email/{SQLITE_INT64_MAX + 1}/flag",
                json={"isRead": True},
            )
            assert r_single_over.status_code == 400
            assert r_single_over.json()["error"]["code"] == "E_INVALID_ARG"

            r_pin_over = c.post(
                f"/api/email/{SQLITE_INT64_MAX + 1}/pin",
                json={"pinned": True},
            )
            assert r_pin_over.status_code == 400
            assert r_pin_over.json()["error"]["code"] == "E_INVALID_ARG"

            for payload in (
                {"ids": [1], "isRead": "true"},
                {"ids": [1], "isRead": 1},
                {"ids": [1], "isFlagged": "false"},
                {"ids": [1], "isFlagged": 0},
            ):
                r_bool = c.post("/api/email/flag", json=payload)
                assert r_bool.status_code == 400
                assert r_bool.json()["error"]["code"] == "E_INVALID_ARG"
    finally:
        app.dependency_overrides.clear()


def test_contacts_http_endpoints_reject_coercive_bool_and_overflow(tmp_path):
    db = tmp_path / "sync.db"
    SyncStore(str(db))
    app.dependency_overrides[verify_cf_access] = lambda: None
    app.dependency_overrides[get_settings] = lambda: SimpleNamespace(
        sync_store_db_path=str(db), user_email="", self_emails=""
    )
    app.dependency_overrides[get_contact_repository] = lambda: ContactRepository(db)
    try:
        with TestClient(app, raise_server_exceptions=False) as c:
            assert c.post("/api/contacts/1/hide", json={"hidden": "true"}).status_code == 422
            assert c.post("/api/contacts/1/self", json={"is_self": 1}).status_code == 422
            assert (
                c.post(
                    "/api/contacts/1/merge",
                    json={"loser_id": SQLITE_INT64_MAX + 1, "primary_email": "a@x.com"},
                ).status_code
                == 422
            )
            assert (
                c.post(
                    "/api/contacts/1/manager",
                    json={"manager_contact_id": 0},
                ).status_code
                == 422
            )
    finally:
        app.dependency_overrides.clear()
