"""CLI `mailagent davmail auth-start / auth-complete` 测试。"""

from __future__ import annotations

from pathlib import Path

from src.mail.davmail_reauth import DEFAULT_FINGERPRINT, decrypt_token, read_token_value
from tests.cli.conftest import extract_last_json_object


def _setup_managed_env(tmp_path: Path, monkeypatch, *, with_db: bool = False) -> Path:
    data_root = tmp_path / "data-root"
    managed_root = data_root / "davmail-managed"
    (managed_root / "config").mkdir(parents=True)
    token_file = managed_root / "token" / "token.dat"
    (managed_root / "config" / "davmail.properties").write_text(
        "davmail.mode=O365Graph\n"
        "davmail.authentication=O365Manual\n"
        "davmail.enableOidc=true\n"
        f"davmail.oauth.tokenFilePath={token_file.as_posix()}\n",
        encoding="utf-8",
    )
    db_path = data_root / "data" / "sync_store.db"
    if with_db:
        from src.mail.sync_store import SyncStore

        db_path.parent.mkdir(parents=True, exist_ok=True)
        SyncStore(str(db_path))

    monkeypatch.setenv("MAILAGENT_DATA_ROOT", str(data_root))
    monkeypatch.setenv("MAILAGENT_ENV_FILE", str(data_root / ".env"))
    monkeypatch.setenv("SYNC_STORE_DB_PATH", str(db_path))
    monkeypatch.setenv("MAILAGENT_BACKEND", "davmail")
    monkeypatch.setenv("DAVMAIL_MANAGED", "true")
    monkeypatch.setenv("DAVMAIL_POC_MODE", "false")
    monkeypatch.setenv("DAVMAIL_POC_CIPHER_KEY", "unit-test-cipher")
    monkeypatch.setenv("USER_EMAIL", "User@Example.COM")
    return token_file


def test_davmail_auth_start_without_env_file_or_db(cli_runner, tmp_path, monkeypatch):
    from src.cli.main import app

    _setup_managed_env(tmp_path, monkeypatch, with_db=False)
    res = cli_runner.invoke(app, ["-o", "json", "davmail", "auth-start"])
    assert res.exit_code == 0, res.output
    payload = extract_last_json_object(res.output)
    assert payload["status"] == "success"
    data = payload["data"]
    assert data["session_id"]
    assert data["is_graph"] is True
    assert data["enable_oidc"] is True
    assert "oauth2/v2.0/authorize" in data["authorize_url"]


def test_davmail_auth_start_rejects_non_davmail(cli_runner, tmp_path, monkeypatch):
    from src.cli.main import app

    _setup_managed_env(tmp_path, monkeypatch, with_db=False)
    monkeypatch.setenv("MAILAGENT_BACKEND", "applescript")
    res = cli_runner.invoke(app, ["-o", "json", "davmail", "auth-start"])
    assert res.exit_code == 2
    payload = extract_last_json_object(res.output)
    assert payload["error"]["code"] == "E_INVALID_ARG"


def test_davmail_auth_complete_reads_stdin_and_tolerates_missing_db(
    cli_runner, tmp_path, monkeypatch
):
    from src.cli.main import app
    from src.mail import davmail_reauth

    token_file = _setup_managed_env(tmp_path, monkeypatch, with_db=False)

    async def fake_exchange(settings, code):
        assert code == "test-auth-code"
        return "refresh-token-xyz"

    monkeypatch.setattr(davmail_reauth, "exchange_code", fake_exchange)
    monkeypatch.setattr(davmail_reauth, "verify_login", lambda cfg: True)

    res = cli_runner.invoke(
        app,
        ["-o", "json", "davmail", "auth-complete"],
        input="urn:ietf:wg:oauth:2.0:oob?code=test-auth-code\n",
    )
    assert res.exit_code == 0, res.output
    payload = extract_last_json_object(res.output)
    assert payload["status"] == "success"
    assert payload["data"] == {
        "ok": True,
        "stage": "done",
        "code": "OK",
        "message": "已恢复，邮件同步会自动继续。",
    }
    enc = read_token_value(token_file, "user@example.com")
    assert enc is not None
    assert decrypt_token(enc, "unit-test-cipher", DEFAULT_FINGERPRINT) == "refresh-token-xyz"


def test_davmail_auth_complete_updates_sync_state_when_db_exists(
    cli_runner, tmp_path, monkeypatch
):
    from src.cli.main import app
    from src.mail import davmail_reauth
    from src.mail.davmail_watchdog import AUTH_LAST_INTERACTIVE_AT_KEY
    from src.mail.sync_store import SyncStore

    _setup_managed_env(tmp_path, monkeypatch, with_db=True)

    async def fake_exchange(settings, code):
        return "refresh-token-db"

    monkeypatch.setattr(davmail_reauth, "exchange_code", fake_exchange)
    monkeypatch.setattr(davmail_reauth, "verify_login", lambda cfg: True)

    res = cli_runner.invoke(
        app,
        ["-o", "json", "davmail", "auth-complete"],
        input="urn:ietf:wg:oauth:2.0:oob?code=code-db\n",
    )
    assert res.exit_code == 0, res.output
    store = SyncStore(str(tmp_path / "data-root" / "data" / "sync_store.db"))
    assert store.get_state(AUTH_LAST_INTERACTIVE_AT_KEY)
