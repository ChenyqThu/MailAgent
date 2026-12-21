"""阶段 3 契约 3.8 登记的错误码和事件种类。

用到它们的接口在后面的包里才有，这里先把登记本身钉住：错误码没登记会被兜底成 500，
事件种类没登记时对应的事件写不进操作日志。
"""

from __future__ import annotations

import pytest

from src.api.app import ERROR_CODE_TO_HTTP
from src.matters import events


@pytest.mark.parametrize(
    "code", ["E_DEP_BLOCKED", "E_DEP_CYCLE", "E_BUDGET_TASK", "E_BUDGET_DAILY"]
)
def test_stage3_error_codes_map_to_409(code: str) -> None:
    assert ERROR_CODE_TO_HTTP[code] == 409


def test_stage3_event_kinds_are_registered() -> None:
    assert {
        events.ITEM_DISPATCH_RESUMED,
        events.ITEM_DEP_ADDED,
        events.ITEM_DEP_REMOVED,
    } <= set(events.MATTER_EVENT_KINDS)
    assert events.ITEM_DISPATCH_RESUMED == "item_dispatch_resumed"
    assert events.ITEM_DEP_ADDED == "item_dep_added"
    assert events.ITEM_DEP_REMOVED == "item_dep_removed"
