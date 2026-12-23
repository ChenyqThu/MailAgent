"""扫码直连的测试程序：在本机网页上显示二维码和「允许」，连上后手机看到的是虚构数据。

用法见 ios/README.md。只连自己启动的虚构后端，不读也不改正在用的 MailAgent。
"""

import argparse
import asyncio
import signal
import time
from collections import deque
from pathlib import Path

import demo
import segno
from aiohttp import web
from link import Link

HERE = Path(__file__).parent
STATE = HERE.parent / "build/bridge"


async def main(port: int, minutes: float):
    lines = deque(maxlen=200)

    def log(text: str):
        lines.appendleft(time.strftime("%H:%M:%S ") + text)
        print(lines[0], flush=True)

    link = Link(STATE, await demo.start(), log)
    await link.start()
    current = {"url": ""}
    app = web.Application(middlewares=[guard(port)])

    async def page(_):
        return web.FileResponse(HERE / "page.html")

    async def state(_):
        invite = link.invite if link.invite and link.invite.open else None
        waiting = invite and invite.answer and not invite.answer.done()
        return web.json_response({
            "url": current["url"] if invite and not invite.answer else "",
            "qr": segno.make(current["url"], error="m").svg_inline(scale=5, border=2) if invite and not invite.answer else "",
            "left": round(invite.ends - time.monotonic()) if invite else 0,
            "ask": {"name": invite.name, "digits": invite.digits} if waiting else None,
            "devices": [{"id": k, "name": d["name"], "live": bool(link.live.get(k))} for k, d in link.devices.items()],
            "log": list(lines),
        })  # fmt: skip

    async def act(request):
        body = await request.json()
        if body["do"] == "invite":
            current["url"] = await link.new_invite(minutes)
        elif body["do"] == "decide":
            link.decide(bool(body["allow"]))
        elif body["do"] == "forget":
            link.forget(body["id"])
        return web.json_response({})

    app.add_routes(
        [web.get("/", page), web.get("/state", state), web.post("/act", act)]
    )
    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    await web.TCPSite(runner, "127.0.0.1", port).start()
    log(f"已启动，打开 http://127.0.0.1:{port}")
    done = asyncio.Event()
    for name in (signal.SIGINT, signal.SIGTERM):
        asyncio.get_running_loop().add_signal_handler(name, done.set)
    try:
        await done.wait()
    finally:
        await link.stop()


def guard(port: int):
    """只接受本页发来的请求，别的网页不能替用户点「允许」。"""

    @web.middleware
    async def check(request, handler):
        home = {f"127.0.0.1:{port}", f"localhost:{port}"}
        if request.host not in home or (
            request.method == "POST"
            and request.headers.get("Origin", "").removeprefix("http://") not in home
        ):
            raise web.HTTPForbidden
        return await handler(request)

    return check


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--port", type=int, default=8377)
    args.add_argument("--minutes", type=float, default=2, help="二维码的有效时间")
    options = args.parse_args()
    asyncio.run(main(options.port, options.minutes))
