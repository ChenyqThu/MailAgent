"""/api/email/search 的 hybrid 模式不得违反用户写明的排序和条件。"""

from __future__ import annotations

import asyncio
import threading
import time

import httpx
import pytest
from fastapi.testclient import TestClient

from src.api.app import app
from src.api.auth import verify_cf_access
from src.api.deps import get_repository
from src.api.routers import email as email_router
from tests.api.search_mailbox import Mailbox


class _Semantic:
    """把给定编号按顺序当作语义命中返回。"""

    def __init__(self, ids: list[int]) -> None:
        self.ids = ids

    def search_emails(self, _query: str, *, limit: int) -> list[tuple[int, float]]:
        return [(iid, 0.9 - i / 100) for i, iid in enumerate(self.ids)][:limit]


@pytest.fixture
def box(tmp_path):
    box = Mailbox(tmp_path)
    app.dependency_overrides[verify_cf_access] = lambda: "test"
    app.dependency_overrides[get_repository] = lambda: box.repo
    yield box
    app.dependency_overrides.clear()


def _search(monkeypatch, semantic_ids: list[int], query: str) -> list[int]:
    monkeypatch.setattr(
        email_router,
        "_probe_email_semantic",
        lambda _repo: (
            _Semantic(semantic_ids),
            {"available": True, "model": "fake", "indexed_emails": 9},
        ),
    )
    r = TestClient(app).get(
        "/api/email/search", params={"q": query, "search_mode": "hybrid"}
    )
    assert r.status_code == 200
    data = r.json()["data"]
    assert data["search_mode"] == "hybrid"
    return [item["internal_id"] for item in data["items"]]


@pytest.mark.parametrize(
    ("sort", "expected"), [("date", [3, 4, 2, 1]), ("oldest", [1, 2, 4, 3])]
)
def test_explicit_date_sort_survives_semantic_merge(box, monkeypatch, sort, expected):
    box.add(1, "评审安排", date="2026-09-01T00:00:00Z")
    box.add(2, "评审纪要", date="2026-10-01T00:00:00Z")
    box.add(3, "评审结论", date="2026-12-01T00:00:00Z")
    box.add(4, "方案讨论", date="2026-11-01T00:00:00Z")
    assert _search(monkeypatch, [4, 1], f"评审 sort:{sort}") == expected


@pytest.mark.parametrize(
    "query",
    [
        "评审 -omada",
        "评审 -报价",
        "评审 -from:vendor",
        "评审 from:nora OR from:lee",
        "评审 has:attachment",
        "评审 after:2026-10-01",
        "评审 subject~:讨论",
        "评审 to~:alice",
    ],
)
def test_semantic_candidates_obey_every_condition(box, monkeypatch, query):
    box.add(1, "评审讨论", to="alice@example.com", attachments=[("a.txt", "附件")])
    # 语义命中，但违反上面每一条条件，也不含「评审」。
    box.add(
        2, "omada 报价", "omada 报价单", sender="vendor@example.com",
        date="2026-01-01T00:00:00Z",
    )
    assert _search(monkeypatch, [2, 1], query) == [1]


def test_slow_search_does_not_block_other_requests(box, monkeypatch):
    """慢搜索占着工作线程时，事件循环照常处理别的请求（验收 S5）。"""

    async def run() -> float:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            slow = asyncio.create_task(client.get("/api/email/search", params={"q": "评审"}))
            await asyncio.to_thread(started.wait, 5)
            t0 = time.perf_counter()
            r = await client.get("/api/email/search", params={"q": ""})
            elapsed = time.perf_counter() - t0
            assert r.status_code == 200
            assert not slow.done()
            release.set()
            assert (await slow).status_code == 200
            return elapsed

    started, release = threading.Event(), threading.Event()
    original = box.repo.search_email_bodies_with_meta

    def slow_search(*args, **kwargs):
        started.set()
        release.wait(5)
        return original(*args, **kwargs)

    monkeypatch.setattr(box.repo, "search_email_bodies_with_meta", slow_search)
    assert asyncio.run(run()) < 1.0
