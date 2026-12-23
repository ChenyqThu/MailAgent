"""手机和 Mac 的加密直连：配对、认设备、把手机的请求转给本机后端。

每个请求占一条流：4 字节长度 + JSON 头 + 内容，回复的格式相同。
双方的身份就是各自的公钥，由 iroh 在握手时验证。
"""

import asyncio
import hashlib
import hmac
import json
import os
import secrets
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlencode

import aiohttp
import iroh
from yarl import URL

ALPN = b"mailagent/1"
HEAD_LIMIT = 64 * 1024
BODY_LIMIT = 32 * 1024 * 1024
CODE_TRIES = 5
# 手机只能带这几个头，本机后端的登录令牌一类的头不会被转过去
HEADERS = {"accept", "content-type", "idempotency-key"}
UNPAIRED = b"unpaired"


def digits(mac: bytes, phone: bytes, code: str) -> str:
    """两边各自算出的六位数字，一样才说明没有别的设备抢先扫码。"""
    seed = hashlib.sha256(b"mailagent/pair\0" + mac + phone + code.encode()).digest()
    return f"{int.from_bytes(seed[:8], 'big') % 1_000_000:06d}"


@dataclass
class Invite:
    code: str
    ends: float
    tries: int = CODE_TRIES
    phone: str | None = None  # 第一台出示配对码的手机，之后只认它
    name: str = ""
    digits: str = ""
    answer: asyncio.Future | None = None

    @property
    def open(self) -> bool:
        return self.tries > 0 and time.monotonic() < self.ends


class Watcher(iroh.PathChangeCallback):
    """记录走的是直连还是中继。"""

    def __init__(self, say: Callable[[str], None]):
        self.say, self.last = say, None

    async def on_change(self, paths):
        path = next((p for p in paths if p.is_selected), None)
        if path and path.is_relay != self.last:
            self.last = path.is_relay
            self.say(
                f"{'经中继' if path.is_relay else '直连'}，来回 {path.rtt_ms} 毫秒"
            )


class Link:
    def __init__(self, folder: Path, target: str, log: Callable[[str], None]):
        self.folder, self.target, self.log = folder, target, log
        self.devices: dict[str, dict] = {}
        self.invite: Invite | None = None
        self.live: dict[str, set[iroh.Connection]] = {}
        self.tasks: set[asyncio.Task] = set()

    # 启动和保存

    async def start(self):
        self.folder.mkdir(parents=True, exist_ok=True)
        saved = self.folder / "devices.json"
        if saved.exists():
            self.devices = json.loads(saved.read_text())
        key = self.folder / "key"
        if not key.exists():
            self._write(key, iroh.SecretKey.generate().to_bytes())
        iroh.iroh_ffi.uniffi_set_default_event_loop(asyncio.get_running_loop())
        self.http = aiohttp.ClientSession(
            timeout=aiohttp.ClientTimeout(total=None, sock_connect=5),
            auto_decompress=False,
        )
        self.endpoint = await iroh.Endpoint.bind(
            iroh.EndpointOptions(
                preset=iroh.preset_n0(), secret_key=key.read_bytes(), alpns=[ALPN]
            )
        )
        self._go(self._accept())

    async def stop(self):
        await self.endpoint.close()
        await self.http.close()

    @staticmethod
    def _write(path: Path, data: bytes):
        with open(
            os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "wb"
        ) as file:
            file.write(data)

    def _save(self):
        self._write(
            self.folder / "devices.json",
            json.dumps(self.devices, ensure_ascii=False).encode(),
        )

    def _go(self, work):
        task = asyncio.create_task(work)
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)
        return task

    # 配对

    async def new_invite(self, minutes: float) -> str:
        """新的配对链接。旧的立即作废。"""
        # 链接里要有中继地址，没有的话手机得先去查，慢几秒，还可能查不到
        await asyncio.wait_for(self.endpoint.online(), 10)
        self.cancel_invite()
        self.invite = Invite(secrets.token_urlsafe(16), time.monotonic() + minutes * 60)
        relay = self.endpoint.addr().relay_url() or ""
        return "mailagent://pair?" + urlencode(
            {"id": str(self.endpoint.id()), "relay": relay, "code": self.invite.code}
        )

    def cancel_invite(self):
        if self.invite and self.invite.answer and not self.invite.answer.done():
            self.invite.answer.set_result(False)
        self.invite = None

    def decide(self, allow: bool):
        invite = self.invite
        if not invite or not invite.answer or invite.answer.done():
            return
        if allow:
            self.devices[invite.phone] = {"name": invite.name, "added": time.time()}
            self._save()
        self.log(f"{'允许' if allow else '拒绝'}了「{invite.name}」")
        invite.answer.set_result(allow)

    def forget(self, phone: str):
        """断开一台手机，立即生效。"""
        device = self.devices.pop(phone, None)
        if device is None:
            return
        self._save()
        self.log(f"断开了「{device['name']}」")
        for conn in self.live.get(phone, ()):
            conn.close(1, UNPAIRED)

    async def _pair(self, conn, send, body: dict):
        invite, phone = self.invite, str(conn.remote_id())
        if not invite or not invite.open:
            return await self._refuse(send, 410, "E_PAIR_EXPIRED", "二维码已经失效")
        if not hmac.compare_digest(
            str(body.get("code", "")).encode(), invite.code.encode()
        ):
            invite.tries -= 1
            return await self._refuse(send, 403, "E_PAIR_CODE", "配对码不对")
        if invite.phone not in (None, phone):
            return await self._refuse(
                send, 409, "E_PAIR_USED", "这个二维码已经被另一台手机用过"
            )
        if invite.answer is None:
            invite.phone, invite.name = phone, str(body.get("name", ""))[:40] or "手机"
            invite.digits = digits(
                self.endpoint.id().to_bytes(), conn.remote_id().to_bytes(), invite.code
            )
            invite.answer = asyncio.get_running_loop().create_future()
            self.log(f"「{invite.name}」请求配对，数字 {invite.digits}")
        # 手机等待时可能切到别的 App 而断线，回来后用同一个码接着等
        try:
            allowed = await asyncio.wait_for(
                asyncio.shield(invite.answer), max(invite.ends - time.monotonic(), 0)
            )
        except TimeoutError:
            return await self._refuse(send, 410, "E_PAIR_EXPIRED", "二维码已经失效")
        if not allowed:
            return await self._refuse(send, 403, "E_PAIR_DENIED", "Mac 上选了不允许")
        await self._reply(
            send, 200, {"status": "success", "data": {"name": "MailAgent"}}
        )

    # 连接和请求

    async def _accept(self):
        while (incoming := await self.endpoint.accept_next()) is not None:
            self._go(self._serve(incoming))

    async def _serve(self, incoming):
        try:
            conn = await (await incoming.accept()).connect()
        except iroh.IrohError:
            return
        phone = str(conn.remote_id())
        if phone not in self.devices and not (self.invite and self.invite.open):
            conn.close(1, UNPAIRED)
            return
        begin, short = time.monotonic(), phone[:6]
        self.live.setdefault(phone, set()).add(conn)
        self.log(f"{short} 连上了")
        watch = conn.watch_paths(Watcher(lambda text: self.log(f"{short} {text}")))
        try:
            while True:
                self._go(self._answer(conn, await conn.accept_bi()))
        except iroh.IrohError:
            pass
        finally:
            self.live[phone].discard(conn)
            await watch.stop()
            self.log(
                f"{short} 断线，连了 {time.monotonic() - begin:.0f} 秒：{conn.close_reason()}"
            )

    async def _answer(self, conn, stream):
        send, recv = stream.send(), stream.recv()
        try:
            size = int.from_bytes(await recv.read_exact(4), "big")
            if size > HEAD_LIMIT:
                return await send.reset(1)
            head = json.loads(await recv.read_exact(size))
            body = await recv.read_to_end(BODY_LIMIT)
            path = head["path"]
            if path == "/pair":
                return await self._pair(conn, send, json.loads(body))
            phone = str(conn.remote_id())
            if phone not in self.devices:
                return await self._refuse(send, 403, "E_UNPAIRED", "这台手机没有配对")
            if path == "/ping":
                if note := str(head.get("note", ""))[:200]:
                    self.log(f"{phone[:6]} 报告：{note}")
                return await self._reply(send, 200, {"status": "success", "data": {}})
            if path == "/unpair":
                await self._reply(send, 200, {"status": "success", "data": {}})
                return self.forget(phone)
            if not path.startswith("/api/"):
                return await self._refuse(send, 404, "E_NOT_FOUND", "没有这个地址")
            work = self._go(self._forward(send, head, body))
            gone = self._go(send.stopped())
            await asyncio.wait({work, gone}, return_when=asyncio.FIRST_COMPLETED)
            work.cancel()  # 手机不看了就停掉，已经完成的不受影响
            gone.cancel()
        except (iroh.IrohError, ValueError, KeyError, TypeError):
            pass

    async def _forward(self, send, head: dict, body: bytes):
        headers = {
            k: v for k, v in head.get("headers", {}).items() if k.lower() in HEADERS
        }
        url = URL(self.target + head["path"], encoded=True)
        try:
            async with self.http.request(
                head["method"],
                url,
                data=body or None,
                headers=headers,
                allow_redirects=False,
            ) as reply:
                await self._head(
                    send,
                    reply.status,
                    reply.headers.get("Content-Type", "application/octet-stream"),
                )
                async for chunk in reply.content.iter_any():
                    await send.write_all(chunk)
                await send.finish()
        except aiohttp.ClientConnectorError:
            await self._refuse(
                send, 502, "E_BACKEND_DOWN", "Mac 上的 MailAgent 没有运行"
            )
        except aiohttp.ClientError:
            await send.reset(2)

    @staticmethod
    async def _head(send, status: int, kind: str):
        head = json.dumps({"status": status, "type": kind}).encode()
        await send.write_all(len(head).to_bytes(4, "big") + head)

    async def _reply(self, send, status: int, data: dict):
        await self._head(send, status, "application/json")
        await send.write_all(json.dumps(data, ensure_ascii=False).encode())
        await send.finish()

    async def _refuse(self, send, status: int, code: str, message: str):
        await self._reply(
            send,
            status,
            {"status": "error", "error": {"code": code, "message": message}},
        )
