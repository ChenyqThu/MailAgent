"""桌面端启动后台时注入 SYNC_STORE_DB_PATH；后台必须用这个值，不能被 .env 里的旧值盖掉，
否则前端主进程和后台会各读各的数据库文件。"""

from pathlib import Path

from src.config import Config


def test_injected_db_path_wins_over_env_file(monkeypatch, tmp_path: Path):
    env_file = tmp_path / ".env"
    env_file.write_text(f"USER_EMAIL=a@b.com\nSYNC_STORE_DB_PATH={tmp_path}/stale.db\n")
    injected = str(tmp_path / "current.db")
    monkeypatch.setenv("SYNC_STORE_DB_PATH", injected)
    assert Config(_env_file=str(env_file)).sync_store_db_path == injected


def test_env_file_db_path_used_when_not_injected(monkeypatch, tmp_path: Path):
    env_file = tmp_path / ".env"
    env_file.write_text(f"USER_EMAIL=a@b.com\nSYNC_STORE_DB_PATH={tmp_path}/from-file.db\n")
    monkeypatch.delenv("SYNC_STORE_DB_PATH", raising=False)
    assert Config(_env_file=str(env_file)).sync_store_db_path == f"{tmp_path}/from-file.db"
