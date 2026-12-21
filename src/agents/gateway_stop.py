"""向 Gateway 发「停下这一轮」（阶段 3 契约 4.7）。

凭任务号和这一轮的领取令牌停：令牌对不上时 Gateway 回 ``{stopped: false}``，不会误停
同一任务号的别的请求。调用方有三处：取消执行中的派发、取消执行中的跟进（serve-api），
启动扫尾对孤儿（worker，经线程池调，不阻塞事件循环）。

尽力而为：Gateway 不在、超时、回包不对都只记一条 warning 并返回 False，取消和扫尾本身
不依赖它。日志只写任务号和错误类型，不写领取令牌。
"""

from __future__ import annotations

import os
from typing import TYPE_CHECKING, Any

import httpx
from loguru import logger

if TYPE_CHECKING:
    from src.sync.async_jobs import AsyncJobRepository

# gateway 回环端口：同形抄 run_worker._gateway_port / ai_gateway_proxy._resolve_gateway_port。
_DEFAULT_AI_GATEWAY_PORT = 8300
STOP_TIMEOUT_SEC = 5.0


def _gateway_port() -> int:
    raw = os.environ.get("MAILAGENT_AI_GATEWAY_PORT")
    if raw is None:
        return _DEFAULT_AI_GATEWAY_PORT
    try:
        n = int(raw)
    except (TypeError, ValueError):
        return _DEFAULT_AI_GATEWAY_PORT
    return n if n > 0 else _DEFAULT_AI_GATEWAY_PORT


def post_agent_run_stop(job_id: int, claim_token: str) -> bool:
    """POST 回环 ``/api/ai/agent-run/stop``。返回 Gateway 是否说停住了；任何失败返回 False。"""
    url = f"http://127.0.0.1:{_gateway_port()}/api/ai/agent-run/stop"
    try:
        resp = httpx.post(
            url,
            json={"jobId": int(job_id), "claimToken": claim_token},
            timeout=STOP_TIMEOUT_SEC,
        )
    except Exception as exc:  # noqa: BLE001 — 尽力而为，停不住由收尾路径兜底
        logger.warning(
            f"[gateway-stop] agent-run/stop failed job_id={job_id}: {type(exc).__name__}"
        )
        return False
    if resp.status_code != 200:
        logger.warning(
            f"[gateway-stop] agent-run/stop job_id={job_id} status={resp.status_code}"
        )
        return False
    try:
        body = resp.json()
    except ValueError:
        logger.warning(f"[gateway-stop] agent-run/stop job_id={job_id} bad response")
        return False
    return isinstance(body, dict) and body.get("stopped") is True


def stop_job_round(jobs: "AsyncJobRepository", job_id: Any) -> bool:
    """读这一轮的领取令牌再发停止。没有任务号、令牌还没写入（还没发给 Gateway）时什么都不做。"""
    if not isinstance(job_id, int) or isinstance(job_id, bool):
        return False
    try:
        claim_token = jobs.get_claim_token(job_id)
    except Exception as exc:  # noqa: BLE001 — 同上，停止失败不影响取消
        logger.warning(
            f"[gateway-stop] read claim token failed job_id={job_id}: {type(exc).__name__}"
        )
        return False
    if not claim_token:
        return False
    return post_agent_run_stop(job_id, claim_token)
