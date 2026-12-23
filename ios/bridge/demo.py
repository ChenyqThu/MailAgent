"""虚构数据的后端，接口和真的一样。内容和 App 里的示例共用 MailAgent/Demo/demo.json。"""

import asyncio
import json
import re
import time
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

from aiohttp import web

SOURCE = Path(__file__).parent.parent / "MailAgent/Demo/demo.json"


def load() -> dict:
    """数据里的时间写成「@D-1T18:40」（相对今天的天数），毫秒数写成「@M…」。"""
    today = (
        datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0)
    )

    def date(m):
        at = today + timedelta(days=int(m[2]), hours=int(m[3]), minutes=int(m[4]))
        return (
            str(int(at.timestamp() * 1000))
            if m[1]
            else json.dumps(at.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"))
        )

    return json.loads(
        re.sub(r'"@(M?)D(-?\d+)T(\d\d):(\d\d)"', date, SOURCE.read_text())
    )


data = load()
routes = web.RouteTableDef()


def ok(value) -> web.Response:
    return web.json_response({"status": "success", "data": value})


def mail(request) -> dict:
    found = next(
        (m for m in data["mails"] if str(m["internal_id"]) == request.match_info["id"]),
        None,
    )
    if not found:
        raise web.HTTPNotFound(
            text='{"status":"error","error":{"code":"E_NOT_FOUND","message":"没有这封邮件"}}',
            content_type="application/json",
        )
    return found


def conv(request) -> dict:
    return next(
        c for c in data["convs"] if c["conversationId"] == request.match_info["id"]
    )


@routes.get("/api/today")
async def today(_):
    return ok(
        {
            "reply": data["reply"],
            "teamsAttention": data["attention"],
            "nextHardPoint": None,
        }
    )


@routes.get("/api/decisions")
async def decisions(_):
    return ok({"items": data["decisions"]})


@routes.get("/api/calendar/{rest:.*}")
async def calendar(request):
    begin, end = request.query.get("fromIso", ""), request.query.get("toIso", "~")
    return ok([e for e in data["events"] if begin <= e["startIso"] < end])


@routes.get("/api/email/list-enriched")
async def mails(request):
    q = request.query
    rows = [
        m for m in data["mails"] if not m.get("hidden") and m["mailbox"] == "收件箱"
    ]
    for key, field in (("isRead", "is_read"), ("isFlagged", "is_flagged")):
        if key in q:
            rows = [m for m in rows if m[field] == (q[key] == "true")]
    start = int(q.get("offset", 0))
    return ok(rows[start : start + int(q.get("limit", 100))])


@routes.get("/api/email/thread/{id}")
async def thread(request):
    return ok(
        sorted(
            (m for m in data["mails"] if m["thread_id"] == request.match_info["id"]),
            key=lambda m: m["date_received"],
        )
    )


@routes.post("/api/email/ai-fields")
async def ai_fields(request):
    ids = (await request.json()).get("internalIds", [])
    return ok(
        {str(i): {"labels_raw": {"ai_summary": data["ai"].get(str(i))}} for i in ids}
    )


@routes.get("/api/email/{id}")
async def mail_detail(request):
    return ok({"attachments": data["atts"].get(str(mail(request)["internal_id"]), [])})


@routes.get("/api/email/{id}/body")
async def mail_body(request):
    return ok(
        {
            "content": data["bodies"].get(str(mail(request)["internal_id"]), ""),
            "truncated": False,
        }
    )


@routes.post("/api/email/{id}/flag")
async def flag(request):
    row, body = mail(request), await request.json()
    row.update(
        {
            field: body[key]
            for key, field in (("isRead", "is_read"), ("isFlagged", "is_flagged"))
            if key in body
        }
    )
    return ok({"ok": True})


@routes.post("/api/email/{id}/archive")
async def archive(request):
    mail(request)["mailbox"] = "存档"
    return ok({"ok": True})


@routes.get("/api/teams/conversations")
async def convs(request):
    rows = [
        c
        for c in data["convs"]
        if request.query.get("filter") != "unread" or c["isUnread"]
    ]
    return ok({"items": sorted(rows, key=lambda c: -c["lastMessageAtMs"])})


@routes.get("/api/teams/attention")
async def attention(_):
    return ok({"items": data["attention"]})


@routes.post("/api/teams/attention/{id}/{action}")
async def settle(request):
    data["attention"] = [
        a for a in data["attention"] if str(a["id"]) != request.match_info["id"]
    ]
    return ok({"ok": True})


@routes.post("/api/teams/outbound/{id}/cancel")
async def cancel(request):
    key = request.match_info["id"]
    data["msgs"] = {
        c: [m for m in rows if m.get("outbound") != key]
        for c, rows in data["msgs"].items()
    }
    return ok({"outboundId": key, "status": "cancelled"})


@routes.get("/api/teams/conversations/{id}/{part}")
async def conv_part(request):
    row, part = conv(request), request.match_info["part"]
    if part == "messages":
        # 和真的一样，发出的消息过了撤销时间才出现在会话里
        now = time.time() * 1000
        rows = data["msgs"].get(row["conversationId"], [])
        return ok(
            {
                "items": [
                    m
                    for m in rows
                    if "outbound" not in m or m["sentAtMs"] + 10_000 < now
                ],
                "hasOlder": False,
            }
        )
    return ok(
        {"items": [{"aiSummary": row.get("digest")}] if part == "digests" else []}
    )


@routes.post("/api/teams/conversations/{id}/seen")
async def seen(request):
    conv(request).update(
        isUnread=False, localSeenThroughId=(await request.json()).get("messageId")
    )
    return ok({"ok": True})


@routes.post("/api/teams/conversations/{id}/send")
async def send(request):
    row, text, now, key = (
        conv(request),
        (await request.json()).get("bodyMarkdown", ""),
        int(time.time() * 1000),
        str(uuid.uuid4()),
    )
    message = {
        "messageId": now,
        "isFromMe": True,
        "senderName": "我",
        "sentAtMs": now,
        "contentText": text,
        "kind": "text",
        "outbound": key,
    }
    data["msgs"].setdefault(row["conversationId"], []).append(message)
    row.update(lastMessagePreview=text, lastMessageAtMs=now, openAttentionCount=0)
    return ok({"outboundId": key, "status": "queued", "serverMessageId": now})


@routes.get("/api/search{rest:.*}")
async def search(request):
    q = request.query.get("q", "").lower()
    items = [
        {"id": f"mail:{m['internal_id']}", "kind": "mail", "who": m["sender_name"], "title": [{"t": m["subject"]}], "snippet": [{"t": m["snippet"]}],
         "date": m["date_received"], "ref": {"internal_id": m["internal_id"]}}
        for m in data["mails"] if not m.get("hidden") and q in (m["subject"] + m["sender_name"] + m["snippet"]).lower()
    ]  # fmt: skip
    return ok({"items": items, "total": len(items)})


@routes.post("/api/ai/chat")
async def chat(request):
    parts = ((await request.json()).get("messages") or [{}])[-1].get("parts") or [{}]
    answer = data["answers"].get(
        parts[0].get("text", ""),
        {
            "step": ["正在看相关的邮件和日程"],
            "out": [
                "这段回答来自 Mac 上的测试程序，走的是手机和 Mac 的直连。连上真正的 MailAgent 之后，可以问任何事。"
            ],
        },
    )
    reply = web.StreamResponse(headers={"Content-Type": "text/event-stream"})
    await reply.prepare(request)

    async def say(wait: float, **event):
        await asyncio.sleep(wait)
        await reply.write(f"data: {json.dumps(event, ensure_ascii=False)}\n\n".encode())

    for step in answer["step"]:
        await say(0.9, type="demo-step", text=step)
    await say(0.9, type="text-start", id="1")
    text = "\n\n".join(answer["out"])
    for i in range(0, len(text), 3):
        await say(0.03, type="text-delta", id="1", delta=text[i : i + 3])
    await say(0.05, type="finish")
    return reply


@routes.route("*", "/api/{rest:(chat|assistant|matters).*}")
async def accept(_):
    return ok({"id": 1, "ok": True})


async def start() -> str:
    app = web.Application()
    app.add_routes(routes)
    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    return f"http://127.0.0.1:{runner.addresses[0][1]}"
