"""Gateway 探测函数：404、连接失败或超时、其他失败三种结果分得开（契约 5.2，S4）。"""

from __future__ import annotations

import httpx
import pytest

from src.decisions.gateway_probe import ApprovalProbe, probe_pending_approval


def _transport(respond):
    seen: list[httpx.Request] = []

    def handle(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return respond(request)

    return httpx.MockTransport(handle), seen


def _raise(exc: Exception):
    def respond(_request):
        raise exc

    return respond


def test_probe_targets_loopback_on_resolved_port(monkeypatch):
    monkeypatch.setenv("MAILAGENT_AI_GATEWAY_PORT", "8399")
    transport, seen = _transport(lambda _r: httpx.Response(404, json={"pending": False}))

    probe_pending_approval(88, transport=transport)

    assert len(seen) == 1
    url = seen[0].url
    assert (seen[0].method, url.scheme, url.host, url.port, url.path) == (
        "GET",
        "http",
        "127.0.0.1",
        8399,
        "/api/ai/approval/pending",
    )
    assert url.params["sessionId"] == "88"


def test_404_is_gone():
    transport, _ = _transport(lambda _r: httpx.Response(404, json={"pending": False}))

    assert probe_pending_approval(1, transport=transport) == ApprovalProbe("gone")


@pytest.mark.parametrize(
    "exc",
    [
        httpx.ConnectError("refused"),
        httpx.ConnectTimeout("connect timeout"),
        httpx.ReadTimeout("read timeout"),
        httpx.RemoteProtocolError("server disconnected"),
    ],
)
def test_transport_failures_are_unreachable_not_gone(exc):
    transport, _ = _transport(_raise(exc))

    result = probe_pending_approval(1, transport=transport)

    assert result.outcome == "unreachable"
    assert result.outcome != "gone"


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(500, json={"error": "boom"}),
        httpx.Response(400, json={"error": "E_INVALID_ARG"}),
        httpx.Response(200, text="<html>"),
        httpx.Response(200, json={"pending": False}),
        httpx.Response(200, json={"pending": "yes", "approvalId": "a", "toolName": "t"}),
        httpx.Response(200, json={"pending": True, "approvalId": 1, "toolName": "t"}),
        httpx.Response(200, json={"pending": True, "approvalId": "a"}),
    ],
)
def test_other_answers_are_failed(response):
    transport, _ = _transport(lambda _r: response)

    assert probe_pending_approval(1, transport=transport) == ApprovalProbe("failed")


def test_hit_keeps_only_what_the_read_model_compares():
    transport, _ = _transport(
        lambda _r: httpx.Response(
            200,
            json={
                "pending": True,
                "approvalId": "appr-secret",
                "toolName": "email_send",
                "inputPreview": "发给 alice",
                "input": {"to": ["alice@example.com"]},
                "resumeToken": "should-never-leave",
                "jobId": 12,
                "destructive": True,
            },
        )
    )

    result = probe_pending_approval(1, transport=transport)

    assert result == ApprovalProbe(
        "hit", approval_id="appr-secret", tool_name="email_send", destructive=True, job_id=12
    )
    # 误把整个结果写进日志也不会带出 approvalId。
    assert "appr-secret" not in repr(result)


def test_hit_with_non_boolean_destructive_and_non_numeric_job_id():
    transport, _ = _transport(
        lambda _r: httpx.Response(
            200,
            json={
                "pending": True,
                "approvalId": "a",
                "toolName": "t",
                "destructive": "yes",
                "jobId": True,
            },
        )
    )

    result = probe_pending_approval(1, transport=transport)

    assert (result.outcome, result.destructive, result.job_id) == ("hit", None, None)

