"""会话事实的只读读取（契约 5.5），日志里只有编号和代码（S14）。"""

from __future__ import annotations

import sqlite3

import pytest
from loguru import logger

from src.standing_rules.session_facts import read_session_facts
from tests.standing_rules._helpers import (
    EXTERNAL,
    INTERNAL,
    add_matter,
    add_session,
    email_request,
    make_rule,
)


def test_reads_origin_and_anchor(chat_db_path):
    sid = add_session(chat_db_path, origin="team", anchor_type="matter", anchor_id=12)
    facts = read_session_facts(chat_db_path, sid)
    assert (facts.origin, facts.anchor_type, facts.anchor_id) == ("team", "matter", 12)
    assert facts.anchored_matter_id == 12
    email = read_session_facts(chat_db_path, add_session(chat_db_path, anchor_type="email", anchor_id=12))
    assert email.anchored_matter_id is None


def test_missing_session_or_id_is_none(chat_db_path):
    assert read_session_facts(chat_db_path, None) is None
    assert read_session_facts(chat_db_path, 4242) is None


def test_old_chat_db_without_anchor_columns_is_none(tmp_path):
    path = str(tmp_path / "old_chat.db")
    conn = sqlite3.connect(path)
    conn.execute("CREATE TABLE ai_chat_sessions (id INTEGER PRIMARY KEY, title TEXT)")
    conn.execute("INSERT INTO ai_chat_sessions (id, title) VALUES (1, 'x')")
    conn.commit()
    conn.close()
    assert read_session_facts(path, 1) is None


def test_missing_chat_db_is_not_created(tmp_path):
    path = tmp_path / "absent.db"
    assert read_session_facts(str(path), 1) is None
    assert not path.exists()


def test_read_connection_is_query_only(chat_db_path, monkeypatch):
    """读聊天库的连接打开了 query_only：关闭前探一下这个开关。"""
    import src.standing_rules.session_facts as facts_mod

    real_connect = sqlite3.connect
    flags: list[int] = []

    class _Probe:
        def __init__(self, conn):
            object.__setattr__(self, "_conn", conn)

        def __getattr__(self, name):
            return getattr(self._conn, name)

        def __setattr__(self, name, value):
            setattr(self._conn, name, value)

        def close(self):
            flags.append(self._conn.execute("PRAGMA query_only").fetchone()[0])
            self._conn.close()

    sid = add_session(chat_db_path)
    monkeypatch.setattr(facts_mod.sqlite3, "connect", lambda *a, **k: _Probe(real_connect(*a, **k)))
    assert read_session_facts(chat_db_path, sid) is not None
    assert flags == [1]


@pytest.fixture()
def log_lines():
    lines: list[str] = []
    sink = logger.add(lambda message: lines.append(str(message)), level="DEBUG")
    yield lines
    logger.remove(sink)


def test_logs_carry_ids_and_codes_only(svc, db_path, chat_db_path, log_lines, monkeypatch):
    import src.standing_rules.service as service_mod

    monkeypatch.setattr(service_mod, "report_cancelled_releases", lambda db, items: None)
    matter = add_matter(db_path)
    session = add_session(chat_db_path, anchor_type="matter", anchor_id=matter)
    rule = make_rule(svc, recipients=[INTERNAL])
    make_rule(svc, action_class="email.send.external", level="ask", scope_kind="matter",
              scope_matter_id=matter)
    svc.evaluate(email_request(session_id=session))
    svc.evaluate(email_request(session_id=session, tool_call_id="c2",
                               payload={"to": [EXTERNAL], "cc": [], "bcc": [], "internalId": None}))
    svc.revoke_rule(rule["id"])
    text = "\n".join(log_lines)
    assert "[standing-rules]" in text
    for secret in (INTERNAL, EXTERNAL, "corp.example.test", "partner.example.test"):
        assert secret not in text
