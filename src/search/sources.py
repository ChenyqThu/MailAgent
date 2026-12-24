"""五类内容各自的检索和展示。

``search_*`` 只取编号、时间和命中位置，返回全部命中，合并好会话或对话；
``*_items`` 只给当前页的行读正文、生成片段。字段含义见契约第 2、6、7 节。
"""

from __future__ import annotations

import json
import re
import sqlite3
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, tzinfo
from pathlib import PurePosixPath
from typing import Any, Iterable, Iterator, NamedTuple, Optional

from src.repository.email_models import _IN_CHUNK_SIZE, EmailCandidate
from src.repository.email_repository import EmailRepository
from src.repository.search_units import (
    TextIndex,
    compile_alternatives,
    raise_if_interrupted,
    short_column_ids,
)
from src.search.intent import SearchIntent
from src.search.ranking import composite_score, time_factor
from src.search.snippet import Highlighter, build_snippet, highlight
from src.teams.public_sanitize import redact_teams_sensitive_urls

THREAD_MAILS_MAX = 20
#: 会话里其他邮件只在正文前面找命中，后面基本是引用的往来原文。
_THREAD_TEXT_CHARS = 8000
_MERGE_WINDOW_SECONDS = 30 * 86400

TEAMS_INDEX = TextIndex(
    trigram="teams_message_fts_trigram",
    unicode="teams_message_fts",
    columns=("content_text", "subject", "sender_name"),
    unicode_columns=("content_text", "subject", "sender_name"),
    bigram="teams_message_fts_cjk2",
    bigram_columns={
        "content_text": "content_bg", "subject": "subject_bg", "sender_name": "sender_bg",
    },
)
LIBRARY_INDEX = TextIndex(
    trigram="library_fts_trigram",
    unicode="library_fts",
    columns=("filename", "text_content"),
    unicode_columns=("filename", "text_content"),
    bigram="library_fts_cjk2",
    bigram_columns={"filename": "filename_bg", "text_content": "text_bg"},
    rank_pairs=False,
)

_REPLY_PREFIX_RE = re.compile(
    r"^(?:\s*(?:re|fwd?|aw|回复|答复|转发)\s*(?:\[\d+\])?\s*[:：])+", re.IGNORECASE
)
_ADDRESS_RE = re.compile(r"[\w.+'-]+@[\w.-]+")


@dataclass
class Row:
    """时间线里的一行。"""

    kind: str
    #: 这一行代表的主键。
    key: int
    score: float
    timestamp: Optional[float]
    matched: str
    #: 只在附件内容里命中。
    weak: bool = False
    #: 会话里命中的邮件，得分最高的在前。
    mails: list[EmailCandidate] = field(default_factory=list)
    thread_ids: set[str] = field(default_factory=set)
    #: 同一对话同一天命中的消息数。
    day_count: int = 1

    @property
    def id(self) -> str:
        return f"{self.kind}:{self.key}"


def _chunks(ids: Iterable[int]) -> Iterator[list[int]]:
    pending = list(ids)
    for i in range(0, len(pending), _IN_CHUNK_SIZE):
        yield pending[i : i + _IN_CHUNK_SIZE]


def _select_in(conn: sqlite3.Connection, sql: str, ids: Iterable[int]) -> list[sqlite3.Row]:
    """``sql`` 里的 ``{ids}`` 换成占位符，分批执行。"""
    rows: list[sqlite3.Row] = []
    for chunk in _chunks(ids):
        rows += conn.execute(sql.replace("{ids}", ",".join("?" * len(chunk))), chunk).fetchall()
    return rows


def iso_date(timestamp: Optional[float], tz: tzinfo) -> Optional[str]:
    return None if timestamp is None else datetime.fromtimestamp(timestamp, tz).isoformat()


# ---------------------------------------------------------------------------
# 邮件
# ---------------------------------------------------------------------------


def search_mail(
    conn: sqlite3.Connection, repo: EmailRepository, intent: SearchIntent, now: Optional[float]
) -> list[Row]:
    candidates = repo.find_email_candidates(conn, intent.parsed, extra_filters=[], now=now)
    undated = [c.internal_id for c in candidates if c.timestamp is None]
    if undated:
        sql = "SELECT internal_id, created_at FROM email_metadata WHERE internal_id IN ({ids})"
        created = {iid: ts or 0.0 for iid, ts in _select_in(conn, sql, undated)}
        # 刚发出的邮件还没有收件时间，按入库时间显示，分数也按它重算。
        for i, c in enumerate(candidates):
            if c.timestamp is None:
                stored = created.get(c.internal_id, 0.0)
                score = c.score / time_factor(None, now) * time_factor(stored, now)
                candidates[i] = c._replace(timestamp=stored, score=score)
    threads: dict[str, list[EmailCandidate]] = defaultdict(list)
    headers = mail_headers(conn, [c.internal_id for c in candidates])
    for candidate in candidates:
        threads[headers[candidate.internal_id].thread_id].append(candidate)
    return _merge_same_title(
        conn, headers,
        [_mail_row(mails, {thread_id}) for thread_id, mails in threads.items()],
    )


class MailHeader(NamedTuple):
    #: 没有会话编号的邮件自成一个会话。
    thread_id: str
    subject: str
    sender: str


def mail_headers(conn: sqlite3.Connection, ids: Iterable[int]) -> dict[int, MailHeader]:
    # 加号让 SQLite 扫 idx_email_search_header，不按主键逐封读邮件表。
    rows = conn.execute(
        "SELECT internal_id, thread_id, subject, sender_email FROM email_metadata "
        "WHERE +internal_id IN (SELECT value FROM json_each(?))",
        (json.dumps(list(ids)),),
    ).fetchall()
    return {
        iid: MailHeader(thread_id or f"mail:{iid}", subject or "", sender or "")
        for iid, thread_id, subject, sender in rows
    }


def _mail_row(mails: list[EmailCandidate], thread_ids: set[str]) -> Row:
    if len(mails) > 1:
        mails.sort(key=lambda c: (c.score, c.timestamp or 0.0), reverse=True)
    best = mails[0]
    return Row(
        kind="mail",
        key=best.internal_id,
        score=best.score,
        timestamp=max([c.timestamp for c in mails]),
        matched=best.matched,
        weak=best.matched == "attachment" and all(c.matched == "attachment" for c in mails),
        mails=mails,
        thread_ids=thread_ids,
    )


def _merge_same_title(
    conn: sqlite3.Connection, headers: dict[int, MailHeader], rows: list[Row]
) -> list[Row]:
    """会话编号断开的邮件：标题相同、参与人有重叠、相隔不超过 30 天的合成一行。"""
    by_title: dict[str, list[Row]] = defaultdict(list)
    for row in rows:
        title = " ".join(_REPLY_PREFIX_RE.sub("", headers[row.key].subject).split())
        # 没有标题的邮件互不相干，用编号占位。
        by_title[title.casefold() or row.id].append(row)
    people = _Participants(conn, headers)
    merged: list[Row] = []
    for group in by_title.values():
        if len(group) == 1:
            merged += group
            continue
        clusters: list[list[Row]] = []
        for row in sorted(group, key=lambda r: r.timestamp or 0.0, reverse=True):
            for members in clusters:
                gap = (members[0].timestamp or 0.0) - (row.timestamp or 0.0)
                if gap <= _MERGE_WINDOW_SECONDS and any(
                    people.overlap(row.key, member.key) for member in members
                ):
                    members.append(row)
                    break
            else:
                clusters.append([row])
        merged += [
            members[0]
            if len(members) == 1
            else _mail_row(
                [mail for row in members for mail in row.mails],
                set().union(*(row.thread_ids for row in members)),
            )
            for members in clusters
        ]
    return merged


class _Participants:
    """邮件的发件人、收件人和抄送人。大多数同名邮件来自同一个发件人，先比发件人，不同才去读收件人。"""

    def __init__(self, conn: sqlite3.Connection, headers: dict[int, MailHeader]) -> None:
        self._conn = conn
        self._headers = headers
        # 每封邮件都有自己，算进去就等于没有「参与人重叠」这个条件。
        self._own = {
            row[0]
            for row in conn.execute(
                "SELECT email_normalized FROM contact_email "
                "WHERE contact_id IN (SELECT id FROM contact WHERE is_self = 1)"
            )
        }
        self._parsed: dict[int, set[str]] = {}

    def overlap(self, first: int, second: int) -> bool:
        sender = self._headers[first].sender
        if sender and sender == self._headers[second].sender and sender not in self._own:
            return True
        return not self._addresses(first).isdisjoint(self._addresses(second))

    def _addresses(self, iid: int) -> set[str]:
        if iid not in self._parsed:
            row = self._conn.execute(
                "SELECT sender, to_addr, cc_addr FROM email_metadata WHERE internal_id = ?", (iid,)
            ).fetchone()
            # 检索途中邮件可能被删掉，这时没有参与人。
            found = set(_ADDRESS_RE.findall(" ".join(text or "" for text in row or ()).lower()))
            self._parsed[iid] = (found - self._own) or found
        return self._parsed[iid]


def mail_items(
    conn: sqlite3.Connection,
    repo: EmailRepository,
    rows: list[Row],
    highlighter: Highlighter,
    tz: tzinfo,
) -> dict[str, dict[str, Any]]:
    shown: dict[str, list[EmailCandidate]] = {}
    for row in rows:
        newest = sorted(row.mails, key=lambda c: c.timestamp or 0.0, reverse=True)
        shown[row.id] = newest[:THREAD_MAILS_MAX] if len(newest) > 1 else []
    needed = {c.internal_id: c for row in rows for c in (row.mails[0], *shown[row.id])}
    meta = {
        row["internal_id"]: row
        for row in _select_in(
            conn,
            "SELECT internal_id, subject, sender, sender_name, mailbox "
            "FROM email_metadata WHERE internal_id IN ({ids})",
            needed,
        )
    }
    in_thread = {c.internal_id for mails in shown.values() for c in mails}
    # 标题里已经有全部搜索词的行不显示片段，不读它的正文。
    leading = {
        iid
        for iid in (row.mails[0].internal_id for row in rows)
        if iid in in_thread
        or iid in meta and not highlighter.hits_all(meta[iid]["subject"] or "")
    }
    texts = repo.load_email_texts(conn, [needed[iid] for iid in leading])
    texts |= repo.load_email_texts(
        conn, [needed[iid] for iid in in_thread - leading], max_chars=_THREAD_TEXT_CHARS
    )
    filenames = dict(
        _select_in(
            conn,
            "SELECT id, filename FROM email_attachment WHERE id IN ({ids})",
            [
                row.mails[0].attachment_id
                for row in rows
                if row.matched in ("filename", "attachment")
            ],
        )
    )

    def snippet(mail: EmailCandidate) -> list[dict[str, Any]]:
        return build_snippet(texts.get(mail.internal_id, (None, None))[1], highlighter)

    def sender(mail: EmailCandidate) -> str:
        return meta[mail.internal_id]["sender_name"] or meta[mail.internal_id]["sender"] or ""

    items: dict[str, dict[str, Any]] = {}
    for row in rows:
        best = row.mails[0]
        if best.internal_id not in meta:
            continue
        subject = meta[best.internal_id]["subject"] or ""
        item = _item(
            row, sender(best), subject, highlighter, tz,
            snippet=[] if highlighter.hits_all(subject) else snippet(best),
            ref={
                "internal_id": best.internal_id, "mailbox": meta[best.internal_id]["mailbox"],
            },
        )
        thread = [mail for mail in shown[row.id] if mail.internal_id in meta]
        if len(thread) > 1:
            item["thread"] = [
                {
                    "internal_id": mail.internal_id,
                    "who": sender(mail),
                    "date": iso_date(mail.timestamp, tz),
                    "snippet": snippet(mail),
                }
                for mail in thread
            ]
            item["thread_count"] = len(row.mails)
        if row.matched in ("filename", "attachment"):
            item["filename"] = filenames.get(best.attachment_id) or ""
        items[row.id] = item
    return items


# ---------------------------------------------------------------------------
# 其他类型
# ---------------------------------------------------------------------------


def _match_units(
    conn: sqlite3.Connection,
    intent: SearchIntent,
    index: TextIndex,
    *,
    narrow: tuple[str, str],
    names_table: Optional[str] = None,
    bigram_ready: bool = True,
) -> Optional[dict[int, tuple[str, float]]]:
    """编号 → (命中位置, 分值)；没有搜索词时返回 ``None``，表示不限。

    ``narrow`` 是 (命中位置, 列名)：所有词都落在这一列时用这个命中位置，否则算正文。
    ``names_table`` 指定一张另存这一列的表，补上没有进全文索引的行。
    """
    if not intent.units:
        return None
    matched, column = narrow
    inside: Optional[set[int]] = None
    scores: Optional[dict[int, float]] = None
    for unit in intent.units:
        here = set(index.match(conn, unit, columns=(column,), bigram_ready=bigram_ready))
        if names_table:
            here |= short_column_ids(conn, unit, table=names_table, key="id", column=column)
        everywhere = index.match(conn, unit, ranked=True, bigram_ready=bigram_ready)
        for rowid in here:
            everywhere.setdefault(rowid, 0.0)
        inside = here if inside is None else inside & here
        if scores is None:
            scores = everywhere
        else:
            scores = {i: s + everywhere[i] for i, s in scores.items() if i in everywhere}
    return {
        rowid: (matched if rowid in inside else "body", score / len(intent.units))
        for rowid, score in scores.items()
    }


def _excluded_ids(
    conn: sqlite3.Connection, intent: SearchIntent, index: TextIndex, *, bigram_ready: bool = True
) -> set[int]:
    excluded: set[int] = set()
    for term in intent.parsed.neg_fts_terms:
        unit = compile_alternatives([term], latin_trigram=False)
        excluded.update(index.match(conn, unit, bigram_ready=bigram_ready))
    return excluded


def _contains(intent: SearchIntent, text: str) -> bool:
    """小表直接按子串匹配。"""
    lowered = text.casefold()
    return all(any(w.casefold() in lowered for w in group) for group in intent.required)


def _is_excluded(intent: SearchIntent, text: str) -> bool:
    lowered = text.casefold()
    return any(t.value.casefold() in lowered for t in intent.parsed.neg_fts_terms)


def _item(
    row: Row,
    who: str,
    title: str,
    highlighter: Highlighter,
    tz: tzinfo,
    *,
    snippet: list[dict[str, Any]],
    ref: dict[str, Any],
) -> dict[str, Any]:
    return {
        "id": row.id,
        "kind": row.kind,
        "who": who,
        "who_hit": highlighter.pattern_for(who) is not None,
        "title": highlight(title, highlighter),
        "snippet": snippet,
        "matched": row.matched,
        "date": iso_date(row.timestamp, tz),
        "ref": ref,
    }


def search_teams(
    conn: sqlite3.Connection, intent: SearchIntent, now: Optional[float], tz: tzinfo
) -> list[Row]:
    if intent.mail_only:
        return []
    account = conn.execute(
        "SELECT account_id FROM teams_account WHERE auth_state != 'disconnected' "
        "ORDER BY updated_at_ms DESC LIMIT 1"
    ).fetchone()
    if account is None:
        return []
    matches = _match_units(conn, intent, TEAMS_INDEX, narrow=("who", "sender_name"))
    if matches is not None and not matches:
        return []
    excluded = _excluded_ids(conn, intent, TEAMS_INDEX)
    sql = (
        "SELECT id, conversation_id, sender_name, sent_at_ms FROM teams_message "
        "WHERE account_id = ? AND kind NOT IN ('system', 'call') AND deleted_at_ms IS NULL"
    )
    params = [account[0]]
    if matches is not None:
        # 加号让 SQLite 扫 idx_teams_msg_search_covering，不按主键逐条读带正文的消息表。
        sql += " AND +id IN (SELECT value FROM json_each(?))"
        params.append(json.dumps(list(matches)))
    days: dict[tuple[str, Any], Row] = {}
    for rowid, conversation, sender, sent_at_ms in conn.execute(sql, params):
        if rowid in excluded:
            continue
        timestamp = sent_at_ms / 1000
        if not intent.allows_time(timestamp) or not intent.allows_sender(sender or ""):
            continue
        matched, relevance = matches[rowid] if matches is not None else ("body", 0.0)
        row = Row(
            kind="teams",
            key=rowid,
            score=composite_score(matched, relevance, timestamp, now),
            timestamp=timestamp,
            matched=matched,
        )
        day = (conversation, datetime.fromtimestamp(timestamp, tz).date())
        current = days.get(day)
        if current is None:
            days[day] = row
        elif (row.score, timestamp) > (current.score, current.timestamp):
            row.day_count = current.day_count + 1
            days[day] = row
        else:
            current.day_count += 1
    return list(days.values())


def teams_items(
    conn: sqlite3.Connection, rows: list[Row], highlighter: Highlighter, tz: tzinfo
) -> dict[str, dict[str, Any]]:
    found = {
        r["id"]: r
        for r in _select_in(
            conn,
            "SELECT m.id, m.conversation_id, m.message_id, m.thread_root_id, m.sender_name, "
            "m.subject, m.content_text, c.chat_type, "
            "COALESCE(NULLIF(c.display_name, ''), c.topic) AS chat_title "
            "FROM teams_message m JOIN teams_conversation c "
            "ON c.account_id = m.account_id AND c.conversation_id = m.conversation_id "
            "WHERE m.id IN ({ids})",
            [row.key for row in rows],
        )
    }
    items: dict[str, dict[str, Any]] = {}
    for row in rows:
        message = found.get(row.key)
        if message is None:
            continue
        text = redact_teams_sensitive_urls(message["content_text"] or message["subject"] or "")
        item = _item(
            row, message["sender_name"] or "", "", highlighter, tz,
            snippet=[],
            ref={
                "conversation_id": message["conversation_id"],
                "message_id": message["message_id"],
                "thread_root_id": message["thread_root_id"],
                "chat_type": message["chat_type"],
            },
        )
        item["title"] = build_snippet(text, highlighter)
        item["chat_title"] = (
            None if message["chat_type"] == "oneOnOne" else message["chat_title"]
        )
        item["day_count"] = row.day_count
        items[row.id] = item
    return items


_MATTER_TEXT = (
    "description", "current_summary", "status_text", "items_text", "stakeholders_text",
    "notes_text",
)


def search_matters(
    conn: sqlite3.Connection, intent: SearchIntent, now: Optional[float]
) -> list[Row]:
    if intent.mail_only or intent.senders:
        return []
    rows: list[Row] = []
    for record in _matter_records(conn):
        title = record["title"]
        everything = "\n".join([title, *(record[column] or "" for column in _MATTER_TEXT)])
        timestamp = record["updated_at"] / 1000
        if (
            not _contains(intent, everything)
            or _is_excluded(intent, everything)
            or not intent.allows_time(timestamp)
        ):
            continue
        matched = "title" if intent.units and _contains(intent, title) else "body"
        rows.append(
            Row(
                kind="matter",
                key=record["id"],
                score=composite_score(matched, 0.0, timestamp, now),
                timestamp=timestamp,
                matched=matched,
            )
        )
    return rows


def _matter_records(conn: sqlite3.Connection) -> list[sqlite3.Row]:
    columns = ", ".join(f"d.{column}" for column in _MATTER_TEXT)
    return conn.execute(
        f"SELECT m.id, m.public_id, m.title, m.status, m.owner_id, m.updated_at, {columns} "
        "FROM matter m LEFT JOIN matter_search_document d ON d.matter_id = m.id "
        "WHERE m.deleted_at IS NULL AND m.archived_at IS NULL AND m.builtin IS NULL"
    ).fetchall()


def matter_items(
    conn: sqlite3.Connection, rows: list[Row], highlighter: Highlighter, tz: tzinfo
) -> dict[str, dict[str, Any]]:
    found = {record["id"]: record for record in _matter_records(conn)}
    items: dict[str, dict[str, Any]] = {}
    for row in rows:
        record = found.get(row.key)
        if record is None:
            continue
        text = "\n".join(record[column] for column in _MATTER_TEXT if record[column])
        item = _item(
            row, record["owner_id"] or "", record["title"], highlighter, tz,
            snippet=[] if highlighter.hits_all(record["title"]) else build_snippet(text, highlighter),
            ref={"public_id": record["public_id"]},
        )
        item["status"] = record["status"]
        items[row.id] = item
    return items


def _library_bigrams_ready(conn: sqlite3.Connection) -> bool:
    try:
        return conn.execute("SELECT 1 FROM library_cjk2_pending LIMIT 1").fetchone() is None
    except sqlite3.OperationalError as e:
        raise_if_interrupted(e)
        return False  # 资料库还没有被当前版本打开过。


def search_files(
    conn: sqlite3.Connection, intent: SearchIntent, now: Optional[float]
) -> list[Row]:
    if intent.mail_only or intent.senders:
        return []
    matches = _match_units(
        conn, intent, LIBRARY_INDEX, narrow=("title", "filename"), names_table="library_file",
        bigram_ready=_library_bigrams_ready(conn),
    )
    if matches is not None and not matches:
        return []
    rows: list[Row] = []
    for file_id, timestamp in allowed_files(conn, intent).items():
        if matches is not None and file_id not in matches:
            continue
        matched, relevance = matches[file_id] if matches is not None else ("body", 0.0)
        rows.append(
            Row(
                kind="file",
                key=file_id,
                score=composite_score(matched, relevance, timestamp, now),
                timestamp=timestamp,
                matched=matched,
            )
        )
    return rows


def allowed_files(conn: sqlite3.Connection, intent: SearchIntent) -> dict[int, float]:
    """满足日期条件和排除词的文件及其修改时间。"""
    excluded = _excluded_ids(
        conn, intent, LIBRARY_INDEX, bigram_ready=_library_bigrams_ready(conn)
    )
    return {
        file_id: timestamp
        for file_id, filename, timestamp in conn.execute(
            "SELECT id, filename, COALESCE(mtime, updated_at) FROM library_file "
            "WHERE status = 'present'"
        )
        if file_id not in excluded
        and not _is_excluded(intent, filename)
        and intent.allows_time(timestamp)
    }


def file_items(
    conn: sqlite3.Connection, rows: list[Row], highlighter: Highlighter, tz: tzinfo
) -> dict[str, dict[str, Any]]:
    found = {
        r["id"]: r
        for r in _select_in(
            conn,
            "SELECT f.id, f.filename, f.parent_path, m.label, t.text_content "
            "FROM library_file f LEFT JOIN library_mount m ON m.id = f.mount_id "
            "LEFT JOIN library_text t ON t.file_id = f.id WHERE f.id IN ({ids})",
            [row.key for row in rows],
        )
    }
    items: dict[str, dict[str, Any]] = {}
    for row in rows:
        record = found.get(row.key)
        if record is None:
            continue
        filename = record["filename"]
        folder = "/".join(p for p in (record["label"], record["parent_path"]) if p)
        item = _item(
            row, PurePosixPath(folder).name, filename, highlighter, tz,
            snippet=[]
            if highlighter.hits_all(filename)
            else build_snippet(record["text_content"], highlighter),
            ref={"file_id": row.key},
        )
        item["ext"] = PurePosixPath(filename).suffix.lstrip(".").lower()
        item["folder"] = folder
        items[row.id] = item
    return items


def search_people(conn: sqlite3.Connection, intent: SearchIntent) -> list[Row]:
    if intent.conditions or not intent.units:
        return []
    ranked: list[tuple[bool, int, int]] = []
    for record in _contact_records(conn):
        names = " ".join(
            record[c] or "" for c in ("display_name", "formal_name", "name_variants_json")
        )
        everything = f"{names} {record['organization'] or ''} {record['emails'] or ''}"
        if not _contains(intent, everything) or _is_excluded(intent, everything):
            continue
        by_name = record["kind"] == "person" and all(
            _names_person(word, names) for word in intent.words
        )
        ranked.append((by_name, record["mail_count"], record["id"]))
    ranked.sort(reverse=True)
    return [
        Row(
            kind="person",
            key=contact_id,
            score=composite_score("name" if by_name else "who", 0.0, None, None),
            timestamp=None,
            matched="name" if by_name else "who",
        )
        for by_name, _, contact_id in ranked
    ]


def _names_person(word: str, names: str) -> bool:
    """英文要从单词开头对上，两三个字母的要整个单词对上，否则 ``li`` 会命中大半个通讯录。"""
    if not word.isascii():
        return word.casefold() in names.casefold()
    tail = "" if len(word) >= 4 else r"\b"
    return re.search(rf"\b{re.escape(word)}{tail}", names, re.IGNORECASE) is not None


def _contact_records(conn: sqlite3.Connection) -> list[sqlite3.Row]:
    return conn.execute(
        "SELECT c.id, c.display_name, c.formal_name, c.name_variants_json, c.organization, "
        "c.kind, c.mail_count, GROUP_CONCAT(e.email_normalized, ' ') AS emails "
        "FROM contact c LEFT JOIN contact_email e ON e.contact_id = c.id "
        "WHERE c.merged_into IS NULL AND c.hidden_at IS NULL GROUP BY c.id"
    ).fetchall()


def person_items(
    conn: sqlite3.Connection, rows: list[Row], highlighter: Highlighter, tz: tzinfo
) -> dict[str, dict[str, Any]]:
    found = {
        r["id"]: r
        for r in _select_in(
            conn,
            "SELECT c.id, c.display_name, c.formal_name, c.organization, "
            "(SELECT e.email_normalized FROM contact_email e WHERE e.contact_id = c.id "
            " ORDER BY e.former_at IS NOT NULL, e.is_primary DESC, e.id LIMIT 1) AS email "
            "FROM contact c WHERE c.id IN ({ids})",
            [row.key for row in rows],
        )
    }
    items: dict[str, dict[str, Any]] = {}
    for row in rows:
        record = found.get(row.key)
        if record is None:
            continue
        name = record["display_name"] or record["formal_name"] or record["email"] or ""
        item = _item(
            row, name, name, highlighter, tz, snippet=[], ref={"contact_id": row.key}
        )
        item["email"] = record["email"]
        item["org"] = record["organization"]
        items[row.id] = item
    return items
