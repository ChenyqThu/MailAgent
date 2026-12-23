"""「手机」设置页的接口：看状态、添加、允许、改名、断开和两项设置。

整组只给电脑用。手机自己够不到这里（见 ``src/phone/dispatch.py`` 的 ``AREAS``），
不能替另一台手机点「允许」。

路由都是 ``async def``：直连的状态只在事件循环里读写。
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager

import segno
from fastapi import APIRouter, Depends, Request

from src.api.app import APIError, success_payload
from src.api.auth import verify_cf_access
from src.api.schemas import (
    PhoneAnswerBody,
    PhoneInviteCreatedData,
    PhoneRelayTestBody,
    PhoneRelayTestData,
    PhoneRenameBody,
    PhonesData,
    PhoneSettingsBody,
    SuccessEnvelope,
)
from src.phone import get_phone_link

router = APIRouter(prefix="/api/phones", tags=["phones"], dependencies=[Depends(verify_cf_access)])


@contextmanager
def _phone_errors() -> Iterator[None]:
    from src.phone.link import PhoneError

    try:
        yield
    except PhoneError as exc:
        raise APIError(exc.code, exc.message) from exc


def _state(request: Request):
    return success_payload(get_phone_link().view(), request=request)


def _qr(text: str) -> dict:
    rows = segno.make(text, error="m").matrix
    path = "".join(f"M{x} {y}h1v1h-1z" for y, row in enumerate(rows) for x, dark in enumerate(row) if dark)
    return {"size": len(rows), "path": path}


@router.get("", response_model=SuccessEnvelope[PhonesData])
async def get_phones(request: Request):
    return _state(request)


@router.post("/invite", response_model=SuccessEnvelope[PhoneInviteCreatedData])
async def create_invite(request: Request):
    with _phone_errors():
        invite = await get_phone_link().new_invite()
    from src.phone.link import INVITE_SECONDS

    return success_payload(
        {"url": invite.url, "qr": _qr(invite.url), "expires_in": INVITE_SECONDS}, request=request
    )


@router.delete("/invite", response_model=SuccessEnvelope[PhonesData])
async def close_invite(request: Request):
    get_phone_link().close_invite()
    return _state(request)


@router.post("/invite/answer", response_model=SuccessEnvelope[PhonesData])
async def answer_invite(request: Request, body: PhoneAnswerBody):
    with _phone_errors():
        get_phone_link().answer(body.allow, body.digits)
    return _state(request)


@router.patch("/settings", response_model=SuccessEnvelope[PhonesData])
async def update_settings(request: Request, body: PhoneSettingsBody):
    link = get_phone_link()
    with _phone_errors():
        if body.relay is not None:
            await link.set_relay(body.relay)
        if body.keep_awake is not None:
            link.set_keep_awake(body.keep_awake)
    return _state(request)


@router.post("/relay-test", response_model=SuccessEnvelope[PhoneRelayTestData])
async def test_relay(request: Request, body: PhoneRelayTestBody):
    from src.phone.link import try_relay

    with _phone_errors():
        return success_payload({"reachable": await try_relay(body.relay)}, request=request)


@router.patch("/{phone_id}", response_model=SuccessEnvelope[PhonesData])
async def rename_phone(phone_id: str, request: Request, body: PhoneRenameBody):
    with _phone_errors():
        get_phone_link().rename(phone_id, body.name)
    return _state(request)


@router.delete("/{phone_id}", response_model=SuccessEnvelope[PhonesData])
async def forget_phone(phone_id: str, request: Request):
    with _phone_errors():
        get_phone_link().forget(phone_id)
    return _state(request)
