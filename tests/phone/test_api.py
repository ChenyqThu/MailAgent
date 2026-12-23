"""设置页用的 /api/phones，接在正式的 app 上走一遍。"""

from __future__ import annotations

import asyncio

import httpx

import src.api.auth as auth_mod
from src.api.app import app
from src.phone.link import PhoneLink
from tests.phone.conftest import FakePhone
from tests.phone.test_link import until


def test_settings_page_flow(store, monkeypatch):
    async def main():
        link = PhoneLink(app, store)
        monkeypatch.setattr("src.api.routers.phones.get_phone_link", lambda: link)
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:

            async def call(method, path="", **kw):
                reply = await client.request(method, "/api/phones" + path, **kw)
                return reply.status_code, reply.json()["data"] or reply.json()["error"]["code"]

            # 没有凭据的外部请求看不到，也不能替用户点允许
            assert (await call("GET")) == (401, "E_AUTH_FAILED")
            monkeypatch.setattr(auth_mod, "AUTH_DISABLED", True)

            status, data = await call("GET")
            assert status == 200 and data["phones"] == [] and data["invite"] is None and data["supported"]

            _, made = await call("POST", "/invite")
            assert made["url"].startswith("mailagent://pair?") and made["qr"]["size"] > 20
            assert made["qr"]["path"].startswith("M0 0h1v1h-1z")

            phone = await FakePhone.create()
            await phone.dial(link)
            asking = asyncio.create_task(phone.pair(link.invite))
            await until(lambda: link.invite.state == "asking")
            _, data = await call("GET")
            assert data["invite"]["name"] == "iPhone 15 Pro" and data["invite"]["phone_id"] is None
            shown = data["invite"]["digits"]
            assert (await call("POST", "/invite/answer", json={"allow": "yes", "digits": shown}))[0] == 422
            assert (await call("POST", "/invite/answer", json={"allow": True, "digits": "x"})) == (
                409,
                "E_INVALID_STATE",
            )
            _, data = await call("POST", "/invite/answer", json={"allow": True, "digits": shown})
            assert data["invite"] == {**data["invite"], "state": "allowed", "phone_id": phone.id}
            assert (await asking)[0] == 200

            _, data = await call("PATCH", f"/{phone.id}", json={"name": "我的手机"})
            assert data["phones"][0]["name"] == "我的手机" and data["phones"][0]["connection"] == "direct"
            assert (await call("PATCH", f"/{phone.id}", json={"name": "  "})) == (400, "E_INVALID_ARG")
            assert (await call("PATCH", "/nope", json={"name": "x"})) == (404, "E_NOT_FOUND")

            # 手机走正式的 app：鉴权打开时也能读到，但管理不了手机
            monkeypatch.setattr(auth_mod, "AUTH_DISABLED", False)
            assert (await phone.ask("GET", "/api/health"))[0] == 200
            assert (await phone.ask("GET", "/api/chat/sessions/all"))[0] != 401
            assert (await phone.ask("DELETE", f"/api/phones/{phone.id}"))[1]["error"]["code"] == "E_PHONE_AREA"
            monkeypatch.setattr(auth_mod, "AUTH_DISABLED", True)

            _, data = await call("PATCH", "/settings", json={"keep_awake": False})
            assert store.setting("keep_awake", "1") == "0"
            assert (await call("PATCH", "/settings", json={"relay": "http://x"})) == (400, "E_INVALID_ARG")
            _, data = await call("DELETE", f"/{phone.id}")
            assert data["phones"] == []
        await link.stop()

    asyncio.run(asyncio.wait_for(main(), 30))
