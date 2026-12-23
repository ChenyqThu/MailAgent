"""用一台假手机走一遍直连：配对、冒用、读数据、流式回答、断开。约 20 秒。"""

import asyncio
import json
import tempfile
import time
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import demo
import iroh
from link import ALPN, Link, digits


async def phone(key=None):
    key = key or iroh.SecretKey.generate().to_bytes()
    return await iroh.Endpoint.bind(
        iroh.EndpointOptions(preset=iroh.preset_n0(), secret_key=key)
    ), key


async def dial(endpoint, url):
    q = {k: v[0] for k, v in parse_qs(urlsplit(url).query).items()}
    conn = await endpoint.connect(
        iroh.EndpointAddr(iroh.EndpointId.from_string(q["id"]), q.get("relay"), []),
        ALPN,
    )
    return conn, q


async def ask(conn, method, path, body=None, each=None, headers=None):
    stream = await conn.open_bi()
    head = json.dumps(
        {
            "method": method,
            "path": path,
            "headers": {"Content-Type": "application/json", **(headers or {})},
        }
    ).encode()
    await stream.send().write_all(
        len(head).to_bytes(4, "big")
        + head
        + (json.dumps(body).encode() if body is not None else b"")
    )
    await stream.send().finish()
    recv = stream.recv()
    head = json.loads(
        await recv.read_exact(int.from_bytes(await recv.read_exact(4), "big"))
    )
    out = b""
    while chunk := await recv.read(65536):
        out += chunk
        if each:
            each(chunk)
    return head["status"], out


async def main():
    lines = []
    link = Link(
        Path(tempfile.mkdtemp()), await demo.start(), lambda text: lines.append(text)
    )
    await link.start()
    url = await link.new_invite(1)
    ep, _ = await phone()

    stranger, _ = await phone()
    conn, q = await dial(stranger, url)
    status, _ = await ask(conn, "GET", "/api/today")
    assert status == 403, "没配对就读到了数据"
    status, _ = await ask(conn, "POST", "/pair", {"code": "wrong", "name": "x"})
    assert status == 403, "错的配对码通过了"

    conn, q = await dial(ep, url)
    wait = asyncio.create_task(
        ask(conn, "POST", "/pair", {"code": q["code"], "name": "测试手机"})
    )
    while not (link.invite.answer):
        await asyncio.sleep(0.05)
    assert link.invite.digits == digits(
        link.endpoint.id().to_bytes(), ep.id().to_bytes(), q["code"]
    )
    other, _ = await dial(stranger, url)
    status, _ = await ask(other, "POST", "/pair", {"code": q["code"], "name": "抢先的"})
    assert status == 409, "第二台手机用了同一个码"

    # 等待时断线，再连上接着等
    conn.close(0, b"")
    await asyncio.gather(wait, return_exceptions=True)
    conn, _ = await dial(ep, url)
    wait = asyncio.create_task(
        ask(conn, "POST", "/pair", {"code": q["code"], "name": "测试手机"})
    )
    await asyncio.sleep(0.3)
    link.decide(True)
    status, _ = await wait
    assert status == 200, "允许之后没有配对成功"

    begin = time.monotonic()
    status, out = await ask(conn, "GET", "/api/email/list-enriched?limit=5")
    assert status == 200 and json.loads(out)["data"], "读不到邮件列表"
    print(f"读列表 {1000 * (time.monotonic() - begin):.0f} 毫秒，{len(out)} 字节")
    status, _ = await ask(conn, "GET", "/openapi.json")
    assert status == 404, "能访问 /api 以外的地址"

    marks = []
    status, out = await ask(
        conn,
        "POST",
        "/api/ai/chat",
        {"messages": [{"parts": [{"text": "你好"}]}]},
        lambda _: marks.append(time.monotonic()),
    )
    assert status == 200 and len(marks) > 10 and marks[-1] - marks[0] > 1, (
        "回答不是一段一段到的"
    )
    print(f"流式回答分 {len(marks)} 段到达")

    many = await asyncio.gather(*(ask(conn, "GET", "/api/today") for _ in range(80)))
    assert all(s == 200 for s, _ in many), "同时 80 个请求有失败"

    link.forget(str(ep.id()))
    reason = await asyncio.wait_for(conn.closed(), 5)
    assert "unpaired" in reason, f"断开的原因不对：{reason}"
    link.cancel_invite()
    again, _ = await dial(ep, url)
    assert "unpaired" in await asyncio.wait_for(again.closed(), 5), "断开后还能连上"
    print("\n".join(lines))
    print("全部通过")
    await asyncio.gather(ep.close(), stranger.close(), link.stop())


asyncio.run(main())
