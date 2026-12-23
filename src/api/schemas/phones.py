"""`/api/phones` 的请求和响应。"""

from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel

from src.api.schemas.strict import StrictBool


class PhoneDto(BaseModel):
    id: str
    name: str
    model: str
    added_at: int
    last_seen_at: Optional[int] = None
    connection: Optional[Literal["direct", "relay"]] = None
    delay_ms: Optional[int] = None


class PhoneInviteDto(BaseModel):
    state: Literal["waiting", "asking", "allowed", "denied", "expired", "cancelled"]
    expires_in: int
    name: str
    model: str
    digits: str
    phone_id: Optional[str] = None


class PhoneSettingsDto(BaseModel):
    relay: str
    keep_awake: Optional[bool] = None


class PhonesData(BaseModel):
    supported: bool
    error_code: Optional[str] = None
    relay_connected: Optional[bool] = None
    phones: list[PhoneDto]
    invite: Optional[PhoneInviteDto] = None
    settings: PhoneSettingsDto


class PhoneQrDto(BaseModel):
    """``path`` 是 SVG 路径，每个深色格子占 1×1，边长 ``size``，不含留白。"""

    size: int
    path: str


class PhoneInviteCreatedData(BaseModel):
    url: str
    qr: PhoneQrDto
    expires_in: int


class PhoneRelayTestData(BaseModel):
    reachable: bool


class PhoneAnswerBody(BaseModel):
    allow: StrictBool
    digits: str


class PhoneRenameBody(BaseModel):
    name: str


class PhoneSettingsBody(BaseModel):
    relay: Optional[str] = None
    keep_awake: Optional[StrictBool] = None


class PhoneRelayTestBody(BaseModel):
    relay: str
