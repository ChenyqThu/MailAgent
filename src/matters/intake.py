"""信号写入和规则预筛（`matter_intake`，阶段 2 契约 3.1 到 3.4）。

新邮件、新 Teams 消息各写一行信号，记下写入时就能算好的规则事实（`facts_json`），之后
由 `ProactiveWorker` 按规则预筛（本模块的 `screen_pending_intakes`）、批量分诊
（`src/matters/triage.py`）。每天回看一次还没回的旧消息，不过规则、直接排队
（`queue_backlog_intakes`）。日程信号由 `calendar_signals.py` 定时扫描写入，这里只管它的
身份、规则和资料键。

🔴 两个写入函数都不抛：同步主流程调用它们，异常外泄会把已同步的邮件改成失败。撞上
`dedupe_key` 什么都不做，其余异常只记一条 warning。
🔴 `facts_json` 只放布尔、枚举和编号，不放正文、主题、显示名：它会进分诊的消息属性行。
🔴 一次写入只做一次插入和至多三条只读查询（契约 3.1）—— 它跑在每一封邮件的同步路径上。
"""

from __future__ import annotations

import json
import sqlite3
import time
from email.utils import getaddresses
from typing import Any, Iterable, Mapping, NamedTuple, Sequence

from loguru import logger

from src.contacts.scanner import kind_for_address
from src.contacts.service import resolve_self_addresses
from src.llm_agent.schema import ACTION_NEEDS_FLAG, URGENT_PRIORITY_LABELS
from src.mail.email_address import derive_sender_email, normalize_email
from src.mail.mailbox_semantics import is_sent_mailbox

from .models import (
    MatterIntakeSourceKind,
    MatterIntakeState,
    MatterIntakeVerdict,
    MatterPriority,
)
from .repository import MatterRepository
from .resource_identity import (
    EMAIL_PROVIDER,
    TEAMS_PROVIDER,
    email_resource_key,
    event_resource_key,
    thread_resource_key,
)

#: 早于这个时长的新消息不写信号；排队超过这个时长的信号在每日清理里转 `expired`。
INTAKE_MAX_AGE_MS = 48 * 60 * 60 * 1000
#: 规则事实里每组事项编号最多取几个。
FACT_MATTER_IDS_LIMIT = 5
FACTS_VERSION = 1

#: 「进行中事项」（契约 3.2，同 `worker.py` 的判据）。收集箱不算事项：它的资料和干系人来自
#: 互不相干的任务，拿来判一条信号跟谁有关会判错。
OPEN_MATTER_SQL = (
    "m.deleted_at IS NULL AND m.archived_at IS NULL AND m.status NOT IN ('done','canceled') "
    "AND m.builtin IS NULL"
)


def record_email_intake(
    db_path: Any, email_obj: Any, internal_id: int, *, llm_expected: bool
) -> bool:
    """给一封新同步进来的邮件写一行信号，返回是否新写了一行。

    本函数自己判的「不写入」：发件箱；收到时刻早于 48 小时前。其余情形由调用方判、
    不调用本函数（契约 3.1）：同步历史邮件补录的行、草稿、关了 AI 分类的自定义文件夹。
    """
    try:
        return _record_email_intake(db_path, email_obj, int(internal_id), bool(llm_expected))
    except Exception as exc:  # noqa: BLE001 — 见模块头注：信号写入失败不许影响同步
        logger.warning(f"[matter-intake] email intake failed internal_id={internal_id}: {exc}")
        return False


def record_teams_intake(
    sync_db_path: Any,
    *,
    account_id: str,
    conversation_id: str,
    message_id: Any,
    occurred_at: int,
    thread_key: str | None,
    facts: Mapping[str, Any],
) -> bool:
    """给一条新入库的 Teams 消息写一行信号，返回是否新写了一行。

    ``facts`` 是调用方从 Teams 库算好的六项：``direct_to_me``、``mention``、``watched``、
    ``importance_high``、``teams_chat_type``、``teams_trigger_reason``，其余键丢弃（免得
    把文字带进 `facts_json`）。事项相关的事实（会话关联的事项、其中的 p0）在这里从同步库
    算。本函数自己判的「不写入」只有发送时刻早于 48 小时前；会话策略、系统消息、自己发
    的、初次同步这些由调用方判。
    """
    try:
        return _record_teams_intake(
            sync_db_path,
            account_id=str(account_id),
            conversation_id=str(conversation_id),
            message_id=str(message_id),
            occurred_at=int(occurred_at),
            thread_key=thread_key,
            facts=facts,
        )
    except Exception as exc:  # noqa: BLE001 — 同上
        logger.warning(
            f"[matter-intake] teams intake failed conversation={conversation_id} "
            f"message={message_id}: {exc}"
        )
        return False


class CalendarRef(NamedTuple):
    """日程信号说的是哪一场（时间冲突是两场）会议、为什么提出来。"""

    kind: str
    #: ``(ical_uid, 开始时刻的 epoch 秒)``；还没回的重复会议记的是整个系列的开始时刻。
    meetings: tuple[tuple[str, int], ...]

    @property
    def source_ref(self) -> str:
        """`ical_uid` 里什么字符都可能有，所以存 JSON 而不是用分隔符拼。"""
        return json.dumps(
            [self.kind, *(list(m) for m in self.meetings)], ensure_ascii=False, separators=(",", ":")
        )

    @property
    def thread_key(self) -> str:
        """带种类：同一场会议的会前准备没做完，不该挡住它的会后跟进（契约 6.9）。"""
        return f"cal:{'+'.join(f'{uid}:{start}' for uid, start in self.meetings)}:{self.kind}"

    @classmethod
    def parse(cls, source_ref: str) -> CalendarRef:
        kind, *meetings = json.loads(source_ref)
        return cls(str(kind), tuple((str(uid), int(start)) for uid, start in meetings))


def calendar_enabled() -> bool:
    from src.config import config

    return bool(config.calendar_caldav_sync_enabled)


def intake_resource(source_kind: str, source_ref: str) -> dict[str, str]:
    """信号对应的资料身份 ``{provider, kind, external_key}``（契约 2.2 的 `source_resource_json`
    与 3.7 的「归入」共用这一份）。

    Teams 单条消息的锚点是 ``msg:{cid}/{mid}``，按 `normalize_resource_key` 它只能挂在
    ``kind='doc'`` 上。会议的资料身份是整个系列；时间冲突取先开始的那一场。
    """
    if source_kind == MatterIntakeSourceKind.CALENDAR.value:
        return {
            "provider": EMAIL_PROVIDER,
            "kind": "event",
            "external_key": event_resource_key(CalendarRef.parse(source_ref).meetings[0][0]),
        }
    if source_kind == MatterIntakeSourceKind.EMAIL.value:
        return {
            "provider": EMAIL_PROVIDER,
            "kind": "email",
            "external_key": email_resource_key(int(source_ref)),
        }
    _account_id, conversation_id, message_id = source_ref.rsplit("|", 2)
    return {
        "provider": TEAMS_PROVIDER,
        "kind": "doc",
        "external_key": f"msg:{conversation_id}/{message_id}",
    }


def _now_ms() -> int:
    return int(time.time() * 1000)


def _addresses(raw: Any) -> set[str]:
    return {
        email
        for _name, addr in getaddresses([str(raw or "")])
        if (email := normalize_email(addr)) is not None
    }


def _capped(ids: Iterable[int]) -> list[int]:
    return sorted(set(ids))[:FACT_MATTER_IDS_LIMIT]


class _Signal(NamedTuple):
    """一条消息的信号身份和规则事实，新消息和回看共用同一套算法。"""

    source_kind: str
    source_ref: str
    dedupe_key: str
    thread_key: str | None
    facts: dict[str, Any]


def _insert(
    conn: sqlite3.Connection,
    signal: _Signal,
    *,
    occurred_at: int,
    now: int,
    state: str = MatterIntakeState.PENDING.value,
    rule_code: str | None = None,
) -> bool:
    """插入一行，由调用方提交。撞上 `dedupe_key` 返回 False。"""
    cursor = conn.execute(
        "INSERT OR IGNORE INTO matter_intake "
        "(source_kind, source_ref, dedupe_key, thread_key, occurred_at, facts_json, "
        "state, rule_code, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
        (
            signal.source_kind,
            signal.source_ref,
            signal.dedupe_key,
            signal.thread_key,
            occurred_at,
            json.dumps(signal.facts, ensure_ascii=False, separators=(",", ":")),
            state,
            rule_code,
            now,
            now,
        ),
    )
    return cursor.rowcount == 1


def _record_email_intake(
    db_path: Any, email_obj: Any, internal_id: int, llm_expected: bool
) -> bool:
    if is_sent_mailbox(getattr(email_obj, "mailbox", None)):
        return False
    now = _now_ms()
    occurred_at = int(email_obj.date.timestamp() * 1000)
    if occurred_at < now - INTAKE_MAX_AGE_MS:
        return False

    conn = MatterRepository(db_path).connect()
    try:
        signal = _email_signal(
            conn,
            internal_id,
            sender=getattr(email_obj, "sender", None),
            to=getattr(email_obj, "to", ""),
            cc=getattr(email_obj, "cc", ""),
            thread_id=getattr(email_obj, "thread_id", ""),
            importance_high=bool(getattr(email_obj, "is_important", False)),
            llm_expected=llm_expected,
        )
        inserted = _insert(conn, signal, occurred_at=occurred_at, now=now)
        conn.commit()
        return inserted
    finally:
        conn.close()


def _email_signal(
    conn: sqlite3.Connection,
    internal_id: int,
    *,
    sender: Any,
    to: Any,
    cc: Any,
    thread_id: Any,
    importance_high: bool,
    llm_expected: bool,
) -> _Signal:
    sender = derive_sender_email(sender)
    to_addresses = _addresses(to)
    cc_addresses = _addresses(cc)
    thread_id = str(thread_id or "").strip()
    thread_key = thread_resource_key(thread_id) if thread_id else None

    self_addresses = resolve_self_addresses(conn)
    contact = (
        conn.execute(
            "SELECT c.id, c.kind, c.kind_locked_at FROM contact_email ce "
            "JOIN contact c ON c.id = ce.contact_id WHERE ce.email_normalized=?",
            (sender,),
        ).fetchone()
        if sender
        else None
    )
    contact_id = int(contact["id"]) if contact else None
    # 一条查询取两条腿：订阅了该线程的事项（同 new_watcher_hooks 的线程订阅查询）、
    # 发件人是其干系人的事项（同 worker 的 email_normalized / contact_id 两条腿）。
    legs = conn.execute(
        "SELECT 'thread' AS leg, m.id, m.priority, NULL AS tier FROM resource r "
        "JOIN matter_resource mr ON mr.resource_id = r.id "
        "JOIN matter m ON m.id = mr.matter_id "
        "WHERE r.provider=? AND r.external_key=? AND r.kind='thread' "
        f"AND mr.deleted_at IS NULL AND mr.sub_state='active' AND {OPEN_MATTER_SQL} "
        "UNION ALL "
        "SELECT 'stakeholder' AS leg, m.id, m.priority, ms.tier FROM matter_stakeholder ms "
        "JOIN matter m ON m.id = ms.matter_id "
        f"WHERE ms.deleted_at IS NULL AND {OPEN_MATTER_SQL} "
        "AND (ms.email_normalized=? OR (? IS NOT NULL AND ms.contact_id=?))",
        (EMAIL_PROVIDER, thread_key, sender, contact_id, contact_id),
    ).fetchall()

    if sender and sender in self_addresses:
        sender_kind = "self"
    elif contact is not None and contact["kind_locked_at"] is not None:
        sender_kind = str(contact["kind"])
    elif sender:
        sender_kind = kind_for_address(sender)
    else:
        sender_kind = "person"
    direct_to_me = bool(to_addresses & self_addresses)
    thread_ids = [int(row["id"]) for row in legs if row["leg"] == "thread"]
    stake_rows = [row for row in legs if row["leg"] == "stakeholder"]
    facts = {
        "v": FACTS_VERSION,
        "sender_kind": sender_kind,
        "direct_to_me": direct_to_me,
        "cc_only": not direct_to_me and bool(cc_addresses & self_addresses),
        "mention": False,
        "watched": False,
        "importance_high": importance_high,
        "thread_subscribed_matter_ids": _capped(thread_ids),
        "stakeholder_matter_ids": _capped(int(row["id"]) for row in stake_rows),
        "core_stakeholder_matter_ids": _capped(
            int(row["id"]) for row in stake_rows if row["tier"] == "core"
        ),
        "linked_matter_ids": [],
        "p0_matter_ids": _capped(
            int(row["id"]) for row in legs if row["priority"] == MatterPriority.P0.value
        ),
        "teams_chat_type": None,
        "teams_trigger_reason": None,
        "llm_expected": llm_expected,
    }
    return _Signal(
        source_kind=MatterIntakeSourceKind.EMAIL.value,
        source_ref=str(internal_id),
        dedupe_key=f"email:{internal_id}",
        thread_key=thread_key,
        facts=facts,
    )


def _record_teams_intake(
    sync_db_path: Any,
    *,
    account_id: str,
    conversation_id: str,
    message_id: str,
    occurred_at: int,
    thread_key: str | None,
    facts: Mapping[str, Any],
) -> bool:
    now = _now_ms()
    if occurred_at < now - INTAKE_MAX_AGE_MS:
        return False

    conn = MatterRepository(sync_db_path).connect()
    try:
        signal = _teams_signal(
            conn,
            account_id=account_id,
            conversation_id=conversation_id,
            message_id=message_id,
            thread_key=thread_key,
            facts=facts,
        )
        inserted = _insert(conn, signal, occurred_at=occurred_at, now=now)
        conn.commit()
        return inserted
    finally:
        conn.close()


def _teams_signal(
    conn: sqlite3.Connection,
    *,
    account_id: str,
    conversation_id: str,
    message_id: str,
    thread_key: str | None,
    facts: Mapping[str, Any],
) -> _Signal:
    # 惰性 import：`src.teams` 包的 __init__ 会拉起 TeamsRepository，而后者是本函数的调用方。
    from src.teams.normalizer import canonical_conversation_id

    cid = canonical_conversation_id(conversation_id)
    thread_prefix = f"thread:{cid}/"
    linked = conn.execute(
        "SELECT DISTINCT m.id, m.priority FROM resource r "
        "JOIN matter_resource mr ON mr.resource_id = r.id "
        "JOIN matter m ON m.id = mr.matter_id "
        "WHERE r.provider=? AND r.kind='thread' AND mr.deleted_at IS NULL "
        f"AND {OPEN_MATTER_SQL} "
        "AND (r.external_key=? OR substr(r.external_key, 1, ?)=?)",
        (TEAMS_PROVIDER, f"conv:{cid}", len(thread_prefix), thread_prefix),
    ).fetchall()
    chat_type = facts.get("teams_chat_type")
    trigger_reason = facts.get("teams_trigger_reason")
    record = {
        "v": FACTS_VERSION,
        "sender_kind": "person",
        "direct_to_me": bool(facts.get("direct_to_me")),
        "cc_only": False,
        "mention": bool(facts.get("mention")),
        "watched": bool(facts.get("watched")),
        "importance_high": bool(facts.get("importance_high")),
        "thread_subscribed_matter_ids": [],
        "stakeholder_matter_ids": [],
        "core_stakeholder_matter_ids": [],
        "linked_matter_ids": _capped(int(row["id"]) for row in linked),
        "p0_matter_ids": _capped(
            int(row["id"]) for row in linked if row["priority"] == MatterPriority.P0.value
        ),
        "teams_chat_type": str(chat_type) if chat_type is not None else None,
        "teams_trigger_reason": str(trigger_reason) if trigger_reason is not None else None,
        "llm_expected": False,
    }
    return _Signal(
        source_kind=MatterIntakeSourceKind.TEAMS.value,
        source_ref=f"{account_id}|{cid}|{message_id}",
        dedupe_key=f"teams:{account_id}:{cid}:{message_id}",
        thread_key=thread_key,
        facts=record,
    )


# ── 回看还没回的旧消息（契约 3.1、6.8）──────────────────────────────────────────

#: 回看来的信号不过规则，规则编号只标明来源。
BACKLOG_EMAIL_RULE_CODE = "B1"
BACKLOG_TEAMS_RULE_CODE = "B2"
BACKLOG_RULE_CODES = (BACKLOG_EMAIL_RULE_CODE, BACKLOG_TEAMS_RULE_CODE)


def queue_backlog_intakes(
    db_path: Any,
    *,
    emails: Sequence[tuple[int, int]],
    teams: Sequence[Mapping[str, Any]],
    now_ms: int,
    limit: int,
) -> dict[str, int]:
    """把还没回的旧消息直接排进分诊队列，新的在前，最多 ``limit`` 条。返回 ``{"inserted", "requeued"}``。

    ``emails`` 是 ``(internal_id, 收到时刻)``；``teams`` 的每一项是 `record_teams_intake` 除库
    路径之外的参数。没有信号的插入一行；已有信号的只在没有人判过它时重新排队，而且只排一次
    （见 `_requeue`）。整批一个事务，中途失败什么都不留。
    """
    candidates = [(int(at), BACKLOG_EMAIL_RULE_CODE, ref) for ref, at in emails] + [
        (int(item["occurred_at"]), BACKLOG_TEAMS_RULE_CODE, item) for item in teams
    ]
    candidates.sort(key=lambda candidate: candidate[0], reverse=True)
    counts = {"inserted": 0, "requeued": 0}
    calendar = calendar_enabled()
    conn = MatterRepository(db_path).connect()
    try:
        for occurred_at, rule_code, source in candidates:
            if counts["inserted"] + counts["requeued"] >= limit:
                break
            if rule_code == BACKLOG_EMAIL_RULE_CODE:
                row = conn.execute(
                    "SELECT sender, to_addr, cc_addr, thread_id, is_important, EXISTS "
                    "(SELECT 1 FROM email_meeting em WHERE em.internal_id=m.internal_id) AS is_meeting "
                    "FROM email_metadata m WHERE internal_id=?",
                    (source,),
                ).fetchone()
                # 会议邮件归日程那边看（规则 E8）。
                if row is None or (calendar and row["is_meeting"]):
                    continue
                signal = _email_signal(
                    conn,
                    int(source),
                    sender=row["sender"],
                    to=row["to_addr"],
                    cc=row["cc_addr"],
                    thread_id=row["thread_id"],
                    importance_high=bool(row["is_important"]),
                    llm_expected=False,
                )
            else:
                signal = _teams_signal(
                    conn,
                    account_id=str(source["account_id"]),
                    conversation_id=str(source["conversation_id"]),
                    message_id=str(source["message_id"]),
                    thread_key=source["thread_key"],
                    facts=source["facts"],
                )
            if _insert(
                conn,
                signal,
                occurred_at=occurred_at,
                now=now_ms,
                state=MatterIntakeState.QUEUED.value,
                rule_code=rule_code,
            ):
                counts["inserted"] += 1
            elif _requeue(conn, signal.dedupe_key, rule_code=rule_code, now=now_ms):
                counts["requeued"] += 1
        conn.commit()
    finally:
        conn.close()
    return counts


def _requeue(conn: sqlite3.Connection, dedupe_key: str, *, rule_code: str, now: int) -> bool:
    """没有人判过的信号重新排队：被规则忽略的、排队过期的、三次分诊都失败的。

    模型判过的、用户纠正过的、挂了建议的不动。`rule_code` 改成回看的编号，同一条信号
    因此只会重新排队一次。
    """
    marks = ",".join("?" for _ in BACKLOG_RULE_CODES)
    return (
        conn.execute(
            "UPDATE matter_intake SET state='queued', rule_code=?, verdict=NULL, verdict_by=NULL, "
            "attempts=0, fast_lane=0, decided_at=NULL, updated_at=? WHERE dedupe_key=? "
            "AND (state IN ('expired','failed') "
            "OR (state='done' AND verdict_by='rule' AND verdict='ignore')) "
            "AND corrected_to IS NULL AND suggestion_id IS NULL "
            f"AND COALESCE(rule_code, '') NOT IN ({marks})",
            (rule_code, now, dedupe_key, *BACKLOG_RULE_CODES),
        ).rowcount
        == 1
    )


# ── 规则预筛（契约 3.3、3.4）─────────────────────────────────────────────────

#: E0：预处理还没出标签时最多等这么久，过了就按「没有标签」往下判。
RULE_LABEL_WAIT_MS = 10 * 60 * 1000
#: 预处理的「仅供参考」「已完结」（`src/llm_agent/schema.py` 的两张词表）。不由
#: `ACTION_NEEDS_FLAG` 取补集：那张词表的头注说明了为什么不推导。
_ACTION_NO_TODO = frozenset({"仅供参考", "已完结"})
_TEAMS_QUEUE_REASONS = frozenset({"watched_conversation", "mention", "direct_message"})
_TEAMS_FAST_REASONS = frozenset({"mention", "direct_message"})

CALENDAR_PREP = "prep"
CALENDAR_FOLLOW_UP = "follow_up"
CALENDAR_INVITE = "invite"
CALENDAR_CONFLICT = "conflict"
#: 日程信号在扫描时已经按条件挑过，规则只标明种类。
CALENDAR_RULE_CODES = {
    CALENDAR_PREP: "C1",
    CALENDAR_FOLLOW_UP: "C2",
    CALENDAR_INVITE: "C3",
    CALENDAR_CONFLICT: "C4",
}


class RuleOutcome(NamedTuple):
    """一条信号过规则的结果。``state`` 是 `pending`（E0，下个 tick 再看）、`done` 或 `queued`。"""

    state: str
    rule_code: str
    verdict: str | None = None
    matter_id: int | None = None
    fast_lane: bool = False


def evaluate_intake_rules(
    source_kind: str,
    facts: Mapping[str, Any],
    *,
    created_at: int,
    now_ms: int,
    labels: Mapping[str, Any] | None,
    on_calendar: bool = False,
) -> RuleOutcome:
    """按契约 3.3 的规则表顺序判一条信号，第一条命中的生效。纯函数。

    ``labels`` 是邮件预处理的标签（`llm_processing.status='success'` 时的 `labels_json`），
    没有就传 None；Teams 和日程不看它。``on_calendar``：这封邮件是会议邀请、改期或答复，日程
    那边会看同一场会议。规则只决定要不要问模型、能不能走快速通道，不产出建议。
    """
    done, queued = MatterIntakeState.DONE.value, MatterIntakeState.QUEUED.value
    ignore = MatterIntakeVerdict.IGNORE.value
    if source_kind == MatterIntakeSourceKind.CALENDAR.value:
        return RuleOutcome(queued, CALENDAR_RULE_CODES[facts["calendar_kind"]])
    if source_kind == MatterIntakeSourceKind.TEAMS.value:
        reason = facts.get("teams_trigger_reason")
        if facts.get("linked_matter_ids"):
            code = "T1"
        elif reason in _TEAMS_QUEUE_REASONS:
            code = "T2"
        else:
            return RuleOutcome(done, "T3", ignore)
        fast = reason in _TEAMS_FAST_REASONS and bool(
            facts.get("importance_high") or facts.get("p0_matter_ids")
        )
        return RuleOutcome(queued, code, fast_lane=fast)

    if facts.get("llm_expected") and labels is None and now_ms - created_at < RULE_LABEL_WAIT_MS:
        return RuleOutcome(MatterIntakeState.PENDING.value, "E0")
    subscribed = facts.get("thread_subscribed_matter_ids") or []
    if subscribed:
        return RuleOutcome(done, "E1", MatterIntakeVerdict.ATTACH.value, matter_id=int(subscribed[0]))
    sender_kind = facts.get("sender_kind")
    if sender_kind == "self":
        return RuleOutcome(done, "E2", ignore)
    if on_calendar:
        return RuleOutcome(done, "E8", ignore)
    action_required = bool(labels and labels.get("action_required") is True)
    if sender_kind in ("robot", "list") and not (
        action_required and labels.get("priority") in URGENT_PRIORITY_LABELS
    ):
        return RuleOutcome(done, "E3", ignore)
    action_type = labels.get("action_type") if labels else None
    if labels is not None and action_type in _ACTION_NO_TODO and not action_required:
        return RuleOutcome(done, "E4", ignore)
    if facts.get("stakeholder_matter_ids"):
        code = "E5"
    elif facts.get("direct_to_me") and (
        labels is None or action_type in ACTION_NEEDS_FLAG or action_required
    ):
        code = "E6"
    else:
        return RuleOutcome(done, "E7", ignore)
    # 收件人和「重要」标记都由发件人自己定：陌生人发一封标了重要的信，不该立刻触发一次
    # 模型调用。所以快速通道还要求发件人认识（是某个进行中事项的干系人）；陌生人的直接
    # 来信照旧按 E6 进普通队列。
    fast = (
        bool(facts.get("direct_to_me"))
        and bool(facts.get("stakeholder_matter_ids"))
        and bool(
            facts.get("importance_high")
            or facts.get("core_stakeholder_matter_ids")
            or facts.get("p0_matter_ids")
        )
    )
    return RuleOutcome(queued, code, fast_lane=fast)


def screen_pending_intakes(db_path: Any, *, now_ms: int) -> dict[str, int]:
    """把全部 `pending` 信号过一遍规则并落库，返回 ``{"done", "queued", "fast_lane", "waiting"}``。

    每条都是带原状态的条件更新（`WHERE state='pending'`），被别处抢先改过的跳过。
    邮件标签只认 `llm_processing.status='success'` 的行；解析不了的当没有标签。
    """
    counts = {"done": 0, "queued": 0, "fast_lane": 0, "waiting": 0}
    calendar = calendar_enabled()
    conn = MatterRepository(db_path).connect()
    try:
        rows = conn.execute(
            "SELECT i.id, i.source_kind, i.facts_json, i.created_at, "
            "CASE WHEN lp.status='success' THEN lp.labels_json END AS labels_json, "
            "em.internal_id IS NOT NULL AS is_meeting "
            "FROM matter_intake i LEFT JOIN llm_processing lp "
            "ON i.source_kind='email' AND lp.internal_id = CAST(i.source_ref AS INTEGER) "
            "LEFT JOIN email_meeting em "
            "ON i.source_kind='email' AND em.internal_id = CAST(i.source_ref AS INTEGER) "
            "WHERE i.state='pending' ORDER BY i.id"
        ).fetchall()
        for row in rows:
            outcome = evaluate_intake_rules(
                row["source_kind"],
                parse_json_object(row["facts_json"]) or {},
                created_at=int(row["created_at"]),
                now_ms=now_ms,
                labels=parse_json_object(row["labels_json"]),
                on_calendar=calendar and bool(row["is_meeting"]),
            )
            if outcome.state == MatterIntakeState.PENDING.value:
                counts["waiting"] += 1
                continue
            is_done = outcome.state == MatterIntakeState.DONE.value
            updated = conn.execute(
                "UPDATE matter_intake SET state=?, rule_code=?, verdict=?, verdict_by=?, "
                "matter_id=?, fast_lane=?, decided_at=?, updated_at=? "
                "WHERE id=? AND state='pending'",
                (
                    outcome.state,
                    outcome.rule_code,
                    outcome.verdict,
                    "rule" if is_done else None,
                    outcome.matter_id,
                    1 if outcome.fast_lane else 0,
                    now_ms if is_done else None,
                    now_ms,
                    int(row["id"]),
                ),
            ).rowcount
            conn.commit()
            if updated:
                counts[outcome.state] += 1
                counts["fast_lane"] += int(outcome.fast_lane)
    finally:
        conn.close()
    return counts


def parse_json_object(raw: Any) -> dict[str, Any] | None:
    if not raw:
        return None
    try:
        value = json.loads(raw)
    except (TypeError, ValueError):
        return None
    return value if isinstance(value, dict) else None
