"""把手机的一个请求交给同进程的接口服务，回复一段一段传回去。

不经过本机端口：手机的身份写在 ASGI scope 里，只有同进程的代码能写，外面的请求冒充不了，
也不用把桌面应用的本机令牌借给手机。
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import Any
from urllib.parse import unquote

from src.api.auth import PHONE_SCOPE_KEY

# 手机能用的接口，按 /api/ 后面的第一段算，其余一律拒绝。环境设置、密钥、账户、直接执行
# 命令和手机管理本身都不在内。App 增加功能时在这里加。
AREAS = frozenset(
    {
        "ai",
        "assistant",
        "attachment",
        "calendar",
        "chat",
        "decisions",
        "email",
        "health",
        "matters",
        "search",
        "teams",
        "today",
    }
)
# agent 下面还有助手的提示词和记忆，所以只放行名字和形象这一个
PATHS = frozenset({"/api/agent/assistant-identity"})
# 手机只能带这几个头，别的不会转给后端
_HEADERS = frozenset({"accept", "content-type", "idempotency-key"})


def allowed(path: str) -> bool:
    path = unquote(path.partition("?")[0])
    parts = path.split("/")
    return path in PATHS or (len(parts) > 2 and parts[0] == "" and parts[1] == "api" and parts[2] in AREAS)


async def dispatch(
    app: Callable[..., Awaitable[None]],
    phone_id: str,
    method: str,
    path: str,
    headers: dict[str, Any],
    body: bytes,
    reply: Callable[[dict[str, Any]], Awaitable[None]],
    gone: asyncio.Event,
) -> None:
    """``gone`` 表示手机不等回复了：流式回答随即停下，已经开始的写操作照常做完。"""
    path, _, query = path.partition("?")
    scope = {
        "type": "http",
        # 2.4 起 Starlette 改为等写失败才知道对方走了，生成回答时会多跑一段
        "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": unquote(path),
        "raw_path": path.encode(),
        "query_string": query.encode(),
        "root_path": "",
        "headers": [
            (k.lower().encode("latin-1"), str(v).encode("latin-1"))
            for k, v in headers.items()
            if k.lower() in _HEADERS
        ],
        "client": None,
        "server": ("127.0.0.1", None),
        PHONE_SCOPE_KEY: phone_id,
    }
    unread = True

    async def receive() -> dict[str, Any]:
        nonlocal unread
        if unread:
            unread = False
            return {"type": "http.request", "body": body, "more_body": False}
        await gone.wait()
        return {"type": "http.disconnect"}

    await app(scope, receive, reply)
