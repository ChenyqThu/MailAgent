"""手机和这台电脑的加密直连：配对、认设备、收发请求。

每个请求占一条流：4 字节长度 + JSON 头 + 内容，回复的格式相同。双方的身份就是各自的公钥，
由 iroh 在握手时验证。App 那一端是 ``ios/MailAgent/Core/Link.swift``，格式和核对数字的算法
要两边一起改。

全部在 serve-api 的事件循环里跑。没有配对过的手机时不开端口，也不连中继。
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import math
import os
import secrets
import socket
import subprocess
import sys
import time
from dataclasses import asdict, dataclass, field
from typing import Any, Literal, Optional
from urllib.parse import urlencode, urlsplit

from loguru import logger

from src.agent_config import credentials
from src.phone.dispatch import allowed, dispatch
from src.phone.store import Phone, PhoneStore

try:
    import iroh
except (ImportError, OSError):  # Intel Mac 没有这个库
    iroh = None  # type: ignore[assignment]

ALPN = b"mailagent/1"
DEFAULT_RELAY = "https://relay.chenge.ink"  # 配置在 ios/relay/
BACKUP_RELAY = "https://usw1-1.relay.n0.iroh.link"  # iroh 官方的公共中继，默认的那台不通时才连
UNPAIRED = b"unpaired"  # App 看到这个断开原因就删掉本机缓存
HEAD_LIMIT = 64 * 1024
BODY_LIMIT = 32 * 1024 * 1024
NAME_LIMIT = 40
INVITE_SECONDS = 120
CODE_TRIES = 5
RELAY_WAIT_SECONDS = 10
BACKUP_AFTER_SECONDS = 5
BACKUP_CHECK_SECONDS = 60
TIDY_SECONDS = 5  # 留给「不允许」这类最后一条回复送到手机的时间
HEARD_SECONDS = 10  # App 开着时每 5 秒问一声，超过这么久没动静就当作不在线

UNSUPPORTED = "direct connection needs a Mac with Apple silicon"

_IDENTITY = ("phone:link", "identity")


class PhoneError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass
class Invite:
    """一次添加手机。二维码只能用一次，第一台出示配对码的手机占住它。"""

    code: str = field(default_factory=lambda: secrets.token_urlsafe(16))
    url: str = ""
    ends: float = math.inf
    tries: int = CODE_TRIES
    state: Literal["waiting", "asking", "allowed", "denied", "expired", "cancelled"] = "waiting"
    phone: Optional[str] = None
    name: str = ""
    model: str = ""
    digits: str = ""
    answered: asyncio.Event = field(default_factory=asyncio.Event)

    @property
    def open(self) -> bool:
        return self.state in ("waiting", "asking")


def digits(mac: bytes, phone: bytes, code: str) -> str:
    """两边各自算出的六位数字，一样才说明没有别的设备抢先扫码。"""
    seed = hashlib.sha256(b"mailagent/pair\0" + mac + phone + code.encode()).digest()
    return f"{int.from_bytes(seed[:8], 'big') % 1_000_000:06d}"


def clean_name(text: Any) -> str:
    return "".join(c for c in str(text or "") if c.isprintable()).strip()[:NAME_LIMIT]


def computer_name() -> str:
    """显示在手机设置里的这台电脑的名字。"""
    if sys.platform == "darwin":
        found = subprocess.run(["/usr/sbin/scutil", "--get", "ComputerName"], capture_output=True, text=True)
        if found.stdout.strip():
            return found.stdout.strip()
    return socket.gethostname().removesuffix(".local")


def load_identity(may_create: bool) -> bytes:
    """这台电脑的密钥，手机靠它认出这台电脑。

    读不出来时不能随手换一把：换了以后，所有配对过的手机都会连不上。
    """
    saved = credentials.get_credential(*_IDENTITY)
    if saved:
        return bytes.fromhex(saved["key"])
    if not may_create:
        raise PhoneError("E_PHONE_IDENTITY", "the key paired phones know this computer by cannot be read")
    key = iroh.SecretKey.generate().to_bytes()
    credentials.set_credential(*_IDENTITY, {"key": key.hex()})
    return key


def endpoint_options(key: bytes, relay: str) -> "iroh.EndpointOptions":
    """只用一台中继，``relay`` 为空时用默认的。"""
    return iroh.EndpointOptions(
        preset=iroh.preset_minimal(),
        relay_mode=iroh.RelayMode.custom_from_urls([relay or DEFAULT_RELAY]),
        secret_key=key,
        alpns=[ALPN],
    )


async def wait_online(endpoint: "iroh.Endpoint", seconds: float = RELAY_WAIT_SECONDS) -> bool:
    try:
        await asyncio.wait_for(endpoint.online(), seconds)
        return True
    except TimeoutError:
        return False


def relay_error(endpoint: "iroh.Endpoint") -> str:
    return next((s.last_error for s in endpoint.home_relay_status() if s.last_error), "没有回应")


async def try_relay(relay: str) -> bool:
    """用临时密钥连一次，看这个中继能不能用。"""
    relay = check_relay(relay)
    if iroh is None:
        raise PhoneError("E_PHONE_UNSUPPORTED", UNSUPPORTED)
    endpoint = await iroh.Endpoint.bind(endpoint_options(iroh.SecretKey.generate().to_bytes(), relay))
    try:
        return await wait_online(endpoint)
    finally:
        await endpoint.close()


def check_relay(relay: str) -> str:
    relay = relay.strip()
    if relay and (urlsplit(relay).scheme != "https" or not urlsplit(relay).hostname):
        raise PhoneError("E_INVALID_ARG", "relay must be an https:// address")
    return relay


class PhoneLink:
    def __init__(self, app: Any, store: PhoneStore) -> None:
        self.app, self.store = app, store
        self.phones: dict[str, Phone] = {p.id: p for p in store.phones()}
        self.relay = store.setting("relay", "")
        self.keep_awake = store.setting("keep_awake", "1") == "1"
        self.invite: Optional[Invite] = None
        self.endpoint: Optional["iroh.Endpoint"] = None
        self.error: Optional[str] = None
        self._relay_guard: Optional[asyncio.Task] = None
        self._live: dict[str, set["iroh.Connection"]] = {}
        self._heard: dict[str, float] = {}
        self._tasks: set[asyncio.Task] = set()
        self._lock = asyncio.Lock()
        self._awake: Optional[subprocess.Popen] = None

    # -- 启动和停止 ---------------------------------------------------------

    async def start(self) -> None:
        """后端启动时调用，有配对过的手机，或者有手机还不知道自己被断开时才开。"""
        if iroh is None or not (self.phones or self.store.untold()):
            return
        self._hold_awake()
        try:
            await self._open()
        except Exception as exc:  # noqa: BLE001 — 直连起不来不能影响接口服务
            logger.error(f"[phone] 直连没有启动: {exc}")

    async def stop(self) -> None:
        self._end_invite("expired")
        for task in self._tasks:
            task.cancel()
        async with self._lock:
            await self._close()
        self._hold_awake(False)

    async def _open(self) -> None:
        async with self._lock:
            if self.endpoint:
                return
            try:
                key = await asyncio.to_thread(load_identity, not self.phones)
                self.endpoint = await iroh.Endpoint.bind(endpoint_options(key, self.relay))
            except Exception as exc:
                self.error = getattr(exc, "code", "E_INTERNAL")
                raise
            self.error = None
            self._go(self._accept(self.endpoint))
            if not self.relay:
                self._relay_guard = self._go(self._guard_relay(self.endpoint))

    async def _close(self) -> None:
        endpoint, self.endpoint = self.endpoint, None
        if self._relay_guard:
            self._relay_guard.cancel()
            self._relay_guard = None
        if endpoint:
            await endpoint.close()

    async def _guard_relay(self, endpoint) -> None:
        """默认中继不通时临时接上备用的，恢复后再断开。"""
        while True:
            while await wait_online(endpoint, BACKUP_AFTER_SECONDS):
                await asyncio.sleep(BACKUP_AFTER_SECONDS)
            logger.warning(f"[phone] 连不上中继，临时改用备用的: {relay_error(endpoint)}")
            await endpoint.insert_relay(iroh.RelayConfig(url=BACKUP_RELAY))
            while True:
                await asyncio.sleep(BACKUP_CHECK_SECONDS)
                # 有手机正经中继连着时不断开，免得打断助手的回答
                relayed = any(self._route(phone)["connection"] == "relay" for phone in self._live)
                if not relayed and await try_relay(DEFAULT_RELAY):
                    break
            await endpoint.remove_relay(BACKUP_RELAY)
            logger.info("[phone] 中继恢复了，不再用备用的")

    def _go(self, work) -> asyncio.Task:
        task = asyncio.create_task(work)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return task

    async def _tidy(self) -> None:
        """挂断没有配对的设备；没有手机要等时关掉端口。"""
        await asyncio.sleep(TIDY_SECONDS)
        async with self._lock:
            if self.invite and self.invite.open:
                return
            for phone in [p for p in self._live if p not in self.phones]:
                self._hang_up(phone)
            if not (self.phones or self.store.untold()):
                await self._close()

    # -- 配对 ---------------------------------------------------------------

    async def new_invite(self) -> Invite:
        """换一个新的二维码，旧的立即作废。"""
        if iroh is None:
            raise PhoneError("E_PHONE_UNSUPPORTED", UNSUPPORTED)
        self.close_invite()
        invite = self.invite = Invite()
        try:
            await self._open()
            # 中继连上之后手机才找得到这台电脑
            if not await wait_online(self.endpoint, BACKUP_AFTER_SECONDS + RELAY_WAIT_SECONDS):
                logger.warning(f"[phone] 连不上中继: {relay_error(self.endpoint)}")
                raise PhoneError("E_RELAY_UNREACHABLE", "cannot reach the relay server")
        except BaseException:
            if self.invite is invite:
                self.close_invite()
            raise
        if not (invite.open and self.endpoint):  # 等中继时又点了一次添加、关了窗口或换了中继
            raise PhoneError("E_INVALID_STATE", "adding a phone was cancelled")
        relays = {"relay": self.relay} if self.relay else {"relay": DEFAULT_RELAY, "backup": BACKUP_RELAY}
        invite.url = "mailagent://pair?" + urlencode({"id": str(self.endpoint.id()), **relays, "code": invite.code})
        invite.ends = time.monotonic() + INVITE_SECONDS
        self._go(self._expire(invite))
        return invite

    def close_invite(self) -> None:
        """电脑上关掉了添加手机的窗口。"""
        self._end_invite("expired")
        self.invite = None

    def answer(self, allow: bool, shown: str) -> Optional[Phone]:
        """``shown`` 是用户看到并核对过的数字，防止点下去时已经换成另一台手机。"""
        invite = self.invite
        if not invite or invite.state != "asking" or not hmac.compare_digest(shown.encode(), invite.digits.encode()):
            raise PhoneError("E_INVALID_STATE", "that phone is no longer waiting")
        if not allow:
            logger.info(f"[phone] 没有允许「{invite.name}」")
            self._end_invite("denied")
            return None
        phone = Phone(invite.phone, invite.name, invite.model, int(time.time()))
        self.store.add(phone)
        self.phones[phone.id] = phone
        self._end_invite("allowed")
        self._hold_awake()
        logger.info(f"[phone] 允许了「{phone.name}」")
        return phone

    async def _expire(self, invite: Invite) -> None:
        await asyncio.sleep(max(invite.ends - time.monotonic(), 0))
        if self.invite is invite:
            self._end_invite("expired")

    def _end_invite(self, state: str) -> None:
        if self.invite and self.invite.open:
            self.invite.state = state
            self.invite.answered.set()
            self._go(self._tidy())

    async def _pair(self, conn, send, body: bytes) -> None:
        invite, phone = self.invite, str(conn.remote_id())
        try:
            asked = dict(json.loads(body))
        except (ValueError, TypeError):
            return await send.reset(1)
        # 等待时手机可能切到别的 App 而断线，这时在电脑上点了允许，回来后照样算配对成功
        if phone not in self.phones:
            if not invite or not invite.open:
                return await self._refuse(send, 410, "E_PAIR_EXPIRED", "二维码已经失效")
            if not hmac.compare_digest(str(asked.get("code", "")).encode(), invite.code.encode()):
                invite.tries -= 1
                if invite.tries <= 0:
                    self._end_invite("expired")
                return await self._refuse(send, 403, "E_PAIR_CODE", "配对码不对")
            if invite.phone not in (None, phone):
                return await self._refuse(send, 409, "E_PAIR_USED", "这个二维码已经被另一台手机用过")
            if invite.state == "waiting":
                invite.phone = phone
                invite.model = clean_name(asked.get("model"))
                # iOS 只告诉 App 一个通用的名字「iPhone」，有型号就先用型号
                invite.name = invite.model or clean_name(asked.get("name")) or "iPhone"
                invite.digits = digits(self.endpoint.id().to_bytes(), conn.remote_id().to_bytes(), invite.code)
                invite.state = "asking"
            await invite.answered.wait()
            if invite.state == "denied":
                return await self._refuse(send, 403, "E_PAIR_DENIED", "Mac 上选了不允许")
            if invite.state != "allowed":
                return await self._refuse(send, 410, "E_PAIR_EXPIRED", "二维码已经失效")
        name = await asyncio.to_thread(computer_name)
        await self._reply(send, 200, {"status": "success", "data": {"name": name}})

    # -- 管理 ---------------------------------------------------------------

    def rename(self, phone_id: str, name: str) -> Phone:
        phone, name = self._find(phone_id), clean_name(name)
        if not name:
            raise PhoneError("E_INVALID_ARG", "name must not be empty")
        self.store.rename(phone_id, name)
        phone.name = name
        return phone

    def forget(self, phone_id: str) -> None:
        """断开一台手机，立即生效。它现在不在线的话，等它来连时再告诉它。"""
        phone = self._find(phone_id)
        online = phone_id in self._live and time.monotonic() - self._heard.get(phone_id, 0) < HEARD_SECONDS
        self.store.remove(phone_id, told=online)
        del self.phones[phone_id]
        self._hang_up(phone_id)
        self._hold_awake()
        self._go(self._tidy())
        logger.info(f"[phone] 断开了「{phone.name}」")

    async def set_relay(self, relay: str) -> None:
        """换中继。手机记的是旧地址，要重新扫码。"""
        relay = check_relay(relay)
        if relay == self.relay:
            return
        self._end_invite("expired")
        self.store.set_setting("relay", relay)
        self.relay = relay
        async with self._lock:
            await self._close()
        if self.phones:
            await self._open()

    def set_keep_awake(self, on: bool) -> None:
        self.store.set_setting("keep_awake", "1" if on else "0")
        self.keep_awake = on
        self._hold_awake()

    def _hold_awake(self, wanted: bool = True) -> None:
        """接着电源时不让 Mac 自己休眠，``-s`` 用电池时不生效。进程退出后系统会自动放开。"""
        wanted = wanted and self.keep_awake and bool(self.phones) and sys.platform == "darwin"
        if wanted and not self._awake:
            self._awake = subprocess.Popen(["/usr/bin/caffeinate", "-s", "-w", str(os.getpid())])
        elif not wanted and self._awake:
            self._awake.terminate()
            self._awake.wait()
            self._awake = None

    def _find(self, phone_id: str) -> Phone:
        if phone_id not in self.phones:
            raise PhoneError("E_NOT_FOUND", "no such phone")
        return self.phones[phone_id]

    def view(self) -> dict[str, Any]:
        """设置页要显示的全部状态。"""
        invite = self.invite
        return {
            "supported": iroh is not None,
            "error_code": self.error,
            # 没开时为空；开着但还没连上中继时为 False
            "relay_connected": any(s.is_connected for s in self.endpoint.home_relay_status())
            if self.endpoint
            else None,
            "phones": [{**asdict(p), **self._route(p.id)} for p in self.phones.values()],
            "invite": {
                "state": invite.state,
                "expires_in": max(round(invite.ends - time.monotonic()), 0) if invite.url else INVITE_SECONDS,
                "name": invite.name,
                "model": invite.model,
                "digits": invite.digits,
                "phone_id": invite.phone if invite.state == "allowed" else None,
            }
            if invite
            else None,
            "settings": {
                "relay": self.relay,
                # 只有 Mac 做得到
                "keep_awake": self.keep_awake if sys.platform == "darwin" else None,
            },
        }

    def _route(self, phone_id: str) -> dict[str, Any]:
        for conn in self._live.get(phone_id, ()):
            for path in conn.paths():
                if path.is_selected:
                    return {"connection": "relay" if path.is_relay else "direct", "delay_ms": path.rtt_ms}
        return {"connection": None, "delay_ms": None}

    # -- 连接和请求 ---------------------------------------------------------

    def _hang_up(self, phone_id: str) -> None:
        for conn in self._live.get(phone_id, ()):
            conn.close(1, UNPAIRED)

    async def _accept(self, endpoint) -> None:
        while (incoming := await endpoint.accept_next()) is not None:
            self._go(self._serve(incoming))

    async def _serve(self, incoming) -> None:
        try:
            conn = await (await incoming.accept()).connect()
        except iroh.IrohError:
            return
        phone_id = str(conn.remote_id())
        if phone_id not in self.phones and not (self.invite and self.invite.open):
            conn.close(1, UNPAIRED)
            if phone_id in self.store.untold():
                self.store.told(phone_id)
                self._go(self._tidy())
            return
        self._live.setdefault(phone_id, set()).add(conn)
        self._seen(phone_id)
        try:
            while True:
                self._go(self._answer(conn, phone_id, await conn.accept_bi()))
        except iroh.IrohError:
            pass
        finally:
            self._live[phone_id].discard(conn)
            if not self._live[phone_id]:
                del self._live[phone_id]
                self._heard.pop(phone_id, None)
            self._seen(phone_id)

    def _seen(self, phone_id: str) -> None:
        if phone := self.phones.get(phone_id):
            phone.last_seen_at = self.store.seen(phone_id)

    async def _answer(self, conn, phone_id: str, stream) -> None:
        send, recv = stream.send(), stream.recv()
        self._heard[phone_id] = time.monotonic()
        try:
            size = int.from_bytes(await recv.read_exact(4), "big")
            if size > HEAD_LIMIT:
                return await send.reset(1)
            raw = await recv.read_exact(size)
            body = await recv.read_to_end(BODY_LIMIT if phone_id in self.phones else HEAD_LIMIT)
            try:
                head = json.loads(raw)
                method, path, headers = head["method"], head["path"], head.get("headers", {})
                if not (isinstance(method, str) and isinstance(path, str) and isinstance(headers, dict)):
                    raise TypeError
            except (ValueError, KeyError, TypeError):
                return await send.reset(1)
            if path == "/pair":
                return await self._pair(conn, send, body)
            phone = self.phones.get(phone_id)
            if path == "/unpair":
                await self._reply(send, 200, {"status": "success", "data": {}})
                if phone:
                    self.forget(phone_id)
                elif self.invite and self.invite.phone == phone_id:
                    self._end_invite("cancelled")
                return
            if phone is None:
                return await self._refuse(send, 403, "E_UNPAIRED", "这台手机没有配对")
            if path == "/ping":
                # App 恢复连接后会报告用时，查慢的原因要用
                if note := str(head.get("note", ""))[:200]:
                    logger.info(f"[phone] 「{phone.name}」{note}")
                return await self._reply(send, 200, {"status": "success", "data": {}})
            if not allowed(path):
                return await self._refuse(send, 404, "E_PHONE_AREA", "这台 Mac 上的 MailAgent 不支持在手机上做这件事")
            await self._forward(send, phone, method, path, headers, body)
        except iroh.IrohError:
            pass  # 手机走了

    async def _forward(self, send, phone: Phone, method: str, path: str, headers: dict, body: bytes) -> None:
        gone, status = asyncio.Event(), 0

        async def reply(message: dict[str, Any]) -> None:
            nonlocal status
            if gone.is_set():
                return
            try:
                if message["type"] == "http.response.start":
                    status = message["status"]
                    kinds = [v for k, v in message["headers"] if k == b"content-type"]
                    await self._head(send, status, kinds[0].decode() if kinds else "application/octet-stream")
                    return
                if message.get("body"):
                    await send.write_all(bytes(message["body"]))
                if not message.get("more_body"):
                    await send.finish()
            except iroh.IrohError:
                gone.set()

        async def watch() -> None:
            try:
                await send.stopped()
            except iroh.IrohError:
                pass
            gone.set()

        watching = self._go(watch())
        try:
            await dispatch(self.app, phone.id, method, path, headers, body, reply, gone)
        except Exception as exc:  # noqa: BLE001 — 接口自己的错误，和 uvicorn 一样记下来
            logger.opt(exception=exc).error(f"[phone] {method} {path.partition('?')[0]} 出错")
            if not status:
                await self._refuse(send, 500, "E_INTERNAL", "Mac 上出错了")
        finally:
            watching.cancel()
        if method != "GET":
            logger.info(f"[phone] 「{phone.name}」{method} {path.partition('?')[0]} -> {status}")

    @staticmethod
    async def _head(send, status: int, kind: str) -> None:
        head = json.dumps({"status": status, "type": kind}).encode()
        await send.write_all(len(head).to_bytes(4, "big") + head)

    async def _reply(self, send, status: int, data: dict) -> None:
        await self._head(send, status, "application/json")
        await send.write_all(json.dumps(data, ensure_ascii=False).encode())
        await send.finish()

    async def _refuse(self, send, status: int, code: str, message: str) -> None:
        await self._reply(send, status, {"status": "error", "error": {"code": code, "message": message}})
