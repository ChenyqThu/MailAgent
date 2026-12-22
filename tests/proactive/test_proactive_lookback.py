"""回看 7 天（主动助手落地说明 4.2，阶段 2 契约 6.8）：`src/proactive/lookback.py` 和 worker 的接线。

钉这些行为：
1. 每个本地日第一次运行做一次；暂停时不做也不记日期；中途失败下个 tick 重来、不重复；
2. 邮件取「待回邮件」每个会话的最新一封，Teams 取提到我或单聊我、我还没回的会话的最新一条；
3. 被规则忽略、过期、三次分诊都失败的重新排队一次；模型判过的、用户纠正过的、挂了建议的不动；
4. 新的在前，一天最多 20 条；规则事实和正常信号同一套口径，不含文字；
5. 回看来的旧消息不发「来了新消息」的直达通知。
分诊用桩，测试数据全部虚构（example.test 域）。
"""

from __future__ import annotations

import json
import re
import sqlite3
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from src.llm_agent.client import LLMResult
from src.mail.sync_store import SyncStore
from src.matters.intake import record_email_intake
from src.matters.repository import MatterRepository
from src.matters.suggestions import MatterSuggestionService
from src.proactive import lookback, runs
from src.proactive.lookback import LOOKBACK_DAILY_LIMIT
from src.proactive.settings import save_proactive_settings
from src.proactive.worker import LOOKBACK_STATE_KEY, ProactiveWorker
from src.teams.db import TeamsDb
from src.teams.repository import TeamsRepository

ME = "me@example.test"
AMY = "Amy Chen <amy@example.test>"
HOUR_MS = 60 * 60 * 1000
DAY_MS = 24 * HOUR_MS
#: 2027-01-18 周一 07:00 UTC，在免打扰里：只看排队，不会被分诊掉。
NOW = int(datetime(2027, 1, 18, 7, tzinfo=timezone.utc).timestamp() * 1000)

ACCOUNT = "tid-1:8:orgid:1111"
SELF_MRI = "8:orgid:1111"
CAROL_MRI = "8:orgid:3333"
DM = "19:1111_3333@unq.gbl.spaces"
GROUP = "19:group-lookback@thread.v2"
CHANNEL = "19:channel-lookback@thread.tacv2"


class StubClient:
    def __init__(self):
        self.verdicts: dict[int, dict] = {}
        self.calls: list[list[int]] = []

    async def classify(self, **kwargs):
        ids = [int(i) for i in re.findall(r"_START id=(\d+)", kwargs["user_content"])]
        self.calls.append(ids)
        results = [
            {"signal_ids": [i], "urgency": "later", "confidence": 0.9,
             **self.verdicts.get(i, {"verdict": "ignore"})}
            for i in ids
        ]
        return LLMResult(
            tool_input={"results": results}, input_tokens=10, output_tokens=5,
            cache_creation_input_tokens=0, cache_read_input_tokens=0,
            model="acme-fictional-model-9", latency_ms=1,
        )

    async def close(self):
        pass


@pytest.fixture
def env(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    save_proactive_settings(path, {"timezone": "UTC", "triage_model": "acme-fictional-model-9"})
    with sqlite3.connect(path) as conn:
        contact = conn.execute(
            "INSERT INTO contact (display_name, kind, is_self, created_at, updated_at) "
            "VALUES ('虚构联系人','person',1,1,1)"
        ).lastrowid
        conn.execute(
            "INSERT INTO contact_email (contact_id, email_normalized, is_primary, created_at) "
            "VALUES (?,?,1,1)",
            (contact, ME),
        )
    clock = SimpleNamespace(now=NOW)
    client = StubClient()
    worker = ProactiveWorker(path, clock_ms=lambda: clock.now, triage_client=client)
    return SimpleNamespace(path=path, tmp=tmp_path, clock=clock, client=client, worker=worker)


def _iso(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).isoformat()


def _mail(env, internal_id: int, *, ago_ms: int = DAY_MS, thread: str | None = None, to=ME, cc="",
          mailbox="收件箱", action="需要回复", sender=AMY, important=0) -> None:
    with sqlite3.connect(env.path) as conn:
        conn.execute(
            "INSERT INTO email_metadata (internal_id, message_id, thread_id, subject, sender, "
            "to_addr, cc_addr, date_received, mailbox, ai_action, is_important) "
            "VALUES (?,?,?,'请确认报价',?,?,?,?,?,?,?)",
            (internal_id, f"<{internal_id}@example.test>", thread or f"t-{internal_id}", sender,
             to, cc, _iso(env.clock.now - ago_ms), mailbox, action, important),
        )


def _signal(env, internal_id: int, **columns) -> int:
    values = {
        "source_kind": "email", "source_ref": str(internal_id), "dedupe_key": f"email:{internal_id}",
        "thread_key": f"thread:t-{internal_id}", "occurred_at": env.clock.now - 5 * DAY_MS,
        "facts_json": "{}", "state": "done", "rule_code": "E7", "verdict": "ignore",
        "verdict_by": "rule", "decided_at": env.clock.now - 5 * DAY_MS,
        "created_at": env.clock.now - 5 * DAY_MS, "updated_at": env.clock.now - 5 * DAY_MS, **columns,
    }
    with sqlite3.connect(env.path) as conn:
        return int(
            conn.execute(
                f"INSERT INTO matter_intake ({','.join(values)}) "
                f"VALUES ({','.join('?' for _ in values)})",
                tuple(values.values()),
            ).lastrowid
        )


def _rows(env) -> list[dict]:
    with sqlite3.connect(env.path) as conn:
        conn.row_factory = sqlite3.Row
        return [dict(r) for r in conn.execute("SELECT * FROM matter_intake ORDER BY id")]


def _refs(env, state="queued") -> list[str]:
    return [r["source_ref"] for r in _rows(env) if r["state"] == state]


def _marked_day(env) -> str | None:
    with sqlite3.connect(env.path) as conn:
        row = conn.execute("SELECT value FROM sync_state WHERE key=?", (LOOKBACK_STATE_KEY,)).fetchone()
    return row[0] if row else None


@pytest.fixture
def teams(env):
    repo = TeamsRepository(TeamsDb(str(env.tmp / "teams_store.db")))
    repo.upsert_account(
        account_id=ACCOUNT, tenant_id="tid-1", user_mri=SELF_MRI, display_name="Bob", auth_state="ok"
    )
    for conv_id, chat_type in ((DM, "oneOnOne"), (GROUP, "group"), (CHANNEL, "channel")):
        repo.upsert_conversation(
            {
                "account_id": ACCOUNT, "conversation_id": conv_id, "chat_type": chat_type,
                "display_name": "虚构会话", "sync_policy_effective": "full", "ai_policy": "enabled",
            }
        )
    repo.set_sync_state("teams.enabled", "1")
    return repo


def _say(env, repo, conv_id, message_id: int, *, ago_ms=DAY_MS, me=False, mention=False, root=None,
         content="麻烦看一下报价") -> None:
    raw = {
        "id": str(message_id), "version": str(message_id), "from": SELF_MRI if me else CAROL_MRI,
        "imdisplayname": "Bob" if me else "Carol", "messagetype": "Text",
        "originalarrivaltime": str(env.clock.now - ago_ms), "content": content, "properties": {},
    }
    if root is not None:
        raw["rootMessageId"] = str(root)
    if mention:
        raw["content"] = f"@Bob {content}"
        raw["properties"]["mentions"] = json.dumps(
            [{"mri": SELF_MRI, "mentionType": "person", "displayName": "Bob"}]
        )
    repo.ingest_raw_messages(conv_id, ACCOUNT, SELF_MRI, [raw])


# ── 1. 什么时候做 ───────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_runs_once_per_local_day(env):
    _mail(env, 1)
    await env.worker.tick()
    assert _refs(env) == ["1"]
    assert _marked_day(env) == "2027-01-18"

    _mail(env, 2)
    env.clock.now += 60_000
    await env.worker.tick()
    assert _refs(env) == ["1"]

    # 换一个 worker（应用重启）也不会当天再做一次
    env.worker = ProactiveWorker(env.path, clock_ms=lambda: env.clock.now, triage_client=env.client)
    await env.worker.tick()
    assert _refs(env) == ["1"]

    env.clock.now = NOW - 7 * HOUR_MS + DAY_MS  # 次日零点
    await env.worker.tick()
    assert _refs(env) == ["1", "2"]


@pytest.mark.asyncio
async def test_paused_does_not_run_and_does_not_mark_the_day(env):
    _mail(env, 1)
    save_proactive_settings(env.path, {"paused": True})
    await env.worker.tick()
    assert _rows(env) == [] and _marked_day(env) is None

    save_proactive_settings(env.path, {"paused": False})
    env.clock.now += 60_000
    await env.worker.tick()
    assert _refs(env) == ["1"]


@pytest.mark.asyncio
async def test_failure_midway_is_redone_next_tick_without_duplicates(env, monkeypatch):
    _mail(env, 1)
    _mail(env, 2)
    original = env.worker._mark_day
    armed = {"on": True}

    def boom(key, *args):
        if key == LOOKBACK_STATE_KEY and armed["on"]:
            armed["on"] = False
            raise sqlite3.OperationalError("fictional")
        return original(key, *args)

    monkeypatch.setattr(env.worker, "_mark_day", boom)
    await env.worker.tick()
    assert _marked_day(env) is None and len(_rows(env)) == 2
    env.clock.now += 60_000
    await env.worker.tick()
    assert _marked_day(env) == "2027-01-18" and len(_rows(env)) == 2


@pytest.mark.asyncio
async def test_a_broken_source_leaves_nothing_behind_and_retries(env, monkeypatch):
    _mail(env, 1)

    def boom(*_args, **_kwargs):
        raise sqlite3.OperationalError("fictional")

    with monkeypatch.context() as patched:
        patched.setattr(lookback, "is_teams_runtime_enabled_for_sync_db", boom)
        await env.worker.tick()
    assert _rows(env) == [] and _marked_day(env) is None
    await env.worker.tick()
    assert _refs(env) == ["1"]


# ── 2. 邮件 ─────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_email_takes_the_newest_unanswered_mail_of_each_thread(env):
    _mail(env, 1, thread="a", ago_ms=5 * DAY_MS)
    _mail(env, 2, thread="a", ago_ms=3 * DAY_MS)
    _mail(env, 3, thread="replied", ago_ms=2 * DAY_MS)
    _mail(env, 4, thread="replied", ago_ms=DAY_MS, mailbox="发件箱", action=None, sender=ME)
    _mail(env, 5, ago_ms=8 * DAY_MS)
    _mail(env, 6, action="仅供参考")
    await env.worker.tick()
    [row] = _rows(env)
    assert (row["source_ref"], row["state"], row["rule_code"], row["fast_lane"]) == ("2", "queued", "B1", 0)
    assert row["thread_key"] == "thread:a"
    assert row["occurred_at"] == env.clock.now - 3 * DAY_MS


@pytest.mark.asyncio
async def test_email_facts_match_the_normal_signal(env, tmp_path):
    _mail(env, 1, to=f"Me <{ME}>", cc="bob@example.test", important=1)
    await env.worker.tick()
    [backlog] = _rows(env)

    other = tmp_path / "other.db"
    SyncStore(str(other))
    with sqlite3.connect(env.path) as src, sqlite3.connect(other) as dst:
        for table in ("contact", "contact_email"):
            rows = src.execute(f"SELECT * FROM {table}").fetchall()
            for row in rows:
                dst.execute(f"INSERT INTO {table} VALUES ({','.join('?' for _ in row)})", row)
    record_email_intake(
        other,
        SimpleNamespace(
            sender=AMY, to=f"Me <{ME}>", cc="bob@example.test", thread_id="t-1", mailbox="收件箱",
            is_important=True, date=datetime.fromtimestamp(NOW / 1000, tz=timezone.utc),
        ),
        1,
        llm_expected=False,
    )
    with sqlite3.connect(other) as conn:
        [(facts, thread_key)] = conn.execute("SELECT facts_json, thread_key FROM matter_intake").fetchall()
    assert json.loads(backlog["facts_json"]) == json.loads(facts)
    assert backlog["thread_key"] == thread_key
    for text in ("报价", "Amy", "amy@example.test", ME):
        assert text not in backlog["facts_json"]


# ── 3. 重新排队 ─────────────────────────────────────────────────────────────


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "columns",
    [
        {},
        {"state": "expired", "verdict": None, "verdict_by": None},
        {"state": "expired", "verdict": None, "verdict_by": None, "rule_code": None, "attempts": 2},
        # 模型服务断了一阵、三次机会用完：没有人判过它
        {"state": "failed", "verdict": None, "verdict_by": None, "rule_code": "E6", "attempts": 3},
    ],
)
async def test_signals_nobody_judged_are_queued_again(env, columns):
    _mail(env, 1, ago_ms=5 * DAY_MS)
    signal = _signal(env, 1, **columns)
    await env.worker.tick()
    [row] = _rows(env)
    assert row["id"] == signal
    # 写入时刻是五天前：当天的每日清理不能把刚排进来的又判成过期
    assert (row["state"], row["rule_code"], row["attempts"]) == ("queued", "B1", 0)
    assert (row["verdict"], row["verdict_by"], row["decided_at"]) == (None, None, None)
    assert row["updated_at"] == env.clock.now


@pytest.mark.asyncio
async def test_a_signal_is_queued_again_only_once(env):
    _mail(env, 1, ago_ms=DAY_MS)
    _signal(env, 1)
    await env.worker.tick()
    # 排队三天没人处理（比如一直没预算）：过期之后不再捞第二次
    env.clock.now += 3 * DAY_MS
    await env.worker.tick()
    assert _refs(env, "expired") == ["1"]
    env.clock.now += DAY_MS
    await env.worker.tick()
    assert _refs(env, "expired") == ["1"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "columns",
    [
        {"verdict_by": "model"},
        {"corrected_to": "declined", "corrected_at": 1},
        {"suggestion": True},
        {"verdict": "attach", "rule_code": "E1"},
    ],
)
async def test_judged_corrected_or_linked_signals_are_left_alone(env, columns):
    columns = dict(columns)
    if columns.pop("suggestion", False):
        service = MatterSuggestionService(MatterRepository(env.path), clock_ms=lambda: NOW)
        columns["suggestion_id"] = service.create_or_merge_suggestion(
            kind="matter", found_by="triage", source_kind="email", dedupe_key="k", title="虚构建议",
            new_matter_title="虚构事项",
        )["suggestion"]["id"]
    _mail(env, 1)
    _signal(env, 1, **columns)
    before = _rows(env)
    await env.worker.tick()
    assert _rows(env) == before


# ── 4. 上限和次序 ───────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_newest_first_and_capped_across_both_sources(env, teams):
    for i in range(1, LOOKBACK_DAILY_LIMIT + 6):
        _mail(env, i, ago_ms=2 * DAY_MS + i * 60_000)
    _say(env, teams, DM, 9001, ago_ms=DAY_MS)
    await env.worker.tick()
    refs = _refs(env)
    assert len(refs) == LOOKBACK_DAILY_LIMIT == 20
    assert refs[0] == f"{ACCOUNT}|{DM}|9001"
    assert refs[1:] == [str(i) for i in range(1, LOOKBACK_DAILY_LIMIT)]


# ── 5. Teams ────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_teams_takes_unanswered_direct_messages_and_mentions(env, teams):
    _say(env, teams, DM, 100, ago_ms=3 * DAY_MS)
    _say(env, teams, DM, 101, ago_ms=2 * DAY_MS)
    _say(env, teams, GROUP, 200, ago_ms=2 * DAY_MS, mention=True)
    _say(env, teams, GROUP, 201, ago_ms=DAY_MS)
    await env.worker.tick()
    rows = {r["source_ref"]: r for r in _rows(env)}
    assert set(rows) == {f"{ACCOUNT}|{DM}|101", f"{ACCOUNT}|{GROUP}|200"}
    dm, mention = rows[f"{ACCOUNT}|{DM}|101"], rows[f"{ACCOUNT}|{GROUP}|200"]
    assert {(r["state"], r["rule_code"]) for r in rows.values()} == {("queued", "B2")}
    assert dm["thread_key"] == f"teams:{DM}"
    facts = json.loads(dm["facts_json"])
    assert (facts["direct_to_me"], facts["teams_trigger_reason"]) == (True, "direct_message")
    facts = json.loads(mention["facts_json"])
    assert (facts["mention"], facts["teams_trigger_reason"]) == (True, "mention")
    assert "报价" not in mention["facts_json"] and "Carol" not in mention["facts_json"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "case", ["replied", "dismissed", "too_old", "teams_off", "ai_disabled", "before_baseline"]
)
async def test_teams_conversations_that_are_not_waiting_are_left_out(env, teams, case):
    _say(env, teams, GROUP, 300, ago_ms=8 * DAY_MS if case == "too_old" else 2 * DAY_MS, mention=True)
    if case == "replied":
        _say(env, teams, GROUP, 301, ago_ms=DAY_MS, me=True, content="好的，我来看")
    elif case == "dismissed":
        [item] = teams.list_attention(ACCOUNT)
        teams.dismiss_attention(item["id"], ACCOUNT)
    elif case == "teams_off":
        teams.set_sync_state("teams.enabled", "0")
    elif case == "ai_disabled":
        teams.update_conversation_policy(GROUP, ACCOUNT, ai_policy="disabled")
    elif case == "before_baseline":
        teams.set_sync_state(f"onboarding.baseline_at_ms.{ACCOUNT}", str(env.clock.now - DAY_MS))
    await env.worker.tick()
    assert _rows(env) == []
    assert _marked_day(env) == "2027-01-18"


@pytest.mark.asyncio
async def test_a_channel_reply_only_answers_its_own_thread(env, teams):
    _say(env, teams, CHANNEL, 400, ago_ms=3 * DAY_MS, mention=True)
    _say(env, teams, CHANNEL, 410, ago_ms=3 * DAY_MS, mention=True)
    _say(env, teams, CHANNEL, 420, ago_ms=2 * DAY_MS, me=True, root=400, content="已处理")
    await env.worker.tick()
    assert _refs(env) == [f"{ACCOUNT}|{CHANNEL}|410"]


# ── 6. 直达通知 ─────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_old_messages_are_not_announced_as_new(env):
    service = MatterSuggestionService(MatterRepository(env.path), clock_ms=lambda: NOW)
    p0 = service.create_matter(
        {"title": "年度合同续签", "status": "active", "priority": "p0"},
        idempotency_key="seed", source="desktop_ui",
    )["matter"]
    _mail(env, 1, ago_ms=5 * DAY_MS)
    await env.worker.tick()
    [row] = _rows(env)
    env.client.verdicts[row["id"]] = {"verdict": "attach", "matter_public_id": p0["public_id"]}
    env.clock.now = NOW + 3 * HOUR_MS
    await env.worker.tick()
    assert env.client.calls == [[row["id"]]]
    with sqlite3.connect(env.path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM proactive_run WHERE kind='direct'").fetchone() == (0,)
    assert runs.latest_run(env.path, "triage")["status"] == "ok"

