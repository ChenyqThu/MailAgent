"""手机直连：扫码配对后，iPhone 上的 App 直接连这台电脑，不经过域名和隧道。

- ``link``：加密连接、配对、断开。
- ``dispatch``：把手机的请求交给同进程的接口服务，并限定它能用哪些接口。
- ``store``：配对过的手机和两项设置。
"""

from __future__ import annotations

from functools import lru_cache
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from src.phone.link import PhoneLink


@lru_cache(maxsize=1)
def get_phone_link() -> "PhoneLink":
    """进程内唯一的一份。同一把密钥开两个端口，会在中继上互相顶掉。"""
    from src.api.app import app
    from src.phone.link import PhoneLink
    from src.phone.store import PhoneStore
    from src.security.api_keys import resolve_api_auth_db_path

    return PhoneLink(app, PhoneStore(resolve_api_auth_db_path()))
