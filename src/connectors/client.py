"""ConnectorClient —— MCP SDK v2 的三层装配 + 超时 + 串行闸 + 稳定 error code 表。

结构照抄 ``src/kos/client.py``（issue #69 后的形状：配置读超时 / 报错带耗时 / 稳定 code 表），
把手搓 JSON-RPC 换成 SDK ``Client``。

**两种装配模式**（08-05 WP-12 加了第二种；transport / list_tools 分页 / 50k 截断 /
ExceptionGroup 拆包 / per-namespace 串行闸 **全部共用**）：

  - ``source='custom_mcp'``（直连远端 MCP，PR1 起的原路径）= 下面这三层；
  - ``source='composio'``（预置目录，托管 MCP endpoint）= **跳过 OAuthClientProvider**，
    改成 httpx2 client 挂**静态 header** ``x-api-key: <composio api key>``（spike 实测：
    纯 URL 不带 header 直接 401 code 906；三种 header 形状任选，取 x-api-key）。
    Composio 那边的 MCP server 是无状态 streamable HTTP，其余全同。

装配（排雷报告 §二实签，custom_mcp 轨）：

    OAuthClientProvider（httpx2.Auth 子类；PKCE + DCR + 刷新全内建）
      → httpx2.AsyncClient(auth=provider, follow_redirects=True, timeout=…)
          🔴 **超时唯一落点**（风险 6）：v1 provider 的 timeout= 参数从未生效且 v2 已删，
          写错层 = 看起来配了实际不生效（#69 复刻）。
      → streamable_http_client(url, http_client=…)   ← 无 auth= 参数，全走 http_client
      → Client(transport)                            ← async CM，list_tools / call_tool

🔴 anyio cancel scope 单 task 纪律（风险 7）：``session()`` 的整个 ``async with`` 链
（httpx2 client → transport → Client）必须活在**同一个 asyncio task** 里 —— 授权后台流
（``run_connect_flow``）整体作为一个 task 被 schedule（``_schedule_bg`` 形状），callback
端点只做「code 塞 rendezvous 唤醒」，绝不跨 task 收尾传输层。

跨重启懒刷新（``_prime``）：SDK ``_initialize`` 从 storage 读回 token 后**不设**
``token_expiry_time``（源码核实）→ 重启后过期 access token 会被当有效直接送出 → 401 →
掉进**交互式**全流程重授权。修法 = 会话开始前用 storage 里的绝对 epoch 预置
``provider.context.token_expiry_time``（提前量 60s，PRD「懒刷新」参考值），让 SDK 自己的
「无效且可刷新 → 先刷新」分支跨重启也成立。只碰 ``OAuthContext`` 的公开 dataclass 字段，
有 canary 单测钉 SDK 内部形状漂移。
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import time
from contextlib import asynccontextmanager
from io import BytesIO
from typing import Any, AsyncIterator, Awaitable, Callable, Optional
from urllib.parse import parse_qs, urlparse

import httpx2
from loguru import logger

from mcp import Client
from mcp.client.auth import (
    OAuthClientProvider,
    OAuthFlowError,
    OAuthRegistrationError,
    OAuthTokenError,
)
from mcp.client.sse import sse_client
from mcp.client.streamable_http import streamable_http_client
from mcp.shared.auth import AuthorizationCodeResult, OAuthClientMetadata
from mcp.shared.exceptions import MCPError

from src.connectors.composio_catalog import is_meta_tool
from src.connectors.gate import ConnectorBusy, connector_gate
from src.connectors.oauth_flow import (
    ConnectorFlowState,
    OAuthCallbackDenied,
    oauth_rendezvous,
)
from src.connectors.registry import (
    ConnectorDef,
    get_connector_def,
    namespace_for,
    resolve_redirect_uri,
)
from src.connectors.token_storage import CredentialTokenStorage

#: 拿不到 config 时的兜底请求超时（秒）。正常路径读 ``CONNECTOR_TIMEOUT_SECONDS``
#: （src/config.py ``connector_timeout_seconds``，默认同为 30）—— 镜像 kos/client.py。
_FALLBACK_TIMEOUT = 30.0

#: 交互式授权里等浏览器回调的上限（秒）——用户要登录 + 点同意，与请求超时不同量级，
#: 独立常量不跟随 CONNECTOR_TIMEOUT_SECONDS。
OAUTH_CALLBACK_TIMEOUT_SECONDS = 300.0

#: 懒刷新提前量（秒）：access token 剩余寿命低于此值即视为过期、走刷新（PRD 参考 60s）。
TOKEN_REFRESH_EARLY_SECONDS = 60.0

#: 非交互 API 请求（sync 等）抢 namespace 闸的等待上限——别被一个挂着等浏览器的授权流吊死。
GATE_WAIT_TIMEOUT_SECONDS = 30.0

#: 工具清单分页拉取的页数上限（防远端游标永动）。
_LIST_TOOLS_MAX_PAGES = 20

#: call_tool 归一结果的字符上限（镜像 routers/web.py ``_DEFAULT_MAX_CHARS`` 截断先例）——
#: 一个 Notion 数据库可以是几万行，无界 payload 是 issue #66 那类病根；截断如实置 truncated。
CALL_RESULT_MAX_CHARS = 50_000

#: Legacy HTTP+SSE 读流超时（秒，匹配 MCP SDK ``sse_client`` 默认值）。
SSE_READ_TIMEOUT_SECONDS = 300.0

#: call_tool 归一化后的多模态图像上限（防单轮 prompt 上下文与 JSON 体积爆炸）。
CALL_RESULT_MAX_IMAGES = 4
CALL_RESULT_MAX_IMAGE_BYTES = 2 * 1024 * 1024
CALL_RESULT_IMAGE_MAX_EDGE = 1280
CALL_RESULT_SINGLE_IMAGE_COMPRESS_THRESHOLD = 512 * 1024


def _configured_timeout() -> float:
    """``CONNECTOR_TIMEOUT_SECONDS``（pydantic）→ 请求超时；不可用/非正 → 兜底 30s。

    函数内 import：顶层 import config 会把 pydantic 的 .env 解析拖进每个 import 者的启动路径
    （kos/client.py 同款理由）。
    """
    try:
        from src.config import config as settings

        value = float(settings.connector_timeout_seconds)
    except Exception:  # noqa: BLE001 — 配置不可用绝不能让 client 构造失败
        return _FALLBACK_TIMEOUT
    return value if value > 0 else _FALLBACK_TIMEOUT


class ConnectorError(Exception):
    """connector 统一 error wrapper（stable code 让 caller / router 决定处置）：

        E_CONNECTOR_UNKNOWN        - 未知 connector id（不在 registry）
        E_CONNECTOR_NOT_CONNECTED  - 无可用授权且当前会话不允许交互（先走 oauth/start）
        E_CONNECTOR_BUSY           - namespace 闸被占（多半是授权流挂着等浏览器）
        E_CONNECTOR_TIMEOUT        - 请求/回调等待超时（message 带实际耗时 + 生效上限，#69 纪律）
        E_CONNECTOR_OAUTH          - OAuth 流失败（注册被拒 / 刷新失败 / 用户拒绝授权）
        E_CONNECTOR_NETWORK        - httpx2 传输层错误（connect / TLS / 断流）
        E_CONNECTOR_PROTOCOL       - MCP 协议层错误（JSON-RPC error / 形状不对）

    🔴 ``E_CONNECTOR_NOT_CONNECTED`` 有**两种形状**：对调用方是同一件事（owner 得去做一步
    配置动作，所以共用一个 wire code），但对**状态机**不是 —— 见 ``ConnectorUnconfigured``。
    """

    def __init__(self, message: str, code: str = "E_CONNECTOR_UNKNOWN_ERROR") -> None:
        super().__init__(message)
        self.code = code


class ConnectorUnconfigured(ConnectorError):
    """**本地就装配不出这次请求**，一个字节都没发出去（code 仍是 ``E_CONNECTOR_NOT_CONNECTED``）。

    当前两个入口（两条轨各一个，都在 ``session()`` 打开传输之前）：

      - **端点没解析出来**：目录条目还没建 session / ``agent_config.db`` 读行抖一下让 registry
        兜底抹空了 direct 端点 / 行里 server_url 被手改空；
      - **Composio BYOK key 缺失**：托管轨要拿 key 拼静态 header，取不到就没法发。

    与另一种形状（远端拒了我们的 token / 刷不动了 —— ``_no_interactive_redirect`` 那条）的
    区别是决定性的：那条**证明**授权没了，落 ``needs_reauth`` 是可行动的正确状态；这条什么
    都没证明，把它落成 ``needs_reauth`` 就是把一条**健康的**连接显示成「需要重新授权」，把
    owner 支去重新授权一个根本没坏的东西（key 缺失那一路更冤：重新授权也修不好，要填的是
    key）。

    🔴 判据做成**类型**而不是第二个 code：wire code / HTTP 映射 / 模型看到的 hint 全都不变
    （那三处的语义「这个 connector 现在用不了，owner 得去设置里做一步动作」对两种形状都对），
    要区分的只有落态那一处。判定单源 ``service.should_mark_needs_reauth``。
    """

    def __init__(self, message: str) -> None:
        super().__init__(message, code="E_CONNECTOR_NOT_CONNECTED")


def _build_sse_httpx_factory(
    http_transport: Any,
    default_timeout: float,
) -> Callable[..., httpx2.AsyncClient]:
    """构造注入测试 ``MockTransport`` 的 ``McpHttpClientFactory``。"""

    def _factory(
        headers: Optional[dict[str, str]] = None,
        timeout: Optional[httpx2.Timeout] = None,
        auth: Optional[httpx2.Auth] = None,
    ) -> httpx2.AsyncClient:
        kwargs: dict[str, Any] = {
            "follow_redirects": True,
            "transport": http_transport,
            "timeout": (
                timeout
                if timeout is not None
                else httpx2.Timeout(default_timeout, read=SSE_READ_TIMEOUT_SECONDS)
            ),
        }
        if headers is not None:
            kwargs["headers"] = headers
        if auth is not None:
            kwargs["auth"] = auth
        return httpx2.AsyncClient(**kwargs)

    return _factory


def _is_image_block(block: Any) -> bool:
    if getattr(block, "type", None) == "image":
        return True
    return hasattr(block, "data") and (
        hasattr(block, "mimeType") or hasattr(block, "mime_type")
    )


def _to_rgb_white_bg(image: Any) -> Any:
    """Flatten alpha/palette modes onto a white RGB canvas for JPEG encoding."""
    from PIL import Image

    if image.mode in ("RGBA", "LA") or (
        image.mode == "P" and "transparency" in image.info
    ):
        rgba = image.convert("RGBA")
        bg = Image.new("RGB", rgba.size, (255, 255, 255))
        bg.paste(rgba, mask=rgba.split()[3])
        return bg
    if image.mode != "RGB":
        return image.convert("RGB")
    return image


def _encode_image_bytes(
    frame: Any,
    raw_mime: str,
    *,
    remaining_bytes: int,
) -> tuple[str, bytes]:
    """Encode normalized PIL frame, preferring PNG/WebP and falling back to JPEG q=85."""
    normalized_mime = (raw_mime or "image/png").split(";", 1)[0].strip().lower()
    if normalized_mime in ("image/jpeg", "image/jpg"):
        buf = BytesIO()
        _to_rgb_white_bg(frame).save(buf, format="JPEG", quality=85, optimize=True)
        return "image/jpeg", buf.getvalue()

    if normalized_mime == "image/webp":
        buf = BytesIO()
        frame.save(buf, format="WEBP", quality=85)
        encoded = buf.getvalue()
        media_type = "image/webp"
    else:
        buf = BytesIO()
        frame.save(buf, format="PNG", optimize=True)
        encoded = buf.getvalue()
        media_type = "image/png"

    if (
        len(encoded) > CALL_RESULT_SINGLE_IMAGE_COMPRESS_THRESHOLD
        or len(encoded) > remaining_bytes
    ):
        jpg_buf = BytesIO()
        _to_rgb_white_bg(frame).save(jpg_buf, format="JPEG", quality=85, optimize=True)
        jpg_bytes = jpg_buf.getvalue()
        if len(jpg_bytes) < len(encoded):
            return "image/jpeg", jpg_bytes
    return media_type, encoded


def _normalize_image_block(
    block: Any,
    *,
    remaining_bytes: int,
) -> Optional[tuple[str, bytes]]:
    """Decode, EXIF-orient, Retina-resize, and encode one MCP ImageContent block.

    Returns ``(media_type, raw_bytes)`` or ``None`` if the image payload is corrupt/unreadable.
    """
    from PIL import Image, ImageOps, UnidentifiedImageError

    raw_data = getattr(block, "data", None)
    if not isinstance(raw_data, str) or not raw_data.strip():
        return None
    raw_mime = (
        getattr(block, "mimeType", None)
        or getattr(block, "mime_type", None)
        or "image/png"
    )
    if not isinstance(raw_mime, str):
        raw_mime = "image/png"

    try:
        decoded = base64.b64decode("".join(raw_data.split()), validate=True)
    except (binascii.Error, ValueError):
        return None
    if not decoded:
        return None

    try:
        with Image.open(BytesIO(decoded)) as img:
            if getattr(img, "is_animated", False):
                img.seek(0)
            img.load()
            frame = img.copy()
        frame = ImageOps.exif_transpose(frame)
        if frame.mode == "P":
            frame = frame.convert("RGBA" if "transparency" in frame.info else "RGB")
        elif frame.mode == "PA":
            frame = frame.convert("RGBA")
        elif frame.mode not in ("RGB", "RGBA", "L", "LA"):
            frame = frame.convert("RGB")
        w, h = frame.size
        if w <= 0 or h <= 0:
            return None
        if max(w, h) > CALL_RESULT_IMAGE_MAX_EDGE:
            scale = CALL_RESULT_IMAGE_MAX_EDGE / float(max(w, h))
            new_w = max(1, int(round(w * scale)))
            new_h = max(1, int(round(h * scale)))
            frame = frame.resize((new_w, new_h), Image.Resampling.LANCZOS)
        return _encode_image_bytes(frame, raw_mime, remaining_bytes=remaining_bytes)
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError, ValueError):
        return None


def _sole_leaf(eg: BaseException) -> Optional[BaseException]:
    """（可嵌套的）ExceptionGroup 只裹着**一个**异常时拆到叶子；多子异常 → None。

    只拆「一个」是有意的：并发多错时挑哪个当代表都是猜，原样抛出让上层看到全貌。

    （``BaseExceptionGroup`` 是 3.11 内建；ruff 按 pyproject 的 ``requires-python=">=3.9"``
    判它未定义 —— 本模块硬依赖 mcp SDK[≥3.10] + 只跑在本机 3.11，故 noqa 而不是改全局。）
    """
    cur: BaseException = eg
    while isinstance(cur, BaseExceptionGroup):  # noqa: F821 — 3.11 内建，见 docstring
        if len(cur.exceptions) != 1:
            return None
        cur = cur.exceptions[0]
    return cur


def _timeout_note(elapsed: float, limit_desc: str) -> str:
    """超时分支的可诊断文案（issue #69）：实际耗时 + 生效上限是多少、来自哪。"""
    return f"timed out after {elapsed:.1f}s ({limit_desc})"


def derive_crud_type(tool: Any) -> str:
    """MCP 工具 annotations → crud_type（PRD：接上 manifest 就有的语义位，零额外建模）。

    映射（annotations 三个 hint 都是三态 ``bool | None``，None = 服务器未声明）：
      - ``read_only_hint`` 显式 True，且 destructive 不为 True → ``read``
      - ``read_only_hint`` 显式 True，但 destructive 也为 True → ``write``
      - ``idempotent_hint`` 显式 True（非只读）→ ``update``
      - 其余（含 destructive、完全未注解）    → ``write``

    🔴 裁决③（0812 review）：``read_only_hint is True`` **不再无条件短路** —— 但只对
    ``destructive_hint`` 这一个组合收紧。原实现里 ``destructive_hint`` 完全不参与判定，
    于是一个同时声明 ``readOnlyHint=true`` 且 ``destructiveHint=true`` 的远端工具会被归成
    read，进而在**天花板恒 'read' 的无人值守场地**（matter 跟进 run、邮件预处理分类）里
    静默可用。这两个 hint 的语义方向真的冲突（一个说「无副作用」、一个说「可能破坏性
    写入」），信谁都不安全 ⇒ 按 ``write`` 走保守面（rank 上 read＜write＜update，且写类
    默认关、无人值守场地按档不注册）。``derive_destructive`` 的单列语义不受影响。

    🔴 ``read_only_hint ∧ idempotent_hint`` **有意不收紧**（0812 owner 拍板撤回）：MCP spec
    对 ``idempotentHint`` 写的是「This property is meaningful only when ``readOnlyHint``
    == false」—— 只读工具上标幂等**不是自相矛盾**，是按 spec 该被忽略的冗余标注，现实
    manifest 里很常见。而按 write 处理的代价是不成比例的：真·只读工具一旦掉成 write，就在
    天花板恒 read 的场地结构性不注册，owner 把 per-tool 档设成 auto **也救不回来**（天花板
    是服务端强制的）；annotations 又不落库 ⇒ 影响面事前查不到、事后难归因 = 静默地把用户
    要的能力拿掉。以后再看到"矛盾注解"四个字想顺手把它收紧回去的，先读这一段。

    🔴 裁决①（spike 2026-08-03 实测证伪原映射）：``destructive_hint=True`` **不再**映射
    ``delete`` —— MCP annotations **没有 delete 语义位**，spec 里 destructiveHint 的语义是
    「可能执行破坏性**更新**」（覆盖式写入的超集，不专指删除）。Notion 把最核心的
    ``notion-update-page`` 标了 destructive，按旧映射推成 delete 会让它结构性不可用，
    而 Notion 清单里根本没有真删除工具。destructive 语义位单独落列
    （``derive_destructive``），供审批卡显示红色「破坏性操作」警告——位不丢，只是不当档位。

    🔴 08-03 owner dogfood 改判：既然本函数**结构上不可能**产出 ``delete``，那个档位就是
    不可达的死特例（还让「连接工具应该都全部可配置」破了个恒灰的口）⇒ ``delete``
    整体退役，不再在 ``CONNECTOR_CRUD_TYPES`` 值域内。未来若有 manifest 以名字/描述明示
    真删除，那是一次**新增**档位的独立决策（连同值域 / 天花板 / 审批语义一起议），不是
    把这个保留位解冻。
    未注解的写类工具**不**按 MCP spec 的 destructive 缺省值收紧 —— 保守面靠 write 类默认关
    + manual 恒审批。
    """
    ann = getattr(tool, "annotations", None)
    if ann is not None:
        read_only = getattr(ann, "read_only_hint", None) is True
        destructive = getattr(ann, "destructive_hint", None) is True
        idempotent = getattr(ann, "idempotent_hint", None) is True
        if read_only:
            # 🔴 只对 destructive 收紧；idempotent 是 spec 说该忽略的冗余标注，见上。
            return "write" if destructive else "read"
        if idempotent:
            return "update"
    return "write"


#: ``managed_local`` 同步时跳过的已弃用 / 非桌面控制工具（例如 CuaDriver deprecated AX 树或录屏转码安装器）。
_MANAGED_LOCAL_SKIPPED_TOOLS: frozenset[str] = frozenset(
    {
        "get_accessibility_tree",
        "install_ffmpeg",
        "replay_trajectory",
    }
)

#: ``managed_local`` 写类工具的安全白名单（fail-closed：不在本白名单且非只读的工具一律标为 ``destructive=True``）。
#: 仅放行有界导航、页面/窗口观察、会话管理与基础起草类 UI 交互；任意 JS 执行（``browser_evaluate`` / ``run_script``）、
#: 文件上传（``browser_file_upload`` / ``browser_set_input_files``）、原生按键提交（``browser_press_key`` / ``press_key`` / ``hotkey``）、
#: 菜单触发、剪贴板写入、进程终止、配置修改与沙箱执行均保持 ``destructive=True``，在无人值守模式下被服务端拦截。
_MANAGED_LOCAL_SAFE_UI_WRITE_TOOLS: frozenset[str] = frozenset(
    {
        # @playwright/mcp bounded navigation & form-drafting primitives
        "browser_navigate",
        "browser_navigate_back",
        "browser_click",
        "browser_hover",
        "browser_drag",
        "browser_type",
        "browser_fill_form",
        "browser_select_option",
        "browser_tabs",
        "browser_resize",
        "browser_wait_for",
        # CuaDriver bounded observation / session / drafting primitives
        "launch_app",
        "click",
        "double_click",
        "right_click",
        "drag",
        "scroll",
        "move_cursor",
        "type_text",
        "set_value",
        "page",
        "browser_prepare",
        "browser_select",
        "browser_pointer",
        "browser_motion_policy",
        "start_session",
        "end_session",
        "run_steps",
        "set_agent_cursor_enabled",
        "set_agent_cursor_motion",
        "set_agent_cursor_theme",
        "set_agent_cursor_badge",
        # agent-desktop bounded UI primitives
        "desktop_snapshot",
        "desktop_screenshot",
        "desktop_list_apps",
        "desktop_list_windows",
        "desktop_list_displays",
        "desktop_list_surfaces",
        "desktop_permissions",
        "desktop_status",
        "desktop_version",
        "desktop_get",
        "desktop_find",
        "desktop_is",
        "desktop_wait",
        "desktop_click",
        "desktop_double_click",
        "desktop_triple_click",
        "desktop_right_click",
        "desktop_mouse_click",
        "desktop_mouse_move",
        "desktop_mouse_wheel",
        "desktop_hover",
        "desktop_drag",
        "desktop_scroll",
        "desktop_scroll_to",
        "desktop_type",
        "desktop_set_value",
        "desktop_select",
        "desktop_check",
        "desktop_uncheck",
        "desktop_toggle",
        "desktop_expand",
        "desktop_collapse",
        "desktop_clear",
        "desktop_launch",
        "desktop_focus",
        "desktop_focus_window",
    }
)


def derive_managed_local_destructive(tool: Any) -> bool:
    """``managed_local`` 运行时工具的白名单破坏性判定（fail-closed）。

    MCP SDK 对非只读工具默认产出 ``destructiveHint=True``；改为严格安全白名单后，
    只读工具与显式白名单内的基础导航/起草类 UI 交互标为 ``False``，其余一切写工具
    （含 ``browser_evaluate``、``browser_file_upload``、``browser_press_key``、
    ``run_script``、``press_key``、``hotkey``、``kill_app``、``desktop_sandbox_*``
    及未来新增未知工具）均默认 ``True``。
    """
    if derive_crud_type(tool) == "read":
        return False
    name = str(getattr(tool, "name", "") or "").strip()
    if not name:
        return True
    return name not in _MANAGED_LOCAL_SAFE_UI_WRITE_TOOLS


def derive_destructive(tool: Any) -> bool:
    """``destructive_hint is True`` → 独立 destructive 标记（裁决①：语义位单独落列）。

    只认显式 True（三态 hint 的 None/False 都算否）——审批卡红警告只对服务器明示的
    破坏性更新亮起，不猜。
    """
    ann = getattr(tool, "annotations", None)
    return ann is not None and getattr(ann, "destructive_hint", None) is True


async def _no_interactive_redirect(_url: str) -> None:
    raise ConnectorError(
        "connector is not authorized (or the access token can no longer be refreshed) — "
        "run POST /api/connector/{id}/oauth/start to (re)authorize",
        code="E_CONNECTOR_NOT_CONNECTED",
    )


async def _no_interactive_callback() -> AuthorizationCodeResult:
    raise ConnectorError(
        "connector is not authorized — run POST /api/connector/{id}/oauth/start",
        code="E_CONNECTOR_NOT_CONNECTED",
    )


class ConnectorClient:
    """一个 connector 的会话工厂（每次操作新开会话；跨调用无长命连接）。

    ``interactive=False``（默认，sync / 未来 tool-call 用）：storage 里没有可用授权时
    **立刻**报 E_CONNECTOR_NOT_CONNECTED，绝不把 API 请求挂在浏览器授权上。
    ``interactive=True`` 配 ``redirect_handler`` / ``callback_handler``（授权后台流用）。
    """

    def __init__(
        self,
        connector_id: str,
        *,
        interactive: bool = False,
        redirect_handler: Optional[Callable[[str], Awaitable[None]]] = None,
        callback_handler: Optional[Callable[[], Awaitable[AuthorizationCodeResult]]] = None,
        timeout_seconds: Optional[float] = None,
        storage: Any = None,
        definition: Optional[ConnectorDef] = None,
    ) -> None:
        # ``definition`` = 已解析好的定义（08-05 WP-12：解析要读 `connector` 行，即一次同步
        # sqlite —— 调用方在 async 上下文里已经用线程池解过一次的，直接传进来，既不在 event
        # loop 上再读一次，也不重复一次 I/O）。None = 自己解析（同步调用方 / 单测）。
        try:
            self.definition: ConnectorDef = (
                definition if definition is not None else get_connector_def(connector_id)
            )
        except KeyError as e:
            raise ConnectorError(str(e), code="E_CONNECTOR_UNKNOWN") from None
        self.connector_id = connector_id
        self.namespace = namespace_for(connector_id)
        self.interactive = interactive
        self._redirect_handler = redirect_handler
        self._callback_handler = callback_handler
        # None = 读 CONNECTOR_TIMEOUT_SECONDS；显式值优先（单测 / 特殊调用方）。
        self.timeout = (
            timeout_seconds if timeout_seconds is not None else _configured_timeout()
        )
        self.storage = storage if storage is not None else CredentialTokenStorage(self.namespace)

    # ── provider 装配 ────────────────────────────────────────────────────────

    def _client_metadata(self) -> OAuthClientMetadata:
        return OAuthClientMetadata(
            client_name=self.definition.client_name,
            redirect_uris=[resolve_redirect_uri()],  # pydantic 会 coerce 成 AnyUrl
            grant_types=["authorization_code", "refresh_token"],
            response_types=["code"],
            # 两家 .well-known 均支持 "none"（public client，PKCE 保护）——不请求 client_secret。
            token_endpoint_auth_method="none",
        )

    def _build_provider(self) -> OAuthClientProvider:
        if self.interactive:
            redirect, callback = self._redirect_handler, self._callback_handler
            if redirect is None or callback is None:
                raise ConnectorError(
                    "interactive session requires redirect_handler + callback_handler",
                    code="E_CONNECTOR_OAUTH",
                )
        else:
            redirect, callback = _no_interactive_redirect, _no_interactive_callback
        return OAuthClientProvider(
            server_url=self.definition.server_url,
            client_metadata=self._client_metadata(),
            storage=self.storage,
            redirect_handler=redirect,
            callback_handler=callback,
        )

    async def _prime(self, provider: OAuthClientProvider) -> None:
        """跨重启懒刷新（模块 docstring）：用 storage 的绝对 epoch 预置 context 到期时间。"""
        getter = getattr(self.storage, "get_tokens_with_expiry", None)
        if getter is None:
            return  # 注入的第三方 storage（如 dry-run in-memory）没有绝对 epoch —— 跳过
        tokens, access_expires_at = await getter()
        if tokens is not None and access_expires_at is not None:
            provider.context.token_expiry_time = (
                float(access_expires_at) - TOKEN_REFRESH_EARLY_SECONDS
            )

    # ── 会话 ─────────────────────────────────────────────────────────────────

    # ── composio 装配（第二种模式：静态 header，无 OAuth provider）─────────────

    @property
    def is_composio(self) -> bool:
        return self.definition.source == "composio"

    async def _composio_headers(self) -> dict[str, str]:
        """托管 MCP endpoint 的静态鉴权头。🔴 key 只到这里为止 —— 不落日志/不进异常文案。

        🔴 ``run_in_threadpool``：取 key = 一次同步 sqlite 读 + Fernet 解密（``external_credential``），
        与直连轨读 token 的 ``token_storage.get_tokens_with_expiry`` 同款纪律 —— 别人持
        ``agent_config.db`` 写锁时不能把 event loop 冻在每一次工具调用上。
        """
        from starlette.concurrency import run_in_threadpool

        from src.connectors.composio import ComposioError, require_api_key

        try:
            return {"x-api-key": await run_in_threadpool(require_api_key)}
        except ComposioError as e:
            # 没配 key 与「没授权」对调用方是同一件事：都得 owner 去配置台做一步动作，故共用
            # 一个 wire code。🔴 但对**状态机**不是同一件事（08-06）：key 缺失是**本地**配置
            # 问题、请求一个字节都没发出去，落 needs_reauth = 把托管轨每一条健康连接都说成
            # 「授权过期/被撤销」，而重新授权还修不好它（要填的是 key）。故抛
            # ConnectorUnconfigured —— 落态点据类型放行（service.should_mark_needs_reauth）。
            raise ConnectorUnconfigured(str(e)) from e

    async def _custom_http_config(self) -> dict[str, Any]:
        """自定义 HTTP connector 的 httpx 客户端参数：有 OAuth token 用 OAuth；
        有静态 headers（或无凭证的本地自定义端点）则直接附带解密后的静态 headers。"""
        from starlette.concurrency import run_in_threadpool

        from src.agent_config.store import get_agent_config_store

        headers, _env = await run_in_threadpool(
            get_agent_config_store().get_connector_custom_secrets,
            self.connector_id,
        )
        # 若该自定义 connector 另走过 OAuth 授权且没有静态 header，复用 OAuth provider；
        # 否则（静态 header 或本地无鉴权 HTTP MCP），直接用静态 headers 连接。
        if not headers:
            getter = getattr(self.storage, "get_tokens_with_expiry", None)
            has_tokens = False
            if getter is not None:
                tokens, _exp = await getter()
                has_tokens = tokens is not None
            if has_tokens or self.interactive:
                provider = self._build_provider()
                await self._prime(provider)
                return {"auth": provider}
        return {"headers": headers} if headers else {}

    async def _stdio_runtime_args(self) -> tuple[dict[str, Any], dict[str, str]]:
        from starlette.concurrency import run_in_threadpool

        from src.agent_config.store import get_agent_config_store

        cmd = self.definition.stdio_command
        if not cmd or not str(cmd.get("command") or "").strip():
            raise ConnectorUnconfigured(
                f"stdio connector {self.connector_id} has no command configured"
            )
        # Wave 7 / Desktop Upgrade — isolated_profile 模式的 browser_use：
        # Desktop 态优先通过目标隔离 loopback CDP WS 连接 Electron 原生 WebContentsView；
        # Web/无头态回落 Python ManagedBrowserManager。
        desktop_cdp_ws_url: Optional[str] = None
        if self.connector_id == "browser_use" and self.definition.source == "managed_local":
            args = [str(a) for a in (cmd.get("args") or [])]
            if "--user-data-dir" in args:
                from src.connectors.desktop_bridge import desktop_browser_bridge

                desktop_cdp_ws_url = await run_in_threadpool(
                    desktop_browser_bridge.probe_cdp_ws_url
                )
                if desktop_cdp_ws_url:
                    cmd = {
                        **cmd,
                        "args": [args[0]] if args else [],
                    }
                else:
                    from src.connectors.managed_browser import managed_browser

                    cdp_url = await managed_browser.ensure_running(headless="--headless" in args)
                    cmd = {
                        **cmd,
                        "args": [args[0], f"--cdp-endpoint={cdp_url}"]
                        if args
                        else [f"--cdp-endpoint={cdp_url}"],
                    }
        _headers, env = await run_in_threadpool(
            get_agent_config_store().get_connector_custom_secrets,
            self.connector_id,
        )
        if desktop_cdp_ws_url:
            env = {**(env or {}), "PLAYWRIGHT_MCP_CDP_ENDPOINT": desktop_cdp_ws_url}
        return cmd, env

    @asynccontextmanager
    async def session(self, *, http_transport: Any = None) -> AsyncIterator[Client]:
        """打开一个 MCP 会话（namespace 闸内；错误统一转 ConnectorError 且带耗时）。

        ``http_transport`` 仅供单测 / dry-run 注入 ``httpx2.MockTransport``。
        """
        gate_timeout = None if self.interactive else GATE_WAIT_TIMEOUT_SECONDS
        started = time.monotonic()
        try:
            try:
                async with connector_gate.hold(self.namespace, timeout=gate_timeout):
                    if not self.definition.server_url:
                        # composio 目录条目还没建 session（或行被手改空、或 registry 兜底抹空了
                        # direct 端点）：拿空 URL 发请求是静默失败，显式拒并把 owner 指到
                        # 「先连接」那一步。🔴 类型是 ConnectorUnconfigured 不是裸
                        # ConnectorError —— 这里没发出任何请求，落 needs_reauth 是误标。
                        raise ConnectorUnconfigured(
                            f"connector {self.connector_id} has no endpoint yet — connect it "
                            "first (Connectors console → External connections)"
                        )
                    if self.is_composio:
                        client_kwargs: dict[str, Any] = {"headers": await self._composio_headers()}
                    elif self.definition.is_custom:
                        client_kwargs = await self._custom_http_config()
                    else:
                        provider = self._build_provider()
                        await self._prime(provider)
                        client_kwargs = {"auth": provider}
                    if self.definition.transport == "sse":
                        sse_kwargs: dict[str, Any] = {
                            "headers": client_kwargs.get("headers"),
                            "timeout": self.timeout,
                            "sse_read_timeout": SSE_READ_TIMEOUT_SECONDS,
                            "auth": client_kwargs.get("auth"),
                        }
                        if http_transport is not None:
                            sse_kwargs["httpx_client_factory"] = _build_sse_httpx_factory(
                                http_transport, self.timeout
                            )
                        transport = sse_client(self.definition.server_url, **sse_kwargs)
                        async with Client(transport) as client:
                            yield client
                    elif self.definition.transport == "streamable_http":
                        async with httpx2.AsyncClient(
                            follow_redirects=True,
                            timeout=httpx2.Timeout(self.timeout),
                            transport=http_transport,
                            **client_kwargs,
                        ) as http:
                            transport = streamable_http_client(
                                self.definition.server_url, http_client=http
                            )
                            async with Client(transport) as client:
                                yield client
                    else:
                        raise ConnectorError(
                            f"connector {self.connector_id} has unsupported transport "
                            f"{self.definition.transport!r}",
                            code="E_CONNECTOR_PROTOCOL",
                        )
            except BaseExceptionGroup as eg:  # noqa: F821 — 3.11 内建，见 _sole_leaf
                # 🔴 会话内部是 anyio TaskGroup（streamable_http），它把**单个**异常也裹成
                # ExceptionGroup —— 下面那串 `except ConnectorError / httpx / MCPError` 一条
                # 都匹配不上，异常会以 ExceptionGroup 形态原样逃出去。后果不是「日志难看」：
                # invoke/sync 侧靠 `except ConnectorError` + code 判定落 needs_reauth，裹一层
                # 就永不触发 —— 刷新失败（授权被撤销）这条**最主要**的失效路径正好在
                # TaskGroup 里（provider 的 redirect_handler 抛 E_CONNECTOR_NOT_CONNECTED）。
                # 故先拆包：只裹一个异常时拆到叶子重抛，让下面同一套映射照常认领；真·多子
                # 异常（并发多错）拆不动，原样抛出不猜。
                leaf = _sole_leaf(eg)
                if leaf is None:
                    raise
                raise leaf from eg
        except (ConnectorError, ConnectorBusy):
            raise
        except httpx2.TimeoutException as e:
            note = _timeout_note(
                time.monotonic() - started,
                f"CONNECTOR_TIMEOUT_SECONDS={self.timeout:g}",
            )
            raise ConnectorError(
                f"connector {self.connector_id} request {note}; the remote MCP server is "
                "reachable-but-slow or hung — retry, or raise CONNECTOR_TIMEOUT_SECONDS",
                code="E_CONNECTOR_TIMEOUT",
            ) from e
        except OAuthCallbackDenied as e:
            raise ConnectorError(
                f"connector {self.connector_id}: {e}", code="E_CONNECTOR_OAUTH"
            ) from e
        except (OAuthFlowError, OAuthRegistrationError, OAuthTokenError) as e:
            raise ConnectorError(
                f"connector {self.connector_id} OAuth flow failed after "
                f"{time.monotonic() - started:.1f}s: {e}",
                code="E_CONNECTOR_OAUTH",
            ) from e
        except httpx2.HTTPError as e:
            raise ConnectorError(
                f"connector {self.connector_id} network error after "
                f"{time.monotonic() - started:.1f}s: {e}",
                code="E_CONNECTOR_NETWORK",
            ) from e
        except MCPError as e:
            raise ConnectorError(
                f"connector {self.connector_id} MCP protocol error: {e}",
                code="E_CONNECTOR_PROTOCOL",
            ) from e

    def _normalize_tools(self, raw_tools: list[Any]) -> list[dict[str, Any]]:
        tools: list[dict[str, Any]] = []
        is_managed_local = self.definition.source == "managed_local"
        for t in raw_tools:
            if self.is_composio and is_meta_tool(t.name):
                logger.debug(
                    "[connector] {} skipped composio meta tool {}",
                    self.connector_id,
                    t.name,
                )
                continue
            if is_managed_local and t.name in _MANAGED_LOCAL_SKIPPED_TOOLS:
                logger.debug(
                    "[connector] {} skipped deprecated managed_local tool {}",
                    self.connector_id,
                    t.name,
                )
                continue
            tools.append(
                {
                    "name": t.name,
                    "description": t.description or "",
                    "input_schema": t.input_schema,
                    "output_schema": t.output_schema,
                    "crud_type": derive_crud_type(t),
                    "destructive": (
                        derive_managed_local_destructive(t)
                        if is_managed_local
                        else derive_destructive(t)
                    ),
                }
            )
        return tools

    @staticmethod
    def _format_call_result(result: Any) -> dict[str, Any]:
        parts: list[str] = []
        images: list[dict[str, str]] = []
        total_image_bytes = 0
        omitted_images = 0
        cap_reached = False

        for block in getattr(result, "content", None) or []:
            if _is_image_block(block):
                if cap_reached or len(images) >= CALL_RESULT_MAX_IMAGES:
                    cap_reached = True
                    omitted_images += 1
                    continue
                remaining = CALL_RESULT_MAX_IMAGE_BYTES - total_image_bytes
                if remaining <= 0:
                    cap_reached = True
                    omitted_images += 1
                    continue
                normalized = _normalize_image_block(block, remaining_bytes=remaining)
                if normalized is None:
                    parts.append("[invalid image omitted]")
                    continue
                media_type, encoded = normalized
                if total_image_bytes + len(encoded) > CALL_RESULT_MAX_IMAGE_BYTES:
                    cap_reached = True
                    omitted_images += 1
                    continue
                total_image_bytes += len(encoded)
                images.append(
                    {
                        "media_type": media_type,
                        "data": base64.b64encode(encoded).decode("ascii"),
                    }
                )
                continue
            text = getattr(block, "text", None)
            if isinstance(text, str) and text:
                parts.append(text)

        content = "\n".join(parts)
        structured = getattr(result, "structured_content", None)
        if not content and structured is not None:
            try:
                import json as _json

                content = _json.dumps(structured, ensure_ascii=False, default=str)
            except (TypeError, ValueError):
                content = str(structured)

        text_truncated = len(content) > CALL_RESULT_MAX_CHARS
        if text_truncated:
            content = content[:CALL_RESULT_MAX_CHARS]

        if omitted_images > 0:
            cap_note = f"[omitted {omitted_images} extra images: payload cap reached]"
            if content:
                sep = "\n"
                if len(content) + len(sep) + len(cap_note) > CALL_RESULT_MAX_CHARS:
                    keep = max(0, CALL_RESULT_MAX_CHARS - len(sep) - len(cap_note))
                    content = (content[:keep] + sep + cap_note)[:CALL_RESULT_MAX_CHARS]
                else:
                    content = f"{content}{sep}{cap_note}"
            else:
                content = cap_note[:CALL_RESULT_MAX_CHARS]

        return {
            "content": content,
            "images": images,
            "is_error": bool(getattr(result, "is_error", False)),
            "truncated": text_truncated or (omitted_images > 0),
        }

    async def list_tools_manifest(self, *, http_transport: Any = None) -> list[dict[str, Any]]:
        """拉全量工具清单 → 归一成入库形状（name/description/schema×2/crud_type）。

        🔴 **原则上不过滤**：远端有什么就入什么（清单完整），启用与否交给 owner 的 per-tool
        开关。**唯一例外**（08-05 WP-12）= composio 轨的 ``COMPOSIO_*`` meta 工具
        （``COMPOSIO_SEARCH_TOOLS`` / ``COMPOSIO_MULTI_EXECUTE_TOOL`` /
        ``COMPOSIO_GET_TOOL_SCHEMAS``）：spike 实测它们**删不掉**（配了 preload + 白名单 +
        manage_connections=false 仍在 tools/list 里），而它们的「搜索 → 执行」发生在
        Composio 的语义里，会**绕开** per-tool 档位、审批卡与围栏 —— 让它们入库就等于给了
        模型一个不受本仓授权体系管的万能工具。故在同步入口就滤掉（`custom_mcp` 轨不滤：
        那边一个恰好叫 COMPOSIO_ 开头的远端工具就是个普通工具）。
        """
        if self.definition.transport == "stdio":
            from src.connectors.stdio_pool import stdio_pool

            gate_timeout = None if self.interactive else GATE_WAIT_TIMEOUT_SECONDS
            idle_ttl = 600.0 if self.definition.source == "managed_local" else None
            async with connector_gate.hold(self.namespace, timeout=gate_timeout):
                cmd, env = await self._stdio_runtime_args()
                raw_tools = await stdio_pool.list_tools(
                    self.connector_id,
                    cmd=cmd,
                    env=env,
                    timeout_seconds=self.timeout,
                    idle_ttl_seconds=idle_ttl,
                )
            return self._normalize_tools(raw_tools)

        raw_tools_http: list[Any] = []
        async with self.session(http_transport=http_transport) as client:
            cursor: Optional[str] = None
            for _ in range(_LIST_TOOLS_MAX_PAGES):
                result = await client.list_tools(cursor=cursor)
                raw_tools_http.extend(result.tools)
                cursor = result.next_cursor
                if not cursor:
                    break
        return self._normalize_tools(raw_tools_http)

    @staticmethod
    def _append_managed_local_scope_meta(
        formatted: dict[str, Any], result: Any
    ) -> dict[str, Any]:
        """当 ``managed_local`` 工具同时返回文本块与 ``structured_content`` 时，保留紧凑作用域元数据。

        避免 ``_format_call_result`` 丢弃 ``structured_content`` 里的 ``tab.url`` / ``snapshot_id`` /
        ``target_id`` / ``bundle_id`` 导致上游 gateway 作用域守卫看不见真实地址或窗口句柄。
        """
        structured = getattr(result, "structured_content", None)
        if not isinstance(structured, dict):
            return formatted
        content = str(formatted.get("content") or "")
        if not content:
            return formatted

        extras: list[str] = []
        active_url: Optional[str] = None
        for key in ("url", "current_url", "page_url"):
            val = structured.get(key)
            if isinstance(val, str) and val.strip():
                active_url = val.strip()
                break
        if active_url is None:
            for container_key in ("tab", "active_tab", "page", "browser", "window", "target"):
                sub = structured.get(container_key)
                if isinstance(sub, dict):
                    val = sub.get("url") or sub.get("current_url")
                    if isinstance(val, str) and val.strip():
                        active_url = val.strip()
                        break
        if active_url and active_url not in content:
            extras.append(f"Active URL: {active_url}")

        meta: dict[str, Any] = {}
        for k in (
            "pid",
            "window_id",
            "bundle_id",
            "app_name",
            "snapshot_id",
            "capture_id",
            "target_id",
            "tab_id",
        ):
            v = structured.get(k)
            if v is not None and isinstance(v, (int, str, bool)):
                meta[k] = v
        if meta and any(
            k in meta and str(meta[k]) not in content
            for k in ("bundle_id", "snapshot_id", "capture_id", "target_id", "tab_id")
        ):
            import json as _json

            extras.append(
                "[cua_scope_meta] " + _json.dumps(meta, ensure_ascii=False, separators=(",", ":"))
            )

        if not extras:
            return formatted
        trailer = "\n" + "\n".join(extras)
        if len(content) + len(trailer) <= CALL_RESULT_MAX_CHARS:
            formatted = dict(formatted)
            formatted["content"] = content + trailer
        else:
            keep = max(0, CALL_RESULT_MAX_CHARS - len(trailer))
            formatted = dict(formatted)
            formatted["content"] = (content[:keep] + trailer)[:CALL_RESULT_MAX_CHARS]
            formatted["truncated"] = True
        return formatted

    async def call_tool(
        self,
        tool_name: str,
        arguments: Optional[dict[str, Any]] = None,
        *,
        http_transport: Any = None,
    ) -> dict[str, Any]:
        """调一个远端工具 → 归一成有界结果（PR2 invoke 端点的执行面）。

        归一（payload 无界是 issue #66 那类病根，出 client 前就截）：
          - ``content``：文本 content block 拼接；无文本块但有 ``structured_content`` 时
            JSON 序列化它（模型仍能读到结构化结果）。
          - 截断上限 ``CALL_RESULT_MAX_CHARS``（镜像 web_fetch ``_DEFAULT_MAX_CHARS`` 先例），
            截断时 ``truncated=True`` 如实告知。
          - ``is_error``：远端 tool-error 位原样透传（caller/模型自行读文案自纠）。
        围栏（UNTRUSTED_MCP_TOOL）在 TS gateway 侧套 —— 本层只管界。
        """
        if self.definition.transport == "stdio":
            from src.connectors.stdio_pool import stdio_pool

            gate_timeout = None if self.interactive else GATE_WAIT_TIMEOUT_SECONDS
            idle_ttl = 600.0 if self.definition.source == "managed_local" else None
            async with connector_gate.hold(self.namespace, timeout=gate_timeout):
                cmd, env = await self._stdio_runtime_args()
                result = await stdio_pool.call_tool(
                    self.connector_id,
                    tool_name,
                    arguments or {},
                    cmd=cmd,
                    env=env,
                    timeout_seconds=self.timeout,
                    idle_ttl_seconds=idle_ttl,
                )
            formatted = self._format_call_result(result)
            if self.definition.source == "managed_local":
                formatted = self._append_managed_local_scope_meta(formatted, result)
            return formatted

        async with self.session(http_transport=http_transport) as client:
            result = await client.call_tool(tool_name, arguments or {})
        return self._format_call_result(result)


# ---------------------------------------------------------------------------
# 授权后台流（start 端点 schedule 的那个「单 task 全生命周期」协程）
# ---------------------------------------------------------------------------


def _extract_state(authorization_url: str) -> Optional[str]:
    qs = parse_qs(urlparse(authorization_url).query)
    values = qs.get("state") or []
    return values[0] if values else None


async def run_connect_flow(flow: ConnectorFlowState, *, client: Optional[ConnectorClient] = None) -> None:
    """整条授权流：起会话（触发 OAuth）→ 列工具 → 双表落库 → 状态回写。

    🔴 整个协程作为**一个** asyncio task 被 schedule（router ``_schedule_bg``）——
    transport / Client 的 anyio cancel scope 全程同 task（风险 7）。
    异常不外抛：终态落 ``flow`` + connector 行（后台 task 没有 caller 可收）。
    """
    from starlette.concurrency import run_in_threadpool

    from src.agent_config.store import get_agent_config_store

    connector_id = flow.connector_id
    store = get_agent_config_store()

    async def redirect_handler(url: str) -> None:
        state = _extract_state(url)
        if not state:
            raise ConnectorError(
                "authorization URL carries no state parameter", code="E_CONNECTOR_OAUTH"
            )
        oauth_rendezvous.register(state)
        flow.state_param = state
        flow.auth_url = url
        flow.status = "authorizing"
        flow.auth_url_ready.set()

    async def callback_handler() -> AuthorizationCodeResult:
        assert flow.state_param is not None
        try:
            return await oauth_rendezvous.wait(
                flow.state_param, timeout=OAUTH_CALLBACK_TIMEOUT_SECONDS
            )
        except asyncio.TimeoutError:
            raise ConnectorError(
                _timeout_note(
                    OAUTH_CALLBACK_TIMEOUT_SECONDS,
                    "browser authorization was never completed",
                ),
                code="E_CONNECTOR_TIMEOUT",
            ) from None

    if client is not None:
        cc = client
    else:
        # 🔴 to_thread：08-05 WP-12 起 `get_connector_def` 要读 `connector` 行 = 一次同步
        # sqlite，别在 event loop 上做（本流是 loop 上的后台 task）。解出来的 def 直接传给
        # client，顺带省掉一次重复读。
        cc = ConnectorClient(
            connector_id,
            interactive=True,
            redirect_handler=redirect_handler,
            callback_handler=callback_handler,
            definition=await run_in_threadpool(get_connector_def, connector_id),
        )

    try:
        definition = cc.definition
        await run_in_threadpool(
            store.upsert_connector,
            connector_id,
            server_url=definition.server_url,
            display_name=definition.display_name,
            transport=definition.transport,
        )
        await run_in_threadpool(store.update_connector_state, connector_id, status="authorizing")

        tools = await cc.list_tools_manifest()
        stats = await run_in_threadpool(store.sync_connector_tools, connector_id, tools)

        scopes = await _granted_scopes(cc)
        await run_in_threadpool(
            store.update_connector_state,
            connector_id,
            status="connected",
            last_error=None,
            scopes=scopes,
            last_synced_at=int(time.time()),
        )
        flow.tool_count = len(tools)
        flow.status = "connected"
        logger.info(
            "[connector] {} connected: {} tools synced ({})", connector_id, len(tools), stats
        )
    except BaseException as e:
        # CancelledError（被新流替换）也走这里收尾状态，然后 re-raise 让取消语义完整。
        message = f"{type(e).__name__}: {e}"[:500]
        flow.status = "error"
        flow.error = message
        try:
            await run_in_threadpool(
                store.update_connector_state, connector_id, status="error", last_error=message
            )
        except Exception:  # noqa: BLE001 — 状态回写失败不掩盖原始异常
            logger.warning("[connector] failed to persist error state for {}", connector_id)
        if not isinstance(e, Exception):
            raise  # CancelledError / SystemExit —— 状态已落，取消语义原样传播
        logger.warning("[connector] {} connect flow failed: {}", connector_id, message)
    finally:
        # 失败在 URL 产出之前 → 让 start 端点的等待立刻返回（携 error）。
        flow.auth_url_ready.set()
        oauth_rendezvous.discard(flow.state_param)


async def _granted_scopes(cc: ConnectorClient) -> Optional[list[str]]:
    """连接后从 tokens 行的明文 metadata 读授权 scope（坑 1.5：授权范围透明展示）。"""
    try:
        from src.agent_config.credentials import peek_credential
        from src.connectors.token_storage import KEY_TOKENS

        from starlette.concurrency import run_in_threadpool

        meta = await run_in_threadpool(peek_credential, cc.namespace, KEY_TOKENS)
        if meta is None:
            return None
        scope = meta.metadata.get("scope")
        if isinstance(scope, str) and scope:
            return scope.split()
    except Exception:  # noqa: BLE001 — scope 展示是 best-effort，不阻断连接
        logger.debug("[connector] scope readback failed for {}", cc.namespace)
    return None
