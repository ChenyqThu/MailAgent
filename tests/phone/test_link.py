from __future__ import annotations

import asyncio
import json
import sqlite3
from urllib.parse import parse_qs, urlsplit

import httpx
import iroh
import pytest
from fastapi import Depends, FastAPI, Request
from fastapi.responses import StreamingResponse

import src.phone.link as link_mod
from src.api.auth import PHONE_SCOPE_KEY, verify_cf_access
from src.phone.dispatch import allowed
from src.phone.link import PhoneError, PhoneLink, endpoint_options
from src.phone.store import Phone
from tests.phone.conftest import FakePhone


def make_app():
    app = FastAPI(dependencies=[Depends(verify_cf_access)])
    app.state.events = []

    @app.get("/api/today")
    async def today(q: str = ""):
        return {"q": q}

    @app.get("/api/settings")
    async def settings():
        app.state.events.append("settings")
        return {}

    @app.post("/api/ai/chat")
    async def chat():
        async def words():
            try:
                for i in range(1000):
                    yield f"{i}\n"
                    await asyncio.sleep(0.01)
            finally:
                app.state.events.append("stopped")

        return StreamingResponse(words(), media_type="text/event-stream")

    @app.post("/api/email/1/archive")
    async def archive(request: Request):
        app.state.events.append("started")
        await asyncio.sleep(0.3)
        app.state.events.append(await request.json())
        return {}

    @app.get("/api/email/boom")
    async def boom():
        raise RuntimeError("boom")

    return app


async def until(check, seconds=3.0):
    for _ in range(int(seconds / 0.02)):
        if check():
            return
        await asyncio.sleep(0.02)
    raise AssertionError("等了太久")


async def paired(link: PhoneLink) -> FakePhone:
    invite, phone = await link.new_invite(), await FakePhone.create()
    await phone.dial(link)
    asking = asyncio.create_task(phone.pair(invite))
    await until(lambda: invite.state == "asking")
    link.answer(True, invite.digits)
    status, answer = await asking
    assert status == 200 and answer["data"]["name"]
    return phone


def run(store, scenario, app=None):
    async def main():
        link = PhoneLink(app or make_app(), store)
        try:
            await asyncio.wait_for(scenario(link), 20)
        finally:
            await link.stop()

    asyncio.run(main())


# -- 配对 ---------------------------------------------------------------------


def test_pairing_needs_the_code_and_the_owner(store):
    async def scenario(link):
        invite = await link.new_invite()
        phone, other = await FakePhone.create(), await FakePhone.create()
        await other.dial(link)
        assert (await other.ask("GET", "/api/today"))[0] == 403
        status, answer = await other.pair(invite, code="wrong")
        assert (status, answer["error"]["code"]) == (403, "E_PAIR_CODE")

        await phone.dial(link)
        asking = asyncio.create_task(phone.pair(invite))
        await until(lambda: invite.state == "asking")
        assert not link.phones, "还没点允许就记下了"
        assert invite.digits == link_mod.digits(
            link.endpoint.id().to_bytes(), phone.endpoint.id().to_bytes(), invite.code
        )
        # 二维码被第一台占住，抢不走
        assert (await other.pair(invite))[1]["error"]["code"] == "E_PAIR_USED"
        # 点的是别的数字，不算数
        with pytest.raises(PhoneError):
            link.answer(True, "000000" if invite.digits != "000000" else "111111")

        link.answer(True, invite.digits)
        assert (await asking)[0] == 200
        assert [(p.id, p.name) for p in store.phones()] == [(phone.id, "iPhone 15 Pro")]
        assert (await phone.ask("GET", "/api/today?q=a%2Bb"))[1] == {"q": "a+b"}
        # 没配上的那台被挂断
        assert "unpaired" in await asyncio.wait_for(other.conn.closed(), 5)

    run(store, scenario)


def test_allowing_while_the_phone_is_away_still_counts(store):
    async def scenario(link):
        invite, phone = await link.new_invite(), await FakePhone.create()
        await phone.dial(link)
        asking = asyncio.create_task(phone.pair(invite))
        await until(lambda: invite.state == "asking")
        phone.conn.close(0, b"")
        await asyncio.gather(asking, return_exceptions=True)
        link.answer(True, invite.digits)
        await phone.dial(link)
        assert (await phone.pair(invite))[0] == 200

    run(store, scenario)


def test_denied_phone_gets_nothing(store):
    async def scenario(link):
        invite, phone = await link.new_invite(), await FakePhone.create()
        await phone.dial(link)
        asking = asyncio.create_task(phone.pair(invite))
        await until(lambda: invite.state == "asking")
        assert link.answer(False, invite.digits) is None
        assert (await asking)[1]["error"]["code"] == "E_PAIR_DENIED"
        assert "unpaired" in await asyncio.wait_for(phone.conn.closed(), 5)
        assert not store.phones()
        # 一台手机都没有，端口也关掉
        await until(lambda: link.endpoint is None)

    run(store, scenario)


def test_code_stops_working_after_too_many_tries(store):
    async def scenario(link):
        invite, phone = await link.new_invite(), await FakePhone.create()
        await phone.dial(link)
        for _ in range(link_mod.CODE_TRIES):
            assert (await phone.pair(invite, code="wrong"))[1]["error"]["code"] == "E_PAIR_CODE"
        assert invite.state == "expired"
        assert (await phone.pair(invite))[1]["error"]["code"] == "E_PAIR_EXPIRED"

    run(store, scenario)


def test_invite_expires_and_a_new_one_replaces_it(store, monkeypatch):
    async def scenario(link):
        first = await link.new_invite()
        second = await link.new_invite()
        assert first.state == "expired" and second.open and first.code != second.code
        monkeypatch.setattr(link_mod, "INVITE_SECONDS", 0.2)
        third = await link.new_invite()
        await until(lambda: third.state == "expired")
        assert link.view()["invite"]["state"] == "expired"

    run(store, scenario)


def test_closing_the_window_while_the_code_is_being_made(store, monkeypatch):
    async def scenario(link):
        async def slow(_endpoint, _seconds=0):
            link.close_invite()
            return True

        monkeypatch.setattr(link_mod, "wait_online", slow)
        with pytest.raises(PhoneError):
            await link.new_invite()
        assert link.view()["invite"] is None

    run(store, scenario)


def test_unpaired_phone_cannot_send_large_bodies(store):
    async def scenario(link):
        invite, phone = await link.new_invite(), await FakePhone.create()
        await phone.dial(link)
        with pytest.raises(link_mod.iroh.IrohError):
            await phone.pair(invite, name="x" * link_mod.HEAD_LIMIT)
        assert invite.state == "waiting"

    run(store, scenario)


def test_phone_cancels_while_waiting(store):
    async def scenario(link):
        invite, phone = await link.new_invite(), await FakePhone.create()
        await phone.dial(link)
        asking = asyncio.create_task(phone.pair(invite))
        await until(lambda: invite.state == "asking")
        await phone.ask("POST", "/unpair")
        await asking
        assert invite.state == "cancelled"
        with pytest.raises(PhoneError):
            link.answer(True, invite.digits)

    run(store, scenario)


# -- 能用什么 -----------------------------------------------------------------


@pytest.mark.parametrize(
    "path",
    [
        "/api/settings",
        "/api/phones",
        "/api/phones/invite/answer",
        "/api/exec/run",
        "/api/mcp-service/keys",
        "/api/%73ettings",
        "/api/agent/profile/docs/memory",
        "/api/agent/assistant-identity/more",
        "/api",
        "/api/",
        "//api/email/list",
        "/openapi.json",
        "/mcp",
        "api/email/list",
    ],
)
def test_everything_else_is_refused(path):
    assert not allowed(path)


def test_phone_can_read_and_change_how_the_assistant_looks():
    assert allowed("/api/agent/assistant-identity")


def test_refused_paths_never_reach_the_app(store):
    async def scenario(link):
        phone = await paired(link)
        for path in ("/api/settings", "/api/email/../settings", "/api/email/%2e%2e/settings"):
            assert (await phone.ask("GET", path))[0] == 404
        assert link.app.state.events == []

    run(store, scenario)


def test_outside_requests_cannot_pretend_to_be_a_phone():
    async def main():
        transport = httpx.ASGITransport(app=make_app())
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
            for headers in ({}, {PHONE_SCOPE_KEY: "x"}, {"X-MailAgent-Phone": "x"}):
                reply = await client.get("/api/today", headers=headers, params={PHONE_SCOPE_KEY: "x"})
                assert reply.status_code == 401

    asyncio.run(main())


# -- 请求 ---------------------------------------------------------------------


def test_streaming_reply_arrives_in_pieces_and_stops_when_the_phone_leaves(store):
    async def scenario(link):
        phone = await paired(link)
        status, recv = await phone.open("POST", "/api/ai/chat", {})
        assert status == 200
        first = await asyncio.wait_for(recv.read(65536), 2)
        assert first.startswith(b"0\n") and len(first) < 100, "攒到一起才发"
        await recv.stop(0)
        await until(lambda: link.app.state.events == ["stopped"])

    run(store, scenario)


def test_write_already_started_finishes_after_the_phone_leaves(store):
    async def scenario(link):
        phone = await paired(link)
        asking = asyncio.create_task(phone.ask("POST", "/api/email/1/archive", {"a": 1}))
        await until(lambda: link.app.state.events == ["started"])
        phone.conn.close(0, b"")
        await asyncio.gather(asking, return_exceptions=True)
        await until(lambda: link.app.state.events == ["started", {"a": 1}])

    run(store, scenario)


def test_app_error_reaches_the_phone_as_an_error(store):
    async def scenario(link):
        phone = await paired(link)
        status, recv = await phone.open("GET", "/api/email/boom")
        assert status == 500
        await recv.read_to_end(1000)
        assert (await phone.ask("GET", "/api/today"))[0] == 200

    run(store, scenario)


def test_malformed_request_does_not_break_the_connection(store):
    async def scenario(link):
        phone = await paired(link)
        for head in (b"not json", b"[]", b"{}", json.dumps({"method": "GET", "path": 1}).encode()):
            stream = await phone.conn.open_bi()
            await stream.send().write_all(len(head).to_bytes(4, "big") + head)
            await stream.send().finish()
            with pytest.raises(link_mod.iroh.IrohError):
                await stream.recv().read_exact(4)
        assert (await phone.ask("GET", "/api/today"))[0] == 200

    run(store, scenario)


# -- 断开和重启 ---------------------------------------------------------------


def test_forgetting_one_phone_cuts_it_off_and_keeps_the_other(store, monkeypatch):
    monkeypatch.setattr(link_mod, "TIDY_SECONDS", 60)  # 不能靠事后清理才挂断

    async def scenario(link):
        one, two = await paired(link), await paired(link)
        assert {p["connection"] for p in link.view()["phones"]} == {"direct"}
        link.forget(one.id)
        assert "unpaired" in await asyncio.wait_for(one.conn.closed(), 5)
        assert not store.untold(), "刚才还在线，已经知道了"
        await one.dial(link)
        assert "unpaired" in await asyncio.wait_for(one.conn.closed(), 5)
        assert (await two.ask("GET", "/api/today"))[0] == 200
        assert [p.id for p in store.phones()] == [two.id]

    run(store, scenario)


def test_phone_can_disconnect_itself(store):
    async def scenario(link):
        phone = await paired(link)
        assert (await phone.ask("POST", "/unpair"))[0] == 200
        await until(lambda: not store.phones())
        await until(lambda: link.endpoint is None)

    run(store, scenario)


def test_phone_offline_when_forgotten_is_told_when_it_comes_back(store):
    """手机丢了时它多半不在线。只配了一台、后端又重启过，也要等到它来连时告诉它，它才会删掉缓存。"""
    lost = {}

    async def forget(link):
        phone = lost["phone"] = await paired(link)
        phone.conn.close(0, b"")
        await until(lambda: not link._live)
        link.forget(phone.id)
        await asyncio.sleep(0.5)
        assert link.endpoint, "没等手机回来就关了"

    async def comes_back(link):
        await link.start()
        await lost["phone"].dial(link)
        assert "unpaired" in await asyncio.wait_for(lost["phone"].conn.closed(), 5)
        await until(lambda: link.endpoint is None)

    async def afterwards(link):
        await link.start()
        assert link.endpoint is None, "已经告诉过了，不用再开着"

    async def everything():
        for scenario in (forget, comes_back, afterwards):
            link = PhoneLink(make_app(), store)
            try:
                await asyncio.wait_for(scenario(link), 20)
            finally:
                await link.stop()

    asyncio.run(everything())


def test_stops_waiting_for_a_forgotten_phone_after_a_month(store):
    store.add(Phone("a" * 64, "旧手机", "", 1))
    store.remove("a" * 64, told=False)
    assert store.untold() == {"a" * 64}
    with sqlite3.connect(store.db_path) as conn:
        conn.execute("UPDATE gone_phones SET gone_at = gone_at - 31 * 86400")
    assert store.untold() == set()


def test_same_identity_after_restart_so_phones_reconnect(store):
    seen = {}

    async def first(link):
        seen["phone"] = key = link_mod.iroh.SecretKey.generate()
        store.add(Phone(str(key.public()), "旧手机", "", 1))
        link.phones = {p.id: p for p in store.phones()}
        seen["mac"] = str((await link.new_invite()) and link.endpoint.id())

    async def second(link):
        await link.start()
        assert str(link.endpoint.id()) == seen["mac"]

    # 第一次没有手机，才会生成密钥
    async def create(link):
        await link.new_invite()

    run(store, create)
    run(store, first)
    run(store, second)


def test_nothing_opens_without_a_paired_phone(store):
    async def scenario(link):
        await link.start()
        assert link.endpoint is None
        assert link.view()["relay_connected"] is None

    run(store, scenario)


def test_unreadable_identity_is_never_replaced_while_phones_are_paired(store, local_only):
    store.add(Phone("a" * 64, "旧手机", "", 1))

    async def scenario(link):
        await link.start()
        assert link.view()["error_code"] == "E_PHONE_IDENTITY"
        with pytest.raises(PhoneError):
            await link.new_invite()
        assert not local_only, "换了新密钥，原来的手机就都连不上了"

    run(store, scenario)


def test_no_code_when_the_relay_is_unreachable(store, monkeypatch):
    async def offline(_endpoint, _seconds=0):
        return False

    monkeypatch.setattr(link_mod, "wait_online", offline)

    async def scenario(link):
        with pytest.raises(PhoneError) as failed:
            await link.new_invite()
        assert failed.value.code == "E_RELAY_UNREACHABLE"
        assert link.view()["invite"] is None
        assert not await link_mod.try_relay("https://relay.example.test")

    run(store, scenario)


def test_unsupported_computer_says_so(store, monkeypatch):
    monkeypatch.setattr(link_mod, "iroh", None)

    async def scenario(link):
        await link.start()
        assert link.view()["supported"] is False
        with pytest.raises(PhoneError):
            await link.new_invite()
        with pytest.raises(PhoneError):
            await link_mod.try_relay("")

    async def main():
        await scenario(PhoneLink(make_app(), store))

    asyncio.run(main())


def test_only_the_chosen_relay_is_used():
    def relays(chosen):
        options = endpoint_options(iroh.SecretKey.generate().to_bytes(), chosen)
        return [url.rstrip("/") for url in options.relay_mode.relay_map().urls()]

    assert relays("") == [link_mod.DEFAULT_RELAY]
    assert relays("https://relay.example.test") == ["https://relay.example.test"]


def test_code_names_the_backup_only_for_the_default_relay(store):
    async def scenario(link):
        def relays(invite):
            query = parse_qs(urlsplit(invite.url).query)
            return query["relay"], query.get("backup")

        assert relays(await link.new_invite()) == ([link_mod.DEFAULT_RELAY], [link_mod.BACKUP_RELAY])
        await link.set_relay("https://relay.example.test")
        assert relays(await link.new_invite()) == (["https://relay.example.test"], None)

    run(store, scenario)


def test_backup_relay_is_used_only_while_the_default_is_down(store, monkeypatch):
    up, relays = True, set()

    class Endpoint:
        def home_relay_status(self):
            return []

        async def insert_relay(self, config):
            relays.add(config.url)

        async def remove_relay(self, url):
            relays.discard(url)

    async def reachable(*_):
        return up

    monkeypatch.setattr(link_mod, "wait_online", reachable)
    monkeypatch.setattr(link_mod, "try_relay", reachable)
    monkeypatch.setattr(link_mod, "BACKUP_AFTER_SECONDS", 0.01)
    monkeypatch.setattr(link_mod, "BACKUP_CHECK_SECONDS", 0.01)

    async def scenario(link):
        nonlocal up
        link._go(link._guard_relay(Endpoint()))
        await asyncio.sleep(0.1)
        assert not relays
        up = False
        await until(lambda: relays == {link_mod.BACKUP_RELAY})
        await asyncio.sleep(0.1)
        assert relays

        # 恢复了，但有手机正经中继连着
        link._live["phone"] = set()
        monkeypatch.setattr(link, "_route", lambda _phone: {"connection": "relay"})
        up = True
        await asyncio.sleep(0.1)
        assert relays, "切回去会打断这台手机"
        monkeypatch.setattr(link, "_route", lambda _phone: {"connection": "direct"})
        await until(lambda: not relays)

    run(store, scenario)


def test_relay_must_be_https():
    for bad in ("http://relay.example.test", "relay.example.test", "https://"):
        with pytest.raises(PhoneError):
            link_mod.check_relay(bad)
    assert link_mod.check_relay(" https://relay.example.test ") == "https://relay.example.test"


def test_names_from_the_phone_are_cleaned():
    assert link_mod.clean_name("  我的\u202e\n iPhone ") == "我的 iPhone"
    assert len(link_mod.clean_name("长" * 200)) == link_mod.NAME_LIMIT
