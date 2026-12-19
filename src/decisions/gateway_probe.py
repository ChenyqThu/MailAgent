"""向本机 AI Gateway 只读探测某个会话是否还有活的待批准动作（契约 5.2 第 3 步）。

不复用 ``GatewayClient.approval_pending``：它把 404 和传输失败都归成 ``None``，分不出
「Gateway 确认没有这次审批」和「不知道」（契约 S4）。这里把四种结果分开：

- ``hit``：200 且 ``pending is True``、``approvalId`` 与 ``toolName`` 是字符串；
- ``gone``：404，Gateway 的 fail-closed 真值；
- ``unreachable``：连接失败、超时或连接中途断开；
- ``failed``：其他状态码，或 200 但返回体不合格。

🔴 返回体里的 ``approvalId`` 只留在 ``ApprovalProbe`` 里供调用方比对，不写日志、不进异常信息；
``input``、``inputPreview`` 等字段一概不读。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal, Optional

import httpx

from src.im.gateway_client import resolve_gateway_port

PROBE_TIMEOUT = httpx.Timeout(2.0, connect=0.5)

ProbeOutcome = Literal["hit", "gone", "unreachable", "failed"]


@dataclass(frozen=True)
class ApprovalProbe:
    outcome: ProbeOutcome
    # repr=False：误把整个对象写进日志也不会带出 approvalId。
    approval_id: Optional[str] = field(default=None, repr=False)
    tool_name: Optional[str] = None
    destructive: Optional[bool] = None
    job_id: Optional[float] = None


def probe_pending_approval(
    session_id: int, *, transport: Optional[httpx.BaseTransport] = None
) -> ApprovalProbe:
    url = f"http://127.0.0.1:{resolve_gateway_port()}/api/ai/approval/pending"
    try:
        # trust_env=False：不读 HTTP(S)_PROXY / ALL_PROXY，探测只连 127.0.0.1，不经系统代理。
        with httpx.Client(transport=transport, timeout=PROBE_TIMEOUT, trust_env=False) as client:
            resp = client.get(url, params={"sessionId": int(session_id)})
    except httpx.TransportError:
        return ApprovalProbe("unreachable")
    except httpx.HTTPError:
        return ApprovalProbe("failed")
    if resp.status_code == 404:
        return ApprovalProbe("gone")
    if resp.status_code != 200:
        return ApprovalProbe("failed")
    try:
        data = resp.json()
    except ValueError:
        return ApprovalProbe("failed")
    if not isinstance(data, dict) or data.get("pending") is not True:
        return ApprovalProbe("failed")
    approval_id = data.get("approvalId")
    tool_name = data.get("toolName")
    if not isinstance(approval_id, str) or not isinstance(tool_name, str):
        return ApprovalProbe("failed")
    destructive = data.get("destructive")
    job_id = data.get("jobId")
    return ApprovalProbe(
        "hit",
        approval_id=approval_id,
        tool_name=tool_name,
        destructive=destructive if isinstance(destructive, bool) else None,
        job_id=job_id if isinstance(job_id, (int, float)) and not isinstance(job_id, bool) else None,
    )
