"""语义索引按变化记录增量处理：水位、优先级、中途退出、换模型、删除和每日核对。"""

from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone

import numpy as np
import pytest

from src.mail.sync_store import SyncStore
from src.repository.email_models import BodyPayload
from src.repository.email_repository import EmailRepository
from src.semantic import service as semantic_service
from src.semantic.service import SemanticIndexService

RECENT = datetime.now(timezone.utc) - timedelta(days=1)
OLD = datetime.now(timezone.utc) - timedelta(days=400)


class _Encoder:
    def __init__(self) -> None:
        self.texts: list[str] = []
        self.fail = False

    def encode(self, texts, **_kw):
        if self.fail:
            raise RuntimeError("encoder down")
        self.texts.extend(texts)
        return np.ones((len(texts), 256), dtype=np.float32) / 16.0


class _Manager:
    def __init__(self) -> None:
        self.encoder = _Encoder()
        self.model = "model-a"

    def is_available(self, *_a) -> bool:
        return True

    def get_provider(self, *_a):
        return self.encoder

    def active_model_id(self) -> str:
        return self.model


class Box:
    def __init__(self, tmp_path, monkeypatch) -> None:
        self.path = str(tmp_path / "sync_store.db")
        self.semantic_path = str(tmp_path / "semantic_index.db")
        self.store = SyncStore(self.path)
        self.manager = _Manager()
        monkeypatch.setattr(semantic_service, "get_embedding_manager", lambda *_a: self.manager)
        self.service = self.restart()

    def restart(self) -> SemanticIndexService:
        self.service = SemanticIndexService(self.semantic_path, self.path)
        return self.service

    def add(self, iid: int, subject: str = "", when: datetime = RECENT) -> None:
        assert self.store.save_email({
            "internal_id": iid, "message_id": f"<{iid}@example.com>",
            "subject": subject or f"subject {iid}", "sender": "a@example.com",
            "date_received": when.isoformat(),
        })

    def sql(self, statement: str, *params) -> None:
        with sqlite3.connect(self.path) as conn:
            conn.execute(statement, params)

    def drain(self, limit: int = 32) -> list[str]:
        """跑到没有待核对的邮件，返回这期间重新编码的主题。"""
        self.manager.encoder.texts.clear()
        self.service.index_batch(limit=limit)
        while self.service._pending:
            self.service.index_batch(limit=limit)
        return [t.split("\n")[0] for t in self.manager.encoder.texts]

    def vectors(self, model: str = "model-a") -> set[int]:
        with sqlite3.connect(self.semantic_path) as conn:
            return {r[0] for r in conn.execute(
                "SELECT internal_id FROM email_semantic_vec WHERE model=?", (model,))}

    def watermark(self):
        conn = self.service.db.connect()
        try:
            return self.service.repo.get_watermark(conn, self.manager.model)
        finally:
            conn.close()


@pytest.fixture
def box(tmp_path, monkeypatch) -> Box:
    return Box(tmp_path, monkeypatch)


def test_only_changed_emails_are_encoded_again(box):
    for iid in (1, 2, 3):
        box.add(iid)
    assert len(box.drain()) == 3
    assert box.drain() == []

    # updated_at 不动的写入也要被发现；与文本无关的写入不算变化。
    box.sql("UPDATE email_metadata SET subject='renamed' WHERE internal_id=2")
    box.sql("UPDATE email_metadata SET is_read=1, updated_at=9e9 WHERE internal_id=3")
    assert box.drain() == ["renamed"]

    EmailRepository(box.path).commit_email_with_body(
        1, BodyPayload(html=None, markdown="late body"), []
    )
    assert box.drain() == ["subject 1"]
    assert "late body" in box.manager.encoder.texts[0]


def test_idle_round_reads_no_email_rows(box, monkeypatch):
    box.add(1)
    box.drain()
    statements: list[str] = []
    connect = box.service._ro_sync_conn

    def traced():
        conn = connect()
        conn.set_trace_callback(statements.append)
        return conn

    monkeypatch.setattr(box.service, "_ro_sync_conn", traced)
    box.service.index_batch()
    assert statements == ["SELECT COALESCE(MAX(seq), 0) FROM email_content_change"]


def test_recent_emails_come_first(box):
    box.add(1, "recent")
    box.add(2, "old", OLD)
    box.add(3, "older id, recent")
    assert box.drain(limit=1) == ["older id, recent", "recent", "old"]
    # 积压没处理完时到的新邮件排在老邮件前面。
    for iid in (4, 5):
        box.add(iid, f"old {iid}", OLD)
    box.manager.encoder.texts.clear()
    box.service.index_batch(limit=1)
    box.add(6, "just arrived")
    assert box.drain(limit=1)[0] == "just arrived"


def test_exit_midway_keeps_the_old_watermark(box):
    for iid in (1, 2, 3):
        box.add(iid)
    box.drain()
    before = box.watermark()
    for iid in (1, 2, 3):
        box.sql("UPDATE email_metadata SET subject=? WHERE internal_id=?", f"new {iid}", iid)
    box.service.index_batch(limit=1)
    assert box.watermark() == before

    box.restart()
    assert sorted(box.drain()) == ["new 1", "new 2"]
    assert box.watermark() > before


def test_encoder_failure_leaves_emails_pending(box):
    box.add(1)
    box.manager.encoder.fail = True
    with pytest.raises(RuntimeError):
        box.service.index_batch()
    box.manager.encoder.fail = False
    assert box.drain() == ["subject 1"]


def test_model_switch_rebuilds_and_switching_back_only_catches_up(box):
    for iid in (1, 2):
        box.add(iid)
    box.drain()
    box.manager.model = "model-b"
    box.add(3)
    assert len(box.drain()) == 3
    assert box.vectors("model-b") == {1, 2, 3}
    box.manager.model = "model-a"
    assert box.drain() == ["subject 3"]


def test_deleted_emails_lose_their_vectors_in_every_model(box):
    for iid in (1, 2):
        box.add(iid)
    box.drain()
    box.manager.model = "model-b"
    box.drain()
    box.store.delete(1)
    box.drain()
    assert box.vectors("model-a") == {2}
    assert box.vectors("model-b") == {2}


def test_reconcile_repairs_differences_the_change_log_missed(box, monkeypatch):
    for iid in (1, 2, 3):
        box.add(iid)
    box.drain()
    with sqlite3.connect(box.path) as conn:
        conn.execute("DELETE FROM email_metadata WHERE internal_id=1")
        conn.execute("DELETE FROM email_content_change")
    with sqlite3.connect(box.semantic_path) as conn:
        conn.execute("DELETE FROM email_semantic_vec WHERE internal_id=2")
    # 变化记录被清空后最大值小于水位，等同于邮件库换成了更旧的一份。
    assert box.drain() == ["subject 2"]
    assert box.vectors() == {2, 3}

    with sqlite3.connect(box.semantic_path) as conn:
        conn.execute("DELETE FROM email_semantic_vec WHERE internal_id=3")
    assert box.drain() == []
    monkeypatch.setattr(semantic_service, "RECONCILE_INTERVAL_SEC", 0.0)
    assert box.drain() == ["subject 3"]


def test_existing_vectors_without_watermark_are_verified_not_rebuilt(box):
    """从没有水位的版本升级：内容没变的只核对，变了的才重新编码。"""
    for iid in (1, 2):
        box.add(iid)
    box.drain()
    with sqlite3.connect(box.semantic_path) as conn:
        conn.execute("DELETE FROM semantic_meta WHERE key LIKE 'change_seq:%'")
    with sqlite3.connect(box.path) as conn:
        conn.execute("UPDATE email_metadata SET subject='stale' WHERE internal_id=2")
        conn.execute("DELETE FROM email_content_change")
    box.restart()
    assert box.drain() == ["stale"]


def test_change_sequence_never_goes_back(box):
    box.add(1)
    box.add(2)
    with sqlite3.connect(box.path) as conn:
        top = conn.execute("SELECT MAX(seq) FROM email_content_change").fetchone()[0]
        conn.execute("DELETE FROM email_content_change WHERE seq=?", (top,))
    box.add(3)
    with sqlite3.connect(box.path) as conn:
        assert conn.execute(
            "SELECT seq FROM email_content_change WHERE internal_id=3"
        ).fetchone()[0] > top


def test_upgrade_from_v82_adds_change_log(tmp_path):
    path = tmp_path / "old.db"
    SyncStore(str(path))
    with sqlite3.connect(path) as conn:
        names = [r[0] for r in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='trigger' "
            "AND name LIKE 'email_content_change_%'")]
        assert len(names) == 5
        for name in names:
            conn.execute(f"DROP TRIGGER {name}")
        conn.execute("DROP TABLE email_content_change")
        conn.execute("UPDATE sync_state SET value='82' WHERE key='db_version'")
    store = SyncStore(str(path))
    assert store.get_state("db_version") == str(SyncStore.DB_VERSION)
    store.save_email({"internal_id": 1, "message_id": "<1@example.com>", "subject": "x"})
    with sqlite3.connect(path) as conn:
        assert conn.execute("SELECT internal_id FROM email_content_change").fetchall() == [(1,)]
