"""Real authenticated transport and SQLite persistence for reply decisions."""
import json
import sqlite3
from types import SimpleNamespace

from fastapi.testclient import TestClient

from src.api.app import app
from src.api.deps import get_settings
from src.api.routers.agent_runs import _run_history_item
from src.sync.async_jobs import AsyncJobRepository
from tests.repository.test_email_repository import fresh_db, _insert_metadata


def test_reply_decisions_validate_and_undo_over_http(fresh_db):
    _insert_metadata(fresh_db, 1)
    app.dependency_overrides[get_settings] = lambda: SimpleNamespace(sync_store_db_path=str(fresh_db))
    try:
        with TestClient(app, raise_server_exceptions=False) as client:
            for ids in ([], [True], [-1], ['1']):
                response = client.post('/api/today/reply/dismiss', json={'internalIds': ids})
                assert response.status_code in (400, 422)
            response = client.post('/api/today/reply/dismiss', json={'internalIds': [1]})
            assert response.status_code == 200
            operation = response.json()['data']['operationId']
            undone = client.post('/api/today/reply/undo', json={'operationId': operation})
            assert undone.status_code == 200
            assert undone.json()['data']['operationId'] == operation
    finally:
        app.dependency_overrides.pop(get_settings, None)


def _failed_rows(db_path) -> tuple[int, int, int]:
    """一条没做成的运行（result_json 为 NULL）、一条做成的运行、一条没做成的派发。"""
    with sqlite3.connect(db_path) as conn:
        failed, done = (
            conn.execute(
                "INSERT INTO async_jobs (job_type, target_key, status, created_at, updated_at, "
                "finished_at, last_error) VALUES ('agent_run', 'agent-x', ?, 100, 100, 100, ?)",
                (status, error),
            ).lastrowid
            for status, error in (("failed", "E_SPEC_AGENT_INVALID"), ("succeeded", None))
        )
        conn.execute("PRAGMA foreign_keys=OFF")
        dispatch = conn.execute(
            "INSERT INTO matter_item_dispatch (matter_id, item_id, state, executor_kind, "
            "executor_id, exec_profile, error_json, created_by_kind, dispatched_at, created_at, "
            "updated_at, idempotency_key) VALUES (1, 1, 'failed', 'agent', 'matter_followup', "
            "'propose_only', '{\"code\": \"E_BUDGET_TIME\"}', 'user', 1, 1, 1, 'k')"
        ).lastrowid
    return failed, done, dispatch


def test_dismissing_a_failure_is_remembered_and_can_be_undone(fresh_db):
    failed, done, dispatch = _failed_rows(fresh_db)
    app.dependency_overrides[get_settings] = lambda: SimpleNamespace(sync_store_db_path=str(fresh_db))

    def run_item():
        return _run_history_item(AsyncJobRepository(str(fresh_db)).get(failed))

    def dispatch_error():
        with sqlite3.connect(fresh_db) as conn:
            return json.loads(
                conn.execute(
                    "SELECT error_json FROM matter_item_dispatch WHERE id=?", (dispatch,)
                ).fetchone()[0]
            )

    try:
        with TestClient(app, raise_server_exceptions=False) as client:
            def post(source, row_id, dismissed):
                return client.post(
                    "/api/today/failure/dismiss",
                    json={"source": source, "id": row_id, "dismissed": dismissed},
                )

            assert post("run", failed, True).json()["data"] == {"dismissed": True}
            assert run_item()["dismissedAt"] > 0
            assert run_item()["state"] == "failed"
            assert post("run", failed, False).status_code == 200
            assert run_item()["dismissedAt"] is None

            assert post("dispatch", dispatch, True).status_code == 200
            assert dispatch_error()["code"] == "E_BUDGET_TIME"
            assert dispatch_error()["dismissed_at"] > 0
            assert post("dispatch", dispatch, False).status_code == 200
            assert dispatch_error() == {"code": "E_BUDGET_TIME"}

            # 做成的、不存在的都不能忽略。
            assert post("run", done, True).status_code == 404
            assert post("run", 9999, True).status_code == 404
            assert post("other", failed, True).status_code == 422
    finally:
        app.dependency_overrides.pop(get_settings, None)
