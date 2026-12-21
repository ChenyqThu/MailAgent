"""收尾提议测试共用的流程：用真实的服务层走「派发 → 交付 → 采纳」，时间由假时钟给。

候选条件依赖采纳这一步真实写下的东西（结算事件的操作者和来源、同一个事务里各条事件的
时刻），所以这里不直接写表。数据全部虚构。
"""

from __future__ import annotations

import itertools
import sqlite3
from datetime import datetime
from pathlib import Path
from typing import Any, Optional
from zoneinfo import ZoneInfo

from src.mail.sync_store import SyncStore
from src.matters.closure import answer_item_closures, closure_candidates
from src.matters.repository import MatterRepository
from src.matters.run_service import MatterRunService
from src.matters.service import Actor
from src.proactive.settings import save_proactive_settings

LA = ZoneInfo("America/Los_Angeles")
HOUR_MS = 3_600_000
DAY_MS = 86_400_000

#: 关闭不该动到的四张表：任务、派发、延迟发送、通知中心。
OUTWARD_TABLES = ("async_jobs", "matter_item_dispatch", "email_scheduled_send", "notification")


def la(y: int, mo: int, d: int, h: int, mi: int = 0) -> int:
    return int(datetime(y, mo, d, h, mi, tzinfo=LA).timestamp() * 1000)


#: 2026-12-14 是周一。
MONDAY_10AM = la(2026, 12, 14, 10)


class Flow:
    def __init__(self, root: Path, *, now_ms: int = MONDAY_10AM):
        self.db = str(root / "sync_store.db")
        SyncStore(self.db)
        self.now = now_ms
        self.service = MatterRunService(MatterRepository(self.db), clock_ms=lambda: self.now)
        self._seq = itertools.count(1)
        # 收尾时刻按设置里的时区算；写死一个，结果不随跑测试的机器变。
        self.settings(timezone="America/Los_Angeles")

    def settings(self, **patch: Any) -> None:
        save_proactive_settings(self.db, patch)

    def tick(self, ms: int = 1000) -> int:
        self.now += ms
        return self.now

    def key(self, prefix: str) -> str:
        return f"{prefix}-{next(self._seq)}"

    def _mutation(self, prefix: str) -> dict[str, Any]:
        return {"idempotency_key": self.key(prefix), "source": "desktop_ui"}

    def version(self, pid: str) -> int:
        return int(self.service.get_matter(pid)["matter"]["version"])

    def matter(self, title: str = "供应商比价") -> str:
        result = self.service.create_matter({"title": title}, **self._mutation("matter"))
        return str(result["matter"]["public_id"])

    def matter_id(self, pid: str) -> int:
        return int(self.service.get_matter(pid)["matter"]["id"])

    def item(self, pid: str, title: str = "把报价单发给财务", **data: Any) -> int:
        result = self.service.create_item(
            pid,
            {"kind": "action", "title": title, **data},
            expected_version=self.version(pid),
            **self._mutation("item"),
        )
        return int(result["item"]["id"])

    def patch_item(self, pid: str, item_id: int, patch: dict[str, Any]) -> None:
        self.service.update_item(
            pid, item_id, patch, expected_version=self.version(pid), **self._mutation("patch")
        )

    def dispatch(self, pid: str, item_id: int, *, profile: Optional[str] = None) -> dict[str, Any]:
        return self.service.dispatch_item(
            pid, item_id, profile=profile, **self._mutation("dispatch")
        )["dispatch"]

    def deliver(
        self, pid: str, item_id: int, *, profile: Optional[str] = None
    ) -> tuple[int, int]:
        """派发、开跑、交付一份提案。提案里带一条改这条行动项说明的改动，所以采纳时会多写
        一条挂在这条行动项上、和结算同一时刻的事件。返回 ``(派发编号, 提案编号)``。"""
        dispatch = self.dispatch(pid, item_id, profile=profile)
        dispatch_id = int(dispatch["id"])
        self.tick()
        started = self.service.mark_dispatch_started(
            dispatch_id, async_job_id=int(dispatch["async_job_id"])
        )
        assert started == "started"
        self.tick()
        report = self.service.report_item_dispatch(
            pid,
            dispatch_id,
            {
                "summary": "三家报价已经比完",
                "changes": [
                    {
                        "id": "c1",
                        "kind": "action",
                        "target": {"entity": "item", "id": item_id},
                        "after": {"description": "三家报价已经比完，第二家最低"},
                    }
                ],
            },
        )
        return dispatch_id, int(report["update_id"])

    def accept(
        self, pid: str, update_id: int, *, source: str = "desktop_ui", actor: Actor = Actor()
    ) -> None:
        self.service.accept_update(
            pid,
            update_id,
            expected_version=self.version(pid),
            idempotency_key=self.key("accept"),
            source=source,
            actor=actor,
        )

    def settle(self, pid: str, item_id: int, **accept: Any) -> int:
        """走完一次派发并采纳它的结果，采纳的时刻是返回时的 ``self.now``。返回派发编号。"""
        dispatch_id, update_id = self.deliver(pid, item_id)
        self.tick()
        self.accept(pid, update_id, **accept)
        return dispatch_id

    def settle_at(self, pid: str, item_id: int, at_ms: int, **accept: Any) -> int:
        """同 ``settle``，采纳正好落在 ``at_ms``。"""
        self.now = at_ms - 3000
        dispatch_id = self.settle(pid, item_id, **accept)
        assert self.now == at_ms
        return dispatch_id

    def candidates(self, **filters: Any) -> list[dict[str, Any]]:
        with self.service.repository.connect() as conn:
            return closure_candidates(conn, **filters)

    def candidate_items(self, **filters: Any) -> list[int]:
        return [int(row["item_id"]) for row in self.candidates(**filters)]

    def answer(
        self, pid: str, decision: str, items: list[tuple[int, int]], **kwargs: Any
    ) -> dict[str, Any]:
        kwargs.setdefault("source", "desktop_ui")
        return answer_item_closures(self.service, pid, decision, items, **kwargs)

    def get_item(self, pid: str, item_id: int) -> dict[str, Any]:
        return next(i for i in self.service.list_items(pid) if int(i["id"]) == item_id)

    def events(self, pid: str) -> list[dict[str, Any]]:
        """这件事项的全部事件，旧的在前。"""
        return list(reversed(self.service.timeline(pid, cursor=None, limit=500)["items"]))

    def sql(self, statement: str, params: tuple = ()) -> None:
        """测试专用的直接写表：只用来摆出服务层走不到、但候选条件必须挡住的状态。"""
        with sqlite3.connect(self.db) as conn:
            conn.execute(statement, params)

    def counts(self, tables: tuple[str, ...] = OUTWARD_TABLES) -> dict[str, int]:
        with sqlite3.connect(self.db) as conn:
            return {t: conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in tables}
