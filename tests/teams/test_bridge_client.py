"""Tests for TeamsBridgeClient token resolution, error mapping, and HTTP routes."""

from __future__ import annotations

import asyncio
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import httpx
import pytest

from src.teams.bridge_client import (
    TeamsBridgeClient,
    TeamsBridgeError,
    resolve_local_api_token,
)
from src.teams.constants import LOCAL_TOKEN_HEADER


def test_resolve_local_api_token_env_and_dev_mode(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    token_file = tmp_path / "bridge.dev.token"
    token_file.write_text("dev-secret-123\n", encoding="utf-8")

    # Prod mode (MAILAGENT_API_DEV unset) + no env token -> None (never reads dev token)
    monkeypatch.delenv("TEAMS_BRIDGE_LOCAL_TOKEN", raising=False)
    monkeypatch.delenv("MAILAGENT_LOCAL_API_TOKEN", raising=False)
    monkeypatch.delenv("MAILAGENT_API_DEV", raising=False)
    assert resolve_local_api_token(tmp_path) is None

    # Owner token MAILAGENT_LOCAL_API_TOKEN alone MUST NOT act as bridge credential in prod mode
    monkeypatch.setenv("MAILAGENT_LOCAL_API_TOKEN", "owner-token-should-not-pass")
    assert resolve_local_api_token(tmp_path) is None

    # Dev mode -> falls back to bridge.dev.token (still never reads MAILAGENT_LOCAL_API_TOKEN)
    monkeypatch.setenv("MAILAGENT_API_DEV", "true")
    assert resolve_local_api_token(tmp_path) == "dev-secret-123"

    # TEAMS_BRIDGE_LOCAL_TOKEN wins over dev token
    monkeypatch.setenv("TEAMS_BRIDGE_LOCAL_TOKEN", "dedicated-bridge-token-777")
    assert resolve_local_api_token(tmp_path) == "dedicated-bridge-token-777"


@pytest.mark.asyncio
async def test_bridge_client_headers_routes_and_error_mapping() -> None:
    seen_headers: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_headers.append(request.headers.get(LOCAL_TOKEN_HEADER, ""))
        if request.url.path == "/internal/v1/health":
            return httpx.Response(200, json={"ok": True, "data": {"status": "ok", "authState": "OK"}})
        if request.url.path == "/internal/v1/conversations":
            return httpx.Response(
                429,
                json={
                    "ok": False,
                    "error": {
                        "code": "THROTTLED",
                        "message": "Rate limited",
                        "retryable": True,
                        "retryAfterMs": 30000,
                    },
                },
            )
        if request.url.path == "/internal/v1/media/fetch":
            return httpx.Response(200, content=b"PNGDATA", headers={"content-type": "image/png"})
        return httpx.Response(404, json={"ok": False, "error": {"code": "NOT_FOUND", "message": "missing"}})

    client = TeamsBridgeClient(token="tok-abc", transport=httpx.MockTransport(handler))
    health = await client.get_health()
    assert health["authState"] == "OK"
    assert seen_headers == ["tok-abc"]

    with pytest.raises(TeamsBridgeError) as exc_info:
        await client.list_conversations()
    assert exc_info.value.code == "THROTTLED"
    assert exc_info.value.http_status == 429
    assert exc_info.value.retryable is True
    assert exc_info.value.retry_after_ms == 30000

    data, ctype = await client.fetch_media("https://us-api.asm.skype.com/v1/objects/abc")
    assert data == b"PNGDATA"
    assert ctype == "image/png"
    await client.aclose()


@pytest.mark.asyncio
async def test_bridge_client_missing_token_raises_auth_required(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("TEAMS_BRIDGE_LOCAL_TOKEN", raising=False)
    monkeypatch.setenv("MAILAGENT_LOCAL_API_TOKEN", "owner-token-must-be-rejected")
    monkeypatch.delenv("MAILAGENT_API_DEV", raising=False)
    client = TeamsBridgeClient(teams_data_dir=tmp_path)
    with pytest.raises(TeamsBridgeError) as exc_info:
        await client.get_health()
    assert exc_info.value.code == "AUTH_REQUIRED"
    assert exc_info.value.http_status == 401


@pytest.mark.asyncio
async def test_bridge_client_disables_trust_env_and_redirects() -> None:
    client = TeamsBridgeClient(token="tok-abc")
    http_client = client._get_client()
    try:
        assert http_client._trust_env is False
        assert http_client.follow_redirects is False
    finally:
        await client.aclose()


class _ShortIdleBridge(BaseHTTPRequestHandler):
    """Keep-alive server that, like the Node bridge, drops connections left idle."""

    protocol_version = "HTTP/1.1"
    timeout = 0.2

    def do_GET(self) -> None:
        body = json.dumps({"ok": True, "data": {"seq": 1}}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args: object) -> None:
        pass


@pytest.mark.asyncio
async def test_bridge_client_survives_event_loop_stall_longer_than_server_idle_timeout() -> None:
    server = ThreadingHTTPServer(("127.0.0.1", 0), _ShortIdleBridge)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    client = TeamsBridgeClient(token="tok-abc", port=server.server_address[1])
    try:
        await client.get_push_status()

        async def stall() -> None:
            time.sleep(0.6)

        # Runs at the first suspension point inside the next request, i.e. after a
        # pooled connection was picked but before anything was written to it.
        stalled = asyncio.create_task(stall())
        assert await client.get_push_status() == {"seq": 1}
        await stalled
    finally:
        await client.aclose()
        server.shutdown()
        server.server_close()
