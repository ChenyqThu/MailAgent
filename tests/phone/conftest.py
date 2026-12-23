"""手机直连的测试：真的 iroh，两头都在本机回环上，不连中继，也不读写钥匙串。"""

from __future__ import annotations

import json
import os
import tempfile
from urllib.parse import parse_qs, urlsplit

import pytest

os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")
os.environ.setdefault(
    "MAILAGENT_AGENT_CONFIG_DB_PATH",
    os.path.join(tempfile.mkdtemp(prefix="mailagent-test-agentcfg-"), "agent_config.db"),
)

try:
    import iroh
except ImportError:  # Intel Mac 没有这个库
    collect_ignore_glob = ["test_*.py"]

import src.api.auth as auth_mod  # noqa: E402
import src.phone.link as link_mod  # noqa: E402
from src.phone.store import PhoneStore  # noqa: E402


def local_options(key: bytes, _relay: str = ""):
    return iroh.EndpointOptions(
        preset=iroh.preset_minimal(),
        relay_mode=iroh.RelayMode.disabled(),
        bind_addr="127.0.0.1:0",
        secret_key=key,
        alpns=[link_mod.ALPN],
    )


@pytest.fixture(autouse=True)
def local_only(monkeypatch):
    """鉴权打开（和正式环境一样），连接留在本机，密钥放内存里。"""
    vault: dict = {}
    monkeypatch.setattr(auth_mod, "AUTH_DISABLED", False)
    monkeypatch.setattr(link_mod, "endpoint_options", local_options)
    monkeypatch.setattr(link_mod, "TIDY_SECONDS", 0.2)
    monkeypatch.setattr(link_mod.PhoneLink, "_hold_awake", lambda self, wanted=True: None)
    monkeypatch.setattr(link_mod.credentials, "get_credential", lambda ns, key: vault.get((ns, key)))
    monkeypatch.setattr(
        link_mod.credentials, "set_credential", lambda ns, key, payload: vault.__setitem__((ns, key), payload)
    )

    async def online(_endpoint, _seconds=0):
        return True

    monkeypatch.setattr(link_mod, "wait_online", online)
    return vault


@pytest.fixture
def store(tmp_path):
    return PhoneStore(str(tmp_path / "api_auth.db"))


class FakePhone:
    """和 App 的 Link.swift 说同一种格式。"""

    def __init__(self, endpoint):
        self.endpoint = endpoint
        self.id = str(endpoint.id())
        self.conn = None

    @classmethod
    async def create(cls):
        return cls(await iroh.Endpoint.bind(local_options(iroh.SecretKey.generate().to_bytes())))

    async def dial(self, link):
        address = iroh.EndpointAddr(link.endpoint.id(), None, link.endpoint.bound_sockets())
        self.conn = await self.endpoint.connect(address, link_mod.ALPN)

    async def open(self, method, path, body=None, headers=None):
        stream = await self.conn.open_bi()
        head = json.dumps(
            {"method": method, "path": path, "headers": {"Content-Type": "application/json", **(headers or {})}}
        ).encode()
        payload = json.dumps(body).encode() if body is not None else b""
        await stream.send().write_all(len(head).to_bytes(4, "big") + head + payload)
        await stream.send().finish()
        recv = stream.recv()
        size = int.from_bytes(await recv.read_exact(4), "big")
        return json.loads(await recv.read_exact(size))["status"], recv

    async def ask(self, method, path, body=None, headers=None):
        status, recv = await self.open(method, path, body, headers)
        return status, json.loads(await recv.read_to_end(1 << 20))

    async def pair(self, invite, code=None, **fields):
        code = code or parse_qs(urlsplit(invite.url).query)["code"][0]
        return await self.ask("POST", "/pair", {"code": code, "name": "iPhone", "model": "iPhone 15 Pro", **fields})
