"""全套编造数据。所有时间相对 ``env.NOW``，人名、地址、公司都是虚构的。

邮件、通讯录、日历、Teams、对话直接写表；事项、资料库、报告、Agent、通知走服务层。
只由 serve.py 在 ``env.isolate()`` 之后调用。
"""

from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import struct
import subprocess
import time
import zlib
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from env import TIMEZONE

ME = "me@example.com"
HOUR, DAY = 3600.0, 86400.0

PEOPLE = [
    ("Ada Lin", "ada.lin"), ("Ben Ortiz", "ben.ortiz"), ("Chloe Park", "chloe.park"),
    ("Dev Rao", "dev.rao"), ("Emma Novak", "emma.novak"), ("Felix Braun", "felix.braun"),
    ("Grace Osei", "grace.osei"), ("Hiro Tanaka", "hiro.tanaka"), ("Iris Costa", "iris.costa"),
    ("Jonas Weber", "jonas.weber"), ("Kira Vance", "kira.vance"), ("Leo Marsh", "leo.marsh"),
    ("王一鸣", "wang.yiming"), ("赵清", "zhao.qing"), ("林夏", "lin.xia"),
]
SUBJECTS = [
    "Q2 launch checklist", "Budget review for the demo lab", "设计稿第二版反馈",
    "Vendor contract redlines", "Weekly sync notes", "新版首页文案确认",
    "Travel booking confirmation", "API rate limit question", "Onboarding plan draft",
    "Customer interview summary", "发布时间线调整", "Hiring panel availability",
    "Security questionnaire", "Invoice 2041", "Prototype feedback round",
]
# labels_json 里的五档优先级原文，对应界面的 critical / urgent / important / normal / low。
PRIORITIES = ["🔴 紧急", "🟠 紧迫", "🟡 重要", "🟢 一般", "⚪ 低"]
ACTIONS = ["需要回复", "需要决策", "需要Review", "需要会议", "仅供参考"]


def _insert(db: sqlite3.Connection, table: str, **values: object) -> int:
    cols = ",".join(values)
    marks = ",".join("?" * len(values))
    return db.execute(
        f"INSERT OR REPLACE INTO {table} ({cols}) VALUES ({marks})", list(values.values())
    ).lastrowid


def _png(width: int, height: int, rgb: tuple[int, int, int]) -> bytes:
    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))

    rows = b"".join(b"\x00" + bytes(rgb) * width for _ in range(height))
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(rows))
        + chunk(b"IEND", b"")
    )


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, ZoneInfo(TIMEZONE)).isoformat(timespec="seconds")


def _day_at(now: float, days: int, hour: int, minute: int = 0) -> float:
    base = datetime.fromtimestamp(now, ZoneInfo(TIMEZONE)) + timedelta(days=days)
    return base.replace(hour=hour, minute=minute, second=0, microsecond=0).timestamp()


def seed_mail(root: Path, db: sqlite3.Connection, now: float) -> dict[str, list[tuple[int, int]]]:
    """收件箱 60 封 + 发件箱、草稿、两个自定义文件夹。返回每个发件人的邮件。"""
    by_sender: dict[str, list[tuple[int, int]]] = {}

    def add(i: int, mailbox: str, subject: str, sender: tuple[str, str], thread: str, age: float, **flags: object) -> int:
        name, alias = sender
        mid = 1000 + i
        ts = now - age
        para = (
            f"Hi, this is a sample message about {subject}. "
            "Could you review the attached outline and reply by Thursday? "
        )
        html = (
            "<html><body>" + f"<p>{para}</p>" * (2 + i % 3)
            + "<ul><li>First point</li><li>Second point</li></ul></body></html>"
        )
        _insert(
            db, "email_metadata", internal_id=mid, message_id=f"<m{i}@example.com>",
            thread_id=thread, subject=subject, sender=f"{name} <{alias}@example.com>",
            sender_name=name, sender_email=f"{alias}@example.com", to_addr=ME,
            cc_addr="team@example.com", date_received=_iso(ts), mailbox=mailbox,
            sync_status="synced", created_at=ts, updated_at=ts, snippet=para[:120],
            imap_uid=mid, imap_uidvalidity=1, backend_origin="imap", account_email=ME, **flags,
        )
        _insert(
            db, "email_body", internal_id=mid, message_id=f"<m{i}@example.com>", body_html=html,
            body_markdown=para * 3, body_format="html", body_size_bytes=len(html),
            fetched_at=ts, fetched_source="imap",
        )
        return mid

    for i in range(60):
        person = PEOPLE[i % len(PEOPLE)]
        subject = SUBJECTS[i % len(SUBJECTS)] + ("" if i < 15 else f" ({i // 15})")
        thread = f"<t{i}@example.com>"
        # 前 4 封是同一个会话，给线程视图用。
        if i < 4:
            subject = SUBJECTS[0] if i == 0 else "Re: " + SUBJECTS[0]
            thread = "<thread-launch@example.com>"
        priority = PRIORITIES[i % 5]
        mid = add(
            i, "收件箱", subject, person, thread, 20 * 60 + i * 2.9 * HOUR,
            is_read=0 if i % 4 == 0 else 1, is_flagged=1 if i % 11 == 1 else 0,
            is_pinned=1 if i == 5 else 0, pinned_at=now if i == 5 else None,
            is_important=1 if i % 3 != 2 else 0, ai_priority=priority, ai_action=ACTIONS[i % 5],
            processing_status="AI Reviewed",
        )
        _insert(
            db, "llm_processing", internal_id=mid, mailbox="收件箱", status="success",
            model="sample-model", input_tokens=1200, output_tokens=180, latency_ms=900,
            created_at=now - i * HOUR, updated_at=now - i * HOUR,
            labels_json=json.dumps(
                {
                    "ai_summary": f"{person[0]} 想确认「{subject}」的范围和时间，需要在周四前回复。",
                    "key_points": "周四前回复\n确认范围\n附件里有大纲",
                    "category": "项目", "language": "English", "sender_priority": "同事",
                    "action_required": i % 5 != 4, "action_type": ACTIONS[i % 5],
                    "priority": priority, "urgency_reason": "周四截止" if i % 5 == 0 else "",
                    "mail_actions": [], "reply_suggestion_md": "Hi,\n\nThanks, I will reply by Thursday.\n\n----\nBest,",
                },
                ensure_ascii=False,
            ),
        )
        by_sender.setdefault(person[1], []).append((mid, int((now - i * 2.9 * HOUR) * 1000)))

    for k in range(6):
        add(100 + k, "发件箱", "Re: " + SUBJECTS[k], PEOPLE[0], f"<sent{k}@example.com>", 5 * HOUR + k * DAY, is_read=1)
    for k in range(3):
        add(120 + k, "草稿箱", "Draft: " + SUBJECTS[k + 3], ("Me", "me"), f"<draft{k}@example.com>", 2 * HOUR + k * DAY, is_read=1)
    for k in range(8):
        add(140 + k, "Projects" if k < 5 else "Receipts", SUBJECTS[k + 5], PEOPLE[k + 2], f"<folder{k}@example.com>", 3 * DAY + k * DAY, is_read=1 if k else 0)

    # 附件：第 1 封（会话最新一封）带三个，第 3 封带一个。
    files = [
        (1000, "launch-outline.pdf", "application/pdf", b"%PDF-1.4\n% sample\n%%EOF\n"),
        (1000, "mockup.png", "image/png", _png(320, 200, (188, 120, 96))),
        (1000, "budget.csv", "text/csv", b"item,cost\nlab,1200\ntravel,800\n"),
        (1002, "notes.txt", "text/plain", b"Sample notes.\n"),
    ]
    for internal_id, name, ctype, data in files:
        path = root / "data" / "attachments" / str(internal_id) / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        _insert(
            db, "email_attachment", internal_id=internal_id, filename=name, content_type=ctype,
            size_bytes=len(data), is_inline=0, local_path=str(path), created_at=now,
        )
    return by_sender


def seed_contacts(db: sqlite3.Connection, by_sender: dict[str, list[tuple[int, int]]], now: float) -> None:
    now_ms = int(now * 1000)
    ids = []
    for j, (name, alias) in enumerate(PEOPLE):
        mails = by_sender[alias]
        cid = _insert(
            db, "contact", display_name=name, organization="Example Co" if j % 4 else "Northwind",
            department=["Design", "Sales", "Platform"][j % 3],
            role_title=["Product designer", "Account manager", "Engineer"][j % 3], kind="person",
            manager_contact_id=ids[0] if j in (1, 2, 3) else None, manager_src="manual" if j in (1, 2, 3) else None,
            mail_count=len(mails), sent_to_count=j, first_seen_at=mails[-1][1], last_seen_at=mails[0][1],
            created_at=now_ms, updated_at=now_ms,
        )
        ids.append(cid)
        eid = _insert(
            db, "contact_email", contact_id=cid, email_normalized=f"{alias}@example.com", is_primary=1,
            mail_count=len(mails), first_seen_at=mails[-1][1], last_seen_at=mails[0][1], created_at=now_ms,
        )
        for mid, seen in mails:
            _insert(db, "contact_email_link", email_id=eid, internal_id=mid, role="sender", seen_at=seen)
    for kind, name, alias in [("robot", "Build Bot", "build-bot"), ("list", "Design List", "design-list")]:
        cid = _insert(db, "contact", display_name=name, kind=kind, mail_count=3, first_seen_at=now_ms, last_seen_at=now_ms - 9 * 86400_000, created_at=now_ms, updated_at=now_ms)
        _insert(db, "contact_email", contact_id=cid, email_normalized=f"{alias}@example.com", is_primary=1, mail_count=3, created_at=now_ms)
    _insert(
        db, "contact_suggestion", type="merge", contact_ids_json=json.dumps(ids[:2]),
        payload_json=json.dumps({"target_id": ids[0], "source_ids": [ids[1]]}),
        evidence_json=json.dumps([{"message_id": "<m0@example.com>", "quote": "Similar names"}]),
        evidence_fingerprint="sample-merge", confidence=0.62, created_at=now_ms,
    )


def seed_calendar(db: sqlite3.Connection, now: float) -> None:
    attendees = json.dumps([
        {"email": "ada.lin@example.com", "name": "Ada Lin", "status": "ACCEPTED"},
        {"email": ME, "name": "Me", "status": "NEEDS-ACTION"},
    ])
    events = [
        # (标题, 相对天数, 时, 分, 分钟数)
        ("Design review", 0, 11, 0, 60), ("1:1 with Ada", 0, 14, 0, 30), ("Launch sync", 0, 16, 30, 45),
        ("客户访谈", 1, 10, 0, 60), ("Budget walkthrough", 1, 15, 0, 30), ("Design review", 2, 9, 0, 45),
        ("Sprint planning", -1, 10, 0, 90), ("Lab tour", -2, 13, 0, 60), ("Hiring debrief", 3, 11, 30, 30),
        ("Vendor call", 6, 9, 30, 30), ("Quarterly review", 12, 10, 0, 120), ("Offsite", -12, 9, 0, 180),
    ]
    for k, (title, days, hour, minute, length) in enumerate(events):
        start = _day_at(now, days, hour, minute)
        _insert(
            db, "calendar_event", ical_uid=f"ev{k}@example.com", summary=title, dtstart_utc=start,
            dtend_utc=start + length * 60, status="CONFIRMED", calendar_name="Calendar" if k % 3 else "Team",
            response_status="NEEDS-ACTION" if k in (2, 9) else "ACCEPTED", organizer="ada.lin@example.com",
            location="Room 2" if k % 2 else "https://teams.microsoft.com/l/meetup-join/sample",
            description="Agenda: review open items.", attendees_json=attendees, source="caldav",
            last_synced_at=now, created_at=now, updated_at=now,
        )


def seed_teams(path: str, now: float) -> None:
    from src.teams.db import TeamsDb

    TeamsDb(path).initialize()
    db = sqlite3.connect(path)
    now_ms = int(now * 1000)
    account, me = "acc1", "8:orgid:me"
    _insert(db, "teams_account", account_id=account, tenant_id="ten1", user_mri=me, email=ME, display_name="Me", auth_state="ok", last_refresh_at_ms=now_ms, updated_at_ms=now_ms)
    _insert(db, "teams_sync_state", key="teams.enabled", value="true", updated_at_ms=now_ms)
    lines = [
        "Morning! Did the new build land?", "Yes, about an hour ago. Two flaky tests left.",
        "好的，我下午看一下设计稿。", "Can we move the review to 3pm?", "Works for me 👍",
        "Sharing the notes here: the main risk is the migration window.", "Sounds good, thanks!",
        "I'll post an update after lunch.",
    ]
    for ci in range(12):
        kind = ["oneOnOne", "group", "channel", "meeting"][ci % 4]
        name, alias = PEOPLE[ci % len(PEOPLE)]
        cid = f"19:conv{ci}@thread.v2"
        title = name if kind == "oneOnOne" else ["Launch crew", "General", "Design weekly"][ci % 3] + f" {ci}"
        last = now_ms - 600_000 - ci * 5400_000
        _insert(
            db, "teams_conversation", account_id=account, conversation_id=cid, chat_type=kind,
            display_name=title, topic=None if kind == "oneOnOne" else title,
            team_name="Product" if kind == "channel" else None, team_id="tm1" if kind == "channel" else None,
            member_count=2 if kind == "oneOnOne" else 6, roster_known=1, roster_verified_at_ms=now_ms,
            sync_policy_effective="full", last_message_id=last, last_message_at_ms=last,
            ingested_last_message_id=last, ingested_last_message_at_ms=last,
            server_read_horizon_id=last - (400_000 if ci % 3 == 0 else -1), last_synced_at_ms=now_ms,
            updated_at_ms=now_ms, is_pinned=1 if ci < 2 else 0,
        )
        members = [(f"8:orgid:{alias}", name, alias)] if kind == "oneOnOne" else [(f"8:orgid:{a}", n, a) for n, a in PEOPLE[:5]]
        for mri, display, mail in [*members, (me, "Me", "me")]:
            _insert(db, "teams_conversation_member", account_id=account, conversation_id=cid, mri=mri, display_name=display, email=f"{mail}@example.com", resolved_at_ms=now_ms)
        for q in range(14):
            mine = q % 3 == 1
            member = members[q % len(members)]
            ts = last - q * 170_000
            _insert(
                db, "teams_message", account_id=account, conversation_id=cid, message_id=ts, version=ts,
                kind="user", message_type="RichText/Html", sender_mri=me if mine else member[0],
                sender_name="Me" if mine else member[1], is_from_me=int(mine), sent_at_ms=ts,
                content_text=lines[(q + ci) % len(lines)], normalizer_version=1, ingested_at_ms=now_ms,
                reactions_json=json.dumps([{"key": "like", "count": 2}]) if q % 9 == 4 else None,
            )
    seed_teams_states(db, path, now_ms, account, me)
    db.commit()
    db.close()


def seed_teams_states(db: sqlite3.Connection, path: str, now_ms: int, account: str, me: str) -> None:
    """各种会话状态，时间排在普通会话之后。待处理项会带出今日页和主导航的数字，改由 teams.spec 在浏览器里给。"""
    media_root = Path(path).resolve().parent.parent / "teams_media"
    minute = 60_000
    everyone = {alias: (f"8:orgid:{alias}", name) for name, alias in PEOPLE} | {
        "me": (me, "Me"), "bot": ("28:release-bot", "Build Bot"), "guest": ("8:live:guest", "Noor Haddad"),
    }

    def conversation(cid: str, kind: str, title: str, last: int | None, members: list[str], **extra: object) -> None:
        values = {
            "display_name": title, "topic": None if kind == "oneOnOne" else title, "member_count": len(members),
            "roster_known": 1, "roster_verified_at_ms": now_ms, "sync_policy_effective": "full",
            "last_message_id": last, "last_message_at_ms": last, "server_read_horizon_id": last,
            "last_synced_at_ms": now_ms, "updated_at_ms": now_ms, **extra,
        }
        _insert(db, "teams_conversation", account_id=account, conversation_id=cid, chat_type=kind, **values)
        for alias in members:
            mri, name = everyone[alias]
            _insert(
                db, "teams_conversation_member", account_id=account, conversation_id=cid, mri=mri, display_name=name,
                email=f"{alias}@example.com", is_external=int(alias == "guest"), is_bot=int(alias == "bot"),
                resolved_at_ms=now_ms,
            )

    def message(cid: str, at: int, sender: str, text: str, html: str | None = None, files: list[tuple] | None = None, mentions: list[str] | None = None, **extra: object) -> int:
        mri, name = everyone[sender]
        values = {"kind": "user", "message_type": "RichText/Html", "sender_mri": mri, "sender_name": name, **extra}
        row = _insert(
            db, "teams_message", account_id=account, conversation_id=cid, message_id=at, version=at, sent_at_ms=at,
            is_from_me=int(sender == "me"), content_text=text, has_attachments=int(bool(files)),
            mentions_me=int("me" in (mentions or [])), normalizer_version=1, ingested_at_ms=now_ms, **values,
        )
        if html:
            _insert(db, "teams_message_raw", message_rowid=row, content_html=html)
        for ordinal, alias in enumerate(mentions or []):
            _insert(db, "teams_message_mention", message_rowid=row, ordinal=ordinal, mention_type="person", target_mri=everyone[alias][0], display_text=everyone[alias][1])
        for ordinal, (kind, filename, mime, size, state) in enumerate(files or []):
            cached = None
            if state == "cached":
                cached = f"seed/{row}-{ordinal}.png"
                (media_root / "seed").mkdir(parents=True, exist_ok=True)
                (media_root / cached).write_bytes(_png(360, 200, (150, 172, 190)))
            _insert(db, "teams_attachment", message_rowid=row, ordinal=ordinal, kind=kind, name=filename, mime=mime, size_bytes=size, remote_ref_json="{}", cache_state=state, cache_path=cached)
        return at

    def outbound(oid: str, cid: str, at: int, status: str, body: str, **extra: object) -> None:
        values = {"origin": "user", **extra}
        _insert(db, "teams_outbound", outbound_id=oid, client_message_id=f"client-{oid}", account_id=account, conversation_id=cid, status=status, body_markdown=body, created_at_ms=at, updated_at_ms=at, **values)

    # 头像图片只有一个人有，其余人走首字母。文件名和内容按 src/api/routers/teams.py 的头像缓存。
    photo = media_root / "avatars" / hashlib.sha256(b"user:8:orgid:grace.osei").hexdigest()[:32]
    photo.parent.mkdir(parents=True, exist_ok=True)
    photo.with_suffix(".img").write_bytes(_png(96, 96, (118, 140, 128)))
    photo.with_suffix(".json").write_text(json.dumps({"status": "ok", "mime": "image/png", "fetched_at_ms": now_ms}))

    # 群聊：引用、图片和文件、提及、机器人、重要、已编辑、已删除、系统事件、建议草稿、摘要。
    room = "19:room@thread.v2"
    end = now_ms - 18 * 60 * minute
    conversation(
        room, "group", "Release room", end, ["grace.osei", "hiro.tanaka", "jonas.weber", "me", "bot", "guest"],
        has_external_members=1, server_read_horizon_id=end - 25 * minute, composer_draft="Draft: I can take the changelog, ",
    )
    _insert(db, "teams_sync_state", key=f"watch.{account}.{room}", value="1", updated_at_ms=now_ms)
    message(room, end - 150 * minute, "hiro.tanaka", "Hiro Tanaka added Noor Haddad", kind="system")
    message(room, end - 149 * minute, "hiro.tanaka", "Hiro Tanaka changed the group name", kind="system")
    message(
        room, end - 140 * minute, "grace.osei", "Plan for this week: freeze on Thursday, then two rounds of checks.",
        "<p>Plan for this week:</p><ul><li>Freeze on <b>Thursday</b></li><li>Two rounds of checks</li></ul><p>Details are in <a href=\"https://docs.example.com/plan\">the plan</a>. Run <code>make verify</code> first.</p><pre><code>make verify\nmake package</code></pre>",
        importance="high", reactions_json=json.dumps([{"key": "like", "count": 3}, {"key": "heart", "count": 1}]),
    )
    asked = message(room, end - 120 * minute, "jonas.weber", "Here are the latest screens and the budget sheet.", files=[("image", "screens.png", "image/png", 48_200, "cached"), ("file", "budget-2026.xlsx", None, 18_400, "remote"), ("file", "old-export.zip", None, 9_000, "gone")])
    message(room, end - 118 * minute, "jonas.weber", "Second one follows tomorrow.")
    message(room, end - 100 * minute, "me", "Thanks. The second screen looks right to me.", quoted_message_id=asked, quoted_preview="Jonas Weber: Here are the latest screens and the budget sheet.")
    message(room, end - 99 * minute, "me", "I will check the numbers tonight.", edited_at_ms=end - 98 * minute)
    message(room, end - 80 * minute, "bot", "Nightly package 418 finished without errors.", kind="bot")
    message(room, end - 60 * minute, "hiro.tanaka", "", deleted_at_ms=end - 59 * minute)
    message(room, end - 50 * minute, "hiro.tanaka", "Call ended after 12 minutes", kind="call")
    first = message(room, end - 20 * minute, "grace.osei", "Me could you confirm the freeze time before noon?", "<p><at id=\"0\">Me</at> could you confirm the freeze time before noon?</p>", mentions=["me"])
    message(room, end - 10 * minute, "guest", "这边的翻译稿周四上午能给到，包含首页、帮助中心和更新说明三部分。如果时间有变化我会提前一天在群里说，麻烦大家先按这个时间排后面的检查。")
    message(room, end, "jonas.weber", "Sounds like a plan 👍")
    proposal = {"origin": "agent", "origin_run_id": "run-1"}
    outbound("p1", room, end + minute, "proposed", "The freeze starts Thursday at 18:00. I will post a reminder that morning.", quoted_message_id=first, **proposal)
    outbound("p2", room, end + 2 * minute, "proposed", "The checklist is here: https://docs.example.com/checklist", read_sources_json=json.dumps(["19:conv1@thread.v2"]), attachments_json=json.dumps([{"stageId": "st1", "filename": "checklist.pdf", "size": 20_480, "mime": "application/pdf"}]), **proposal)
    for kind, summary in (("unread", "Grace 在问冻结时间，需要中午前答复；翻译稿周四上午给到。"), ("today", "本周四冻结，之后做两轮检查。预算表和界面截图已经发到群里。")):
        _insert(
            db, "teams_digest", account_id=account, conversation_id=room, digest_kind=kind, first_message_id=asked, last_message_id=end,
            member_message_ids_json=json.dumps([asked, first, end]), segmenter_version=1, status="closed", ai_summary=summary,
            ai_topics_json=json.dumps([{"title": "冻结时间", "summary": "周四 18:00，等确认"}, {"title": "翻译", "summary": "周四上午交付三部分"}]),
            citations_json=json.dumps([{"messageId": first, "senderName": "Grace Osei"}, {"messageId": end - 10 * minute, "senderName": "Noor Haddad"}]),
            created_at_ms=now_ms, updated_at_ms=now_ms,
        )

    # 频道：带标题的主帖和回复。
    road = "19:roadmap@thread.tacv2"
    end = now_ms - 20 * 60 * minute
    channel = {"team_name": "Product", "team_id": "tm1"}
    conversation(road, "channel", "Product roadmap", end, ["ada.lin", "ben.ortiz", "me"], server_read_horizon_id=end - 40 * minute, **channel)
    root = message(road, end - 90 * minute, "ada.lin", "The draft for the next quarter is ready. Please add comments by Friday.", subject="Next quarter draft", reactions_json=json.dumps([{"key": "like", "count": 4}]))
    message(road, end - 70 * minute, "ben.ortiz", "I added two notes about the import flow.", thread_root_id=root)
    message(road, end - 65 * minute, "me", "Replied to both.", thread_root_id=root)
    message(road, end - 60 * minute, "me", "Office hours move to Wednesday this week.", subject="Office hours")
    message(road, end, "ben.ortiz", "Build Bot now posts the daily summary here.", subject="Daily summary", files=[("image", "summary.png", "image/png", 22_000, "cached")])
    conversation("19:announce@thread.tacv2", "channel", "Announcements", end - 30 * minute, ["ada.lin", "me"], sync_policy_effective="mentions_only", **channel)
    message("19:announce@thread.tacv2", end - 30 * minute, "ada.lin", "The office is closed on Monday.")

    # 会议：关联日程和逐字稿。
    meeting = "19:meeting_labtour@thread.v2"
    end = now_ms - 45 * 60 * minute
    conversation(meeting, "meeting", "Lab tour", end, ["ada.lin", "hiro.tanaka", "me"])
    message(meeting, end - 65 * minute, "ada.lin", "Meeting started", kind="call")
    message(meeting, end - 30 * minute, "hiro.tanaka", "I put the seating plan on the shared drive.")
    message(meeting, end, "me", "Thanks everyone, notes will follow.")
    _insert(db, "teams_meeting_link", ical_uid="ev7@example.com", thread_id=meeting, link_source="manual", access_status="ok", linked_at_ms=now_ms)
    talk = [
        ("Ada Lin", "Let's start with the new bench area."), ("Hiro Tanaka", "Power is ready, network comes next week."),
        ("Ada Lin", "Good. Then the visitors can come in on the second day."), ("", "Can you hear me now?"),
        ("Hiro Tanaka", "Yes. I will send the list of open items after this."),
    ]
    transcript = _insert(db, "teams_transcript", account_id=account, thread_id=meeting, recording_start_ms=end - 60 * minute, recording_end_ms=end, meeting_title="Lab tour", source="ams_vtt", speakers_json=json.dumps(["Ada Lin", "Hiro Tanaka"]), entry_count=len(talk), ingested_at_ms=now_ms)
    for ordinal, (speaker, text) in enumerate(talk):
        _insert(db, "teams_transcript_entry", transcript_id=transcript, ordinal=ordinal, start_offset_ms=ordinal * 47_000, end_offset_ms=ordinal * 47_000 + 9_000, speaker_name=speaker, text=text)

    # 单聊：发送队列的五种状态。
    direct = "19:kira_me@unq.gbl.spaces"
    end = now_ms - 50 * 60 * minute
    conversation(direct, "oneOnOne", "Kira Vance", end, ["kira.vance", "me"])
    message(direct, end - minute, "kira.vance", "Did the invoice go out?")
    message(direct, end, "me", "Checking now.")
    outbound("o1", direct, now_ms - 5 * minute, "failed", "It went out this morning.", error_code="UPSTREAM_ERROR", error_message="Teams did not accept the message")
    outbound("o2", direct, now_ms - 4 * minute, "unknown", "The number is 2041.")
    outbound("o3", direct, now_ms - 3 * minute, "sending", "Payment is due in 30 days.")
    outbound("o4", direct, now_ms + minute - 3_000, "queued", "I will attach the PDF as well.", send_at_ms=now_ms + minute + 7_000, quoted_message_id=end - minute, mentions_json=json.dumps([{"mri": "8:orgid:kira.vance", "displayName": "Kira Vance"}]), attachments_json=json.dumps([{"stageId": "st2", "filename": "invoice-2041.pdf", "size": 20_480, "mime": "application/pdf"}]))

    # 长名字、部分同步、没有消息、没有权限、个人备忘。
    end = now_ms - 60 * 60 * minute
    long_title = "Spring release planning and cross-team dependency review with regional partners"
    conversation("19:longname@thread.v2", "group", long_title, end, ["ada.lin", "ben.ortiz", "chloe.park", "me"], sync_policy_effective="metadata_only")
    message("19:longname@thread.v2", end - minute, "chloe.park", "https://docs.example.com/planning/" + "section-" * 24 + "end")
    message("19:longname@thread.v2", end, "me", "This one is long on purpose. " * 12)
    conversation("19:quiet@thread.v2", "group", "Quiet corner", None, ["ada.lin", "ben.ortiz", "me"], sync_policy_effective="mentions_only")
    conversation("19:partner@thread.v2", "meeting", "Partner briefing", end - 60 * minute, ["guest", "me"], has_external_members=1, access_status="forbidden")
    message("19:partner@thread.v2", end - 60 * minute, "guest", "Agenda is attached to the invite.")
    conversation("48:notes", "notes", "Notes", end - 90 * minute, ["me"])
    message("48:notes", end - 90 * minute, "me", "Ask about the badge reader.")


def seed_matters(db_path: str, now: float) -> None:
    from src.matters.models import MATTER_PROGRESS_KINDS
    from src.matters.repository import MatterRepository
    from src.matters.run_service import MatterRunService

    service = MatterRunService(MatterRepository(db_path))
    now_ms = int(now * 1000)
    day_ms = 86400_000
    counter = [0]

    def write(method, *args, **kwargs):
        counter[0] += 1
        return method(*args, idempotency_key=f"seed-{counter[0]}", source="desktop_ui", **kwargs)

    matters = [
        ("Launch v2 onboarding", "active", "at_risk", "p0", 3, ["发布", "onboarding"]),
        ("Vendor contract renewal", "waiting", "on_track", "p1", 9, ["合同"]),
        ("客户访谈计划", "active", "on_track", "p2", 14, ["研究"]),
        ("Demo lab budget", "inbox", "unknown", "p2", -2, []),
        ("Hiring: product designer", "blocked", "off_track", "p1", 21, ["招聘"]),
        ("Security questionnaire", "done", "on_track", "p3", -6, []),
    ]
    for index, (title, status, health, priority, due, tags) in enumerate(matters):
        created = write(
            service.create_matter,
            {
                "title": title, "status": status, "health": health, "priority": priority,
                "due_at": now_ms + due * day_ms, "tags": tags,
                "background": "Sample background for this matter.", "goal": "Finish by end of the month.",
                "goal_checks": [{"id": "g1", "text": "Plan agreed", "done": True}, {"id": "g2", "text": "Rollout finished", "done": False}],
            },
        )
        pid, version = created["matter"]["public_id"], created["version"]
        items = [
            ("milestone", "Plan signed off", {"description": "The first gate."}),
            ("action", "Draft the outline", {"status": "done", "completed_at": now_ms - day_ms}),
            ("action", "Review with the design team", {"status": "in_progress", "due_at": now_ms - day_ms}),
            ("action", "Send the summary to stakeholders", {"status": "open", "due_at": now_ms + 2 * day_ms}),
            ("action", "等供应商回复", {"status": "waiting"}),
            ("decision", "Keep the current rollout window", {}),
            ("blocker", "Waiting on legal review", {}),
            ("question", "Who owns the follow-up?", {}),
        ]
        for kind, item_title, extra in items if index == 0 else items[:4]:
            version = write(service.create_item, pid, {"kind": kind, "title": item_title, **extra}, expected_version=version)["version"]
        if index != 0:
            continue
        for name, alias, tier in [("Ada Lin", "ada.lin", "core"), ("Ben Ortiz", "ben.ortiz", "core")]:
            version = write(
                service.create_stakeholder, pid,
                {"display_name": name, "email": f"{alias}@example.com", "role": "Reviewer", "is_waiting_on": alias == "ben.ortiz"},
                expected_version=version,
            )["version"]
        for data in [
            {"source_resource": {"provider": "mailagent", "kind": "email", "internal_id": 1000, "link_scope": "thread"}},
            {"provider": "web", "kind": "url", "external_key": "https://example.com/spec", "canonical_url": "https://example.com/spec", "title": "Onboarding spec", "pinned": True, "confirmed": True},
        ]:
            version = write(service.add_resource, pid, data, expected_version=version)["version"]
        for k, text in enumerate(["Kickoff done", "Draft reviewed by design", "Legal asked for one change"]):
            version = write(
                service.add_progress, pid,
                {"kind": MATTER_PROGRESS_KINDS[k % len(MATTER_PROGRESS_KINDS)], "title": text, "body": "Sample detail.", "happened_at": now_ms - (3 - k) * day_ms},
                expected_version=version,
            )["version"]
        version = write(service.add_note, pid, {"title": "A short note about the next step."}, expected_version=version)["version"]
        # 一份等待评审的提案。
        run = write(service.enqueue_run, pid)
        run_id = int(run["run"]["id"])
        service.mark_started(run_id)
        result = service.propose_update(
            pid, run_id,
            {
                "summary": "Legal review is the only open risk; suggest moving the due date by two days.",
                "confidence": 0.8,
                "changes": [
                    {"id": "c1", "kind": "field", "target": {"field": "health"}, "before": "at_risk", "after": "off_track"},
                    {"id": "c2", "kind": "progress", "progress": {"kind": MATTER_PROGRESS_KINDS[0], "title": "Legal review requested"}},
                    {"id": "c3", "kind": "action", "after": {"title": "Chase the legal review"}},
                ],
            },
        )
        print(f"[seed] proposal: {result}", flush=True)
        service.finish_run(run_id, status="ok")


def seed_tasks(db_path: str, now: float) -> None:
    """任务页和今日页用的任务：收集箱和一个单独的事项，任务的每种处境各一条。"""
    from src.matters.attention import AttentionFact, AttentionService
    from src.matters.inbox import ensure_inbox
    from src.matters.intake import intake_resource
    from src.matters.item_deps import add_item_dep
    from src.matters.repository import MatterRepository
    from src.matters.run_plan import record_plan
    from src.matters.run_service import MatterRunService
    from src.matters.run_steps import record_step
    from src.matters.service import Actor
    from src.matters.suggestions import MatterSuggestionService
    from src.proactive.brief import brief_slot_key, build_brief_output
    from src.proactive.runs import finish_run, start_run
    from src.proactive.settings import load_proactive_settings
    from src.sync.async_jobs import AsyncJobRepository

    now_ms = int(now * 1000)
    hour_ms = 3600_000
    clock = [now_ms]
    repository = MatterRepository(db_path)
    runs = MatterRunService(repository, clock_ms=lambda: clock[0])
    suggestions = MatterSuggestionService(repository, clock_ms=lambda: clock[0])
    counter = [0]

    def write(method, *args, **kwargs):
        counter[0] += 1
        return method(*args, idempotency_key=f"seed-task-{counter[0]}", source="desktop_ui", **kwargs)

    def suggest(title: str, mail_id: int | None, matter: str | None = None, **kwargs) -> int:
        counter[0] += 1
        values = {
            "kind": "task", "found_by": "triage", "source_kind": "email" if mail_id else "calendar",
            "dedupe_key": f"seed-suggestion-{counter[0]}", "title": title, "matter_public_id": matter,
            "source_resource": intake_resource("email", str(mail_id)) if mail_id else None, **kwargs,
        }
        return int(suggestions.create_or_merge_suggestion(**values)["suggestion"]["id"])

    def auto_add(title: str, mail_id: int, matter: str | None = None, **kwargs) -> tuple[str, int]:
        started = suggestions.auto_start_suggestion(suggest(title, mail_id, matter, **kwargs), owner="me")
        return str(started["matter"]["public_id"]), int(started["item"]["id"])

    def add(matter: str, title: str, **extra) -> int:
        version = int(runs.get_matter(matter)["matter"]["version"])
        data = {"kind": "action", "title": title, **extra}
        return int(write(runs.create_item, matter, data, expected_version=version)["item"]["id"])

    def start(matter: str, item_id: int, **kwargs) -> tuple[int, int]:
        """交给助手并开工，返回派发和任务号。"""
        dispatch_id = int(write(runs.dispatch_item, matter, item_id, **kwargs)["dispatch"]["id"])
        jobs = AsyncJobRepository(db_path)
        job = jobs.claim_next(types=frozenset({"matter_item_run"}))
        runs.mark_dispatch_started(dispatch_id, async_job_id=job.job_id)
        return dispatch_id, int(job.job_id)

    def report(matter: str, item_id: int, payload: dict, **kwargs) -> None:
        dispatch_id, job_id = start(matter, item_id, **kwargs)
        runs.report_item_dispatch(matter, dispatch_id, payload)
        AsyncJobRepository(db_path).mark_terminal(job_id, status="succeeded", result={"outcome": "completed"})

    created = write(runs.create_matter, {"title": "Spring newsletter", "status": "active", "priority": "p1"})
    pid = str(created["matter"]["public_id"])

    # 两天前交付、之后没有动静：助手会问要不要收尾。
    clock[0] = now_ms - 50 * hour_ms
    with runs._transaction() as conn:
        inbox = str(ensure_inbox(runs, conn, source="desktop_ui")["public_id"])
    close_item = add(inbox, "Collect the photo credits", owner_kind="agent")
    report(inbox, close_item, {"summary": "Photo credits are listed in the shared sheet."}, profile="autonomous")

    clock[0] = now_ms - 3 * hour_ms
    add(pid, "Approve the cover image", due_at=now_ms - 24 * hour_ms, description="Pick one of the three covers.",
        checklist=[{"id": "k1", "text": "Compare the three covers", "done": True}, {"id": "k2", "text": "Tell the designer", "done": False}])
    def expect() -> dict:
        return {"expected_version": int(runs.get_matter(pid)["matter"]["version"])}

    reviewer = write(runs.create_stakeholder, pid, {"display_name": "Emma Novak", "email": "emma.novak@example.com", "role": "Legal"}, **expect())
    clock[0] = now_ms - 74 * hour_ms
    add(pid, "等法务确认措辞", status="waiting", waiting_on_stakeholder_id=int(reviewer["stakeholder"]["id"]))
    clock[0] = now_ms - 3 * hour_ms
    # 来源邮件也在事项的资料里，详情里才点得开。
    write(runs.add_resource, pid, {"source_resource": {"provider": "mailagent", "kind": "email", "internal_id": 1006, "link_scope": "thread"}}, **expect())
    auto_add("Answer Grace about the print run", 1006, pid, why="Grace 在等一个数字", next_step="先看上次的印量")

    review = add(pid, "Tidy the contributor list", owner_kind="agent")
    report(pid, review, {
        "summary": "Merged two duplicates and moved the list into alphabetical order.",
        "changes": [
            {"id": "c1", "kind": "action", "target": {"entity": "item", "id": review}, "after": "done"},
        ],
    }, profile="propose_only")
    answer = add(pid, "Choose the send time", owner_kind="agent")
    report(pid, answer, {"needs_input": {"question": "Which send time should I use?", "options": ["Tuesday morning", "Thursday afternoon"]}})
    failed = add(pid, "Export the subscriber list", owner_kind="agent")
    dispatch_id, job_id = start(pid, failed)
    runs.fail_dispatch(dispatch_id, code="E_RUN_FAILED", message="sample failure")
    AsyncJobRepository(db_path).mark_terminal(job_id, status="failed", last_error="sample failure")

    reply = auto_add("Reply to Hiro about the rate limit", 1007, closes_on_reply=True, why="对方在等确认", next_step="确认范围后回复")[1]
    report(inbox, reply, {
        "summary": "Checked the earlier thread and drafted a reply.",
        "reply_draft": {"body": "Hi Hiro,\n\nThe current limit stays until Thursday. I will confirm the new one then.\n\nBest,"},
    }, profile="autonomous")

    replied = auto_add("Confirm the panel slot with Iris", 1011, closes_on_reply=True)[1]
    runs.update_item(
        inbox, replied, {"status": "done", "completed_at": clock[0]}, idempotency_key=f"item_replied:{replied}",
        source="assistant_auto", actor=Actor(kind="system"), reason="replied_email",
        expected_version=int(runs.get_matter(inbox)["matter"]["version"]),
    )
    delivered = add(inbox, "Rename the archive folder", owner_kind="agent")
    report(inbox, delivered, {
        "summary": "Renamed the folder and updated the two links.",
        "changes": [{"id": "c1", "kind": "action", "target": {"entity": "item", "id": delivered}, "after": "done"}],
    }, profile="autonomous")
    add(inbox, "Book the meeting room", due_at=now_ms + 6 * hour_ms)
    add(inbox, "Return the badge", status="done", completed_at=clock[0])

    clock[0] = now_ms - 4 * 60_000
    running = add(pid, "Draft the opening paragraph", owner_kind="agent", description="Two short sentences, no jargon.")
    dispatch_id, job_id = start(pid, running)
    record_plan(runs, pid, dispatch_id, {
        "job_id": job_id, "goal": "Write the opening paragraph",
        "steps": [
            {"key": "read", "title": "Read last year's issue", "status": "done", "note": "Kept the same tone"},
            {"key": "write", "title": "Write two versions", "status": "in_progress"},
            {"key": "check", "title": "Check the length", "status": "pending"},
        ],
    })
    step = {"job_id": job_id, "call_id": "s1", "tool_name": "email_search", "plan_step_key": "write"}
    record_step(runs, pid, dispatch_id, {**step, "phase": "start"})
    record_step(runs, pid, dispatch_id, {**step, "phase": "end", "ok": True, "duration_ms": 800})
    blocked = add(pid, "Send the preview to the team")
    write(add_item_dep, runs, pid, blocked, running, expected_version=None)

    clock[0] = now_ms - 2 * hour_ms
    first = suggest("Send Leo the venue shortlist", 1012, pid, urgency="now", why="Leo 今天要定场地", next_step="从上周的清单里挑三个", proposed_owner="agent")
    later = suggest("Plan the reader survey", 1013, why="可以等这一期发出之后", next_step="列五个问题")
    suggestions.later_suggestion(later, later_until_ms=now_ms + 26 * hour_ms, actor=Actor(kind="user"))
    attention = AttentionService(repository, clock_ms=lambda: clock[0])
    with runs._transaction() as conn:
        matter_id = int(runs.repository.get_matter(conn, pid)["id"])
        fact = AttentionFact(
            matter_id, "deadline_near", "due:2026-03-20", "warn", "事项将在 2 天后到期",
            reason_code="deadline_near", reason_params={"days": 2},
        )
        attention._open_episode_in_conn(conn, fact, clock[0])

    # 「看了什么」：昨天下班后判过的来信、消息和会议，加一份今天的简报。
    conn = sqlite3.connect(db_path)
    for k, (kind, verdict) in enumerate([
        *[("email", "ignore")] * 6, ("email", "suggest_task"), ("email", "suggest_task"), ("email", "attach"),
        *[("teams", "ignore")] * 3, ("teams", "suggest_task"), ("calendar", "ignore"),
    ]):
        at = now_ms - (k + 1) * 30 * 60_000
        ref = f"seed|19:launch@thread.v2|{k}" if kind == "teams" else str(1000 + k)
        _insert(
            conn, "matter_intake", source_kind=kind, source_ref=ref, dedupe_key=f"seed-intake-{k}", occurred_at=at,
            state="done", verdict=verdict, verdict_by="model",
            suggestion_id=first if verdict == "suggest_task" else None, created_at=at, updated_at=at, decided_at=at,
        )
    conn.commit()
    conn.close()
    settings = load_proactive_settings(db_path)
    day = datetime.fromtimestamp(now, ZoneInfo(TIMEZONE)).strftime("%Y-%m-%d")
    run_id = start_run(db_path, kind="brief", local_day=day, now_ms=now_ms - 2 * hour_ms, slot_key=brief_slot_key(day))
    output = build_brief_output(db_path, settings, now_ms=now_ms, day=day, deferred=2)
    finish_run(db_path, run_id, status="ok", now_ms=now_ms - 2 * hour_ms, output=output)


def seed_agents_and_reports(db_path: str, now: float) -> None:
    from src.reports import models as M
    from src.reports.store import ReportStore

    store = ReportStore(db_path)
    for agent_id, title, description in [
        ("release_helper", "Release helper", "Collects open release items every morning."),
        ("invoice_sorter", "Invoice sorter", "Files invoices into the library."),
    ]:
        store.create_agent(agent_id, type="custom", title=title, description=description, enabled=agent_id == "release_helper", tools_json=json.dumps(["email_search"]))
    with sqlite3.connect(db_path) as db:
        for k, status in enumerate(["completed", "failed", "completed"]):
            _insert(db, "agent_run_log", agent_id="release_helper", started_at=int((now - (k + 1) * DAY) * 1000), completed_at=int((now - (k + 1) * DAY + 40) * 1000), status=status, trigger_kind="cron", summary="Checked 12 items.", model="sample-model", input_tokens=900, output_tokens=120, error="Sample failure" if status == "failed" else None)
    report_agents = [a for a in store.list_agents() if a["type"] == "report"]
    agent_id = report_agents[0]["id"] if report_agents else "daily_email_digest"
    blocks = [
        M.header("Daily digest", "Sample report", "2026-03-18"),
        M.overview("Three messages need a reply today."),
        M.stat_row([M.stat("total", "Total", 24), M.stat("urgent", "Urgent", 3, M.TONE_WARN)]),
        M.section("s1", "Needs reply", summary="Start with the launch thread."),
        M.email_item(internal_id=1000, subject="Q2 launch checklist", sender_name="Ada Lin", time="09:12", priority="🔴 紧急", ai_summary="Reply by Thursday.", ai_action="需要回复"),
        {"type": "callout", "tone": "warn", "title": "Heads up", "text": "Legal review is still open."},
        {"type": "divider"},
        {"type": "markdown", "text": "- Item one\n- Item two"},
    ]
    doc = json.dumps({"version": M.REPORT_DOC_VERSION, "blocks": blocks}, ensure_ascii=False)
    for days, cadence in [(0, "daily"), (1, "daily"), (2, "daily"), (7, "weekly")]:
        date = _iso(now - days * DAY)[:10]
        report_id = f"{agent_id}:{cadence}:{date}"
        store.create_report(report_id=report_id, agent_id=agent_id, cadence=cadence, report_date=date, window_start=_iso(now - (days + 1) * DAY), window_end=_iso(now - days * DAY))
        store.finish_report(report_id, status="ready", blocks_json=doc, counts_json=json.dumps({"total": 24, "urgent": 3}), headline="Three messages need a reply", model="sample-model", input_tokens=4000, output_tokens=600, cost_usd=0.02)


def seed_library(db_path: str, now: float) -> None:
    import src.api.app  # noqa: F401  先整体导入应用，避开路由模块的循环导入
    from src.api.routers.library import _build_service
    from src.library.db import library_db_for

    service = _build_service()
    for path, data in [
        ("my-docs/onboarding-plan.md", b"# Onboarding plan\n\n- Week one\n- Week two\n"),
        ("my-docs/meeting-notes.md", b"# Notes\n\nSample notes.\n"),
        ("my-docs/budget.csv", b"item,cost\nlab,1200\n"),
        ("my-docs/specs/api-limits.txt", b"Sample limits.\n"),
        ("agent-docs/mockup.png", _png(320, 200, (96, 132, 188))),
    ]:
        service.create_file(path, data)
    # 修改时间取自文件系统，不受进程时钟影响。
    for entry in [Path(service.root_path), *Path(service.root_path).rglob("*")]:
        os.utime(entry, (now, now))
    with sqlite3.connect(library_db_for(db_path)) as db:
        updated = db.execute("UPDATE library_file SET mtime = ? WHERE mtime IS NOT NULL", (now,)).rowcount
    assert updated, "资料库表不在这个库里"


def seed_notifications(db_path: str) -> None:
    from src.notify.center import NotifyCenter

    center = NotifyCenter(db_path)
    for k, (category, severity, title) in enumerate([
        ("action_required", "critical", "Mail sign-in needs attention"),
        ("reviews", "info", "A matter proposal is waiting for review"),
        ("results", "info", "Release helper finished"),
        ("system", "warn", "Sync was slow this morning"),
    ]):
        center.publish(category=category, source="sample", severity=severity, title=title, body="Sample notification body.", dedupe_key=f"seed-{k}", emit_event=False)


def seed_chats(root: Path, now: float) -> None:
    path = root / "frontend" / "ai_chat.db"
    subprocess.run(
        ["node", str(Path(__file__).with_name("chat-schema.mjs"))],
        check=True, env={"PATH": os.environ["PATH"], "HOME": str(root / "home"), "AI_CHAT_DB_PATH": str(path)},
        cwd=Path(__file__).parent,
    )
    db = sqlite3.connect(path)
    now_ms = int(now * 1000)

    def session(title: str, age_hours: int, **extra: object) -> int:
        at = now_ms - age_hours * 3600_000
        values = {"anchor_type": "general", "backend_kind": "ai-sdk", "created_at": at, "updated_at": at, "title": title, "last_read_at": now_ms, **extra}
        return _insert(db, "ai_chat_sessions", **values)

    def message(sid: int, role: str, content: str, age_min: int, **extra: object) -> None:
        at = now_ms - age_min * 60_000
        _insert(db, "ai_chat_messages", session_id=sid, role=role, content=content, status="complete", created_at=at, updated_at=at, **extra)

    main = session("Plan the launch week", 1)
    message(main, "user", "What is still open for the launch?", 70)
    ui = {
        "id": "a1", "role": "assistant",
        "parts": [
            {"type": "tool-email_search", "toolCallId": "call-1", "state": "output-available", "input": {"query": "launch"}, "output": {"items": [], "total": 0}},
            {"type": "text", "text": "Two things are open:\n\n1. Legal review\n2. The final checklist\n\n```\nstatus: waiting\n```"},
        ],
    }
    message(main, "assistant", "Two things are open.", 69, model="sample-model", ui_message_json=json.dumps(ui), tokens_input=1500, tokens_output=200)
    pinned = session("Weekly summary draft", 26, pinned_at=now_ms, starred=1)
    message(pinned, "user", "Summarize this week.", 26 * 60)
    message(pinned, "assistant", "Here is a short summary.", 26 * 60 - 1, model="sample-model")
    old = session("Vendor contract questions", 24 * 9)
    message(old, "user", "What changed in the contract?", 24 * 9 * 60)
    mail = session("About the launch checklist", 3, anchor_type="email", email_id=1000, anchor_id=1000)
    message(mail, "user", "Draft a short reply.", 180)
    group = session("Launch group", 5, origin="group", members_json=json.dumps(["release_helper", "invoice_sorter"]))
    message(group, "user", "Status check, everyone.", 300)
    message(group, "assistant", "Release items: two open.", 299, speaker_agent_id="release_helper")
    session("Release helper run", 24, origin="agent", agent_id="release_helper")
    db.commit()
    db.close()


def seed(root: Path) -> None:
    from src.config import config
    from src.mail.sync_store import SyncStore
    from src.teams.db import teams_db_for

    now = time.time()
    db_path = config.sync_store_db_path
    SyncStore(db_path)
    db = sqlite3.connect(db_path)
    db.execute("PRAGMA foreign_keys=ON")
    by_sender = seed_mail(root, db, now)
    seed_contacts(db, by_sender, now)
    seed_calendar(db, now)
    db.commit()
    db.close()
    seed_teams(teams_db_for(db_path), now)
    seed_agents_and_reports(db_path, now)
    seed_matters(db_path, now)
    seed_tasks(db_path, now)
    seed_library(db_path, now)
    seed_notifications(db_path)
    seed_chats(root, now)
    print("[seed] done", flush=True)
