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
    monkeypatch.setenv("MAILAGENT_MANAGED_ONBOARDING_AUTH", "1")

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
    monkeypatch.setenv("MAILAGENT_MANAGED_ONBOARDING_AUTH", "1")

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


def test_davmail_auth_complete_requires_write_auth(cli_runner, tmp_path, monkeypatch):
    from src.cli.main import app
    from src.mail import davmail_reauth

    _setup_managed_env(tmp_path, monkeypatch, with_db=False)
    monkeypatch.delenv("MAILAGENT_MANAGED_ONBOARDING_AUTH", raising=False)
    monkeypatch.delenv("MAILAGENT_CLI_ALLOW_UNAUTH_WRITES", raising=False)
    monkeypatch.delenv("MAILAGENT_CLI_API_KEY", raising=False)

    # 1) Unauthenticated invoke without onboarding guard or API key -> exit 4
    res_unauth = cli_runner.invoke(
        app,
        ["-o", "json", "davmail", "auth-complete"],
        input="urn:ietf:wg:oauth:2.0:oob?code=abc\n",
    )
    assert res_unauth.exit_code == 4

    # 2) Configured MAILAGENT_CLI_API_KEY in .env blocks onboarding bypass if wrong/missing key
    env_file = tmp_path / "data-root" / ".env"
    env_file.write_text("MAILAGENT_CLI_API_KEY=real-secret\n", encoding="utf-8")
    monkeypatch.setenv("MAILAGENT_MANAGED_ONBOARDING_AUTH", "1")
    res_wrong = cli_runner.invoke(
        app,
        ["-o", "json", "davmail", "auth-complete"],
        input="urn:ietf:wg:oauth:2.0:oob?code=abc\n",
    )
    assert res_wrong.exit_code == 4

    # 3) Matching --api-key succeeds
    async def fake_exchange(settings, code):
        return "refresh-token-auth"

    monkeypatch.setattr(davmail_reauth, "exchange_code", fake_exchange)
    monkeypatch.setattr(davmail_reauth, "verify_login", lambda cfg: True)
    res_ok = cli_runner.invoke(
        app,
        ["--api-key", "real-secret", "-o", "json", "davmail", "auth-complete"],
        input="urn:ietf:wg:oauth:2.0:oob?code=abc\n",
    )
    assert res_ok.exit_code == 0, res_ok.output


def test_davmail_auth_complete_stamps_previous_env_account_before_switch(
    cli_runner, tmp_path, monkeypatch
):
    from src.cli.main import app
    from src.mail import davmail_reauth
    from src.mail.sync_store import SyncStore

    _setup_managed_env(tmp_path, monkeypatch, with_db=True)
    data_root = tmp_path / "data-root"
    db_path = data_root / "data" / "sync_store.db"
    store = SyncStore(str(db_path))
    with store._connection() as conn:
        conn.execute(
            "INSERT INTO email_metadata (internal_id, message_id, mailbox, sync_status, account_email) "
            "VALUES (1000000001, 'old@corp.com', 'INBOX', 'synced', NULL)"
        )
        conn.execute(
            "INSERT INTO email_outbox (internal_id, op_type, target, payload_json, status, account_email, created_at, updated_at) "
            "VALUES (1000000001, 'mark_read', 'mailapp', '{}', 'pending', NULL, 1.0, 1.0)"
        )
        conn.commit()

    # .env 仍为旧用户 alice@corp.com，auth-complete 目标为 bob@corp.com
    (data_root / ".env").write_text(
        'USER_EMAIL="Alice@Corp.com"\nMAILAGENT_BACKEND=applescript\n',
        encoding="utf-8",
    )
    monkeypatch.setenv("USER_EMAIL", "bob@corp.com")
    monkeypatch.setenv("MAILAGENT_MANAGED_ONBOARDING_AUTH", "1")

    async def fake_exchange(settings, code):
        return "refresh-token-bob"

    monkeypatch.setattr(davmail_reauth, "exchange_code", fake_exchange)
    monkeypatch.setattr(davmail_reauth, "verify_login", lambda cfg: True)

    res = cli_runner.invoke(
        app,
        ["-o", "json", "davmail", "auth-complete"],
        input="urn:ietf:wg:oauth:2.0:oob?code=bob-code\n",
    )
    assert res.exit_code == 0, res.output
    assert store.get_state("marker_account") == "alice@corp.com"
    assert store.get_state("marker_backend") == "applescript"
    with store._connection() as conn:
        em_acct = conn.execute(
            "SELECT account_email FROM email_metadata WHERE internal_id=1000000001"
        ).fetchone()[0]
        eo_acct = conn.execute(
            "SELECT account_email FROM email_outbox WHERE internal_id=1000000001"
        ).fetchone()[0]
    assert em_acct == "alice@corp.com"
    assert eo_acct == "alice@corp.com"
