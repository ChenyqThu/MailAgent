"""硬性清单 F1 到 F7（阶段 4 契约 4.4）：放行之前判定，任何规则和授权都盖不过。

只在「有放行规则或授权匹配」时判定，按 F1 到 F7 的顺序取第一条命中的代码；判断不了的
一律算命中（不放行）。F5、F7 要读 ``sync_store.db``，用调用方的连接（判定的写事务）；
其余判据在开写事务之前算好，由 :class:`ReleaseFacts` 带进来。
"""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass
from typing import Any, FrozenSet, Iterable, Optional

from src.standing_rules.classify import normalize_recipient, payload_recipient_strings
from src.standing_rules.models import RELEASABLE_ACTION_CLASSES, RELEASE_RATE_PER_HOUR
from src.standing_rules.session_facts import SessionFacts

_HOUR_MS = 3600 * 1000

#: F3：只有人在本机界面里开的普通会话能放行。``origin`` 为空或 ``interactive``，
#: 锚点是 ``general``；其余（锚定邮件或事项、助手和群的会话、读不出）一律挡住。
_OWNER_ORIGINS = (None, "interactive")
_OWNER_ANCHOR = "general"


@dataclass(frozen=True)
class MailRecipients:
    """一封信的收件人，给放行的「全部」匹配和 F5、F6 用。"""

    #: 规范化、去重、保序；解析不出的不在里面。
    addresses: tuple[str, ...]
    any_unparsable: bool
    has_bcc: bool

    @classmethod
    def of(cls, payload: Any) -> "MailRecipients":
        out: list[str] = []
        unparsable = False
        for raw in payload_recipient_strings(payload):
            address = normalize_recipient(raw)
            if address is None:
                unparsable = True
            elif address not in out:
                out.append(address)
        bcc = payload.get("bcc") if isinstance(payload, dict) else None
        has_bcc = isinstance(bcc, list) and any(isinstance(v, str) and v.strip() for v in bcc)
        return cls(addresses=tuple(out), any_unparsable=unparsable, has_bcc=has_bcc)


@dataclass(frozen=True)
class ReleaseFacts:
    """判定之前算好的事实。``mail`` 只对邮件有值。"""

    action_class: str
    context_mode: str
    #: 会话的来源和锚点；没有会话编号、查不到、读失败时为 None。
    session: Optional[SessionFacts]
    #: F4：后端自己查的一层和 Gateway 报的一层任一为真即为真。
    external_content: bool
    #: F6：Gateway 报的主题或正文命中敏感词（报不了时为真）。
    risky_content: bool
    mail: Optional[MailRecipients]


def _f3_external_origin(session: Optional[SessionFacts]) -> bool:
    if session is None:
        return True
    return session.origin not in _OWNER_ORIGINS or session.anchor_type != _OWNER_ANCHOR


def _f6_risky(facts: ReleaseFacts) -> bool:
    if facts.risky_content:
        return True
    mail = facts.mail
    if mail is None:
        return False
    return mail.has_bcc or mail.any_unparsable or not mail.addresses


def never_sent_to(
    conn: sqlite3.Connection, addresses: Iterable[str], self_addresses: FrozenSet[str]
) -> bool:
    """有任一地址本人从没给它发过信（F5 的「发过」判据）。

    「发过」= 联系人账本里这个地址（``contact_email``，不是旧地址）有一行 ``to`` 或 ``cc``
    的 ``contact_email_link``，对应邮件的 ``sender_email`` 在本人地址集合里。和联系人扫描
    累加 ``sent_to_count`` 的判据相同（``src/contacts/scanner.py`` 的 ``outgoing``、
    ``src/contacts/service.py`` 的 ``_sent_predicate``），但按地址查，不用人级的
    ``contact.sent_to_count``：后者把同一个人的所有地址、合并进来的地址都算在一起。
    只收到过对方来信只有 ``sender`` 行，不算。本人地址集合为空时一律算没发过。
    """
    if not self_addresses:
        return True
    marks = ", ".join("?" for _ in self_addresses)
    for address in addresses:
        row = conn.execute(
            "SELECT 1 FROM contact_email ce "
            "JOIN contact_email_link l ON l.email_id = ce.id "
            "JOIN email_metadata m ON m.internal_id = l.internal_id "
            "WHERE ce.email_normalized = ? AND ce.former_at IS NULL "
            f"AND l.role IN ('to', 'cc') AND m.sender_email IN ({marks}) LIMIT 1",
            (address, *sorted(self_addresses)),
        ).fetchone()
        if row is None:
            return True
    return False


def first_time_external(
    conn: sqlite3.Connection,
    addresses: Iterable[str],
    internal: FrozenSet[str],
    self_addresses: FrozenSet[str],
) -> bool:
    """F5：有不在内部域的地址，并且本人从没给它发过信。"""
    external = [a for a in addresses if a.rsplit("@", 1)[1] not in internal]
    return bool(external) and never_sent_to(conn, external, self_addresses)


def recent_release_count(conn: sqlite3.Connection, now_ms: int) -> int:
    (n,) = conn.execute(
        "SELECT COUNT(*) FROM standing_rule_hit WHERE outcome = 'allowed' AND created_at > ?",
        (now_ms - _HOUR_MS,),
    ).fetchone()
    return int(n)


def _f1_to_f4(facts: ReleaseFacts) -> Optional[str]:
    if facts.action_class not in RELEASABLE_ACTION_CLASSES:
        return "class_not_releasable"
    if facts.context_mode != "manual_chat":
        return "not_owner_present"
    if _f3_external_origin(facts.session):
        return "external_origin"
    if facts.external_content:
        return "external_content"
    return None


def grant_floor(facts: ReleaseFacts) -> Optional[str]:
    """建「本任务内」授权时过的 F1、F2、F3、F4、F6（契约 9.4 第 2 步）。"""
    floor = _f1_to_f4(facts)
    if floor is not None:
        return floor
    return "risky_content" if _f6_risky(facts) else None


def first_floor(
    conn: sqlite3.Connection,
    facts: ReleaseFacts,
    *,
    f5_addresses: Iterable[str],
    internal: FrozenSet[str],
    self_addresses: FrozenSet[str],
    now_ms: int,
) -> Optional[str]:
    """第一条命中的硬性清单代码；都不命中返回 None。

    ``f5_addresses`` 是要过 F5 的地址：这封信的收件人，「通常不问」规则还要加上它的整份
    清单（契约 4.5：每次判定时清单里每个地址都要过 F5）。
    """
    floor = _f1_to_f4(facts)
    if floor is not None:
        return floor
    if first_time_external(conn, f5_addresses, internal, self_addresses):
        return "first_time_external"
    if _f6_risky(facts):
        return "risky_content"
    if recent_release_count(conn, now_ms) >= RELEASE_RATE_PER_HOUR:
        return "release_rate"
    return None
