"""带 limit 的列表接口必须说明结果是否完整（R3-COVER）。

真正遍历 ``app.routes``：GET 路由只要有 ``limit`` 查询参数，``SuccessEnvelope[X]`` 里的 X
就必须带 ``has_more`` / ``next_cursor`` / ``total`` 之一（可以混入
``src.api.schemas.envelope.ListCoverageFields``）。X 是裸列表的直接算违例。

存量违例记在 ``list_coverage_allowlist.json``，只许删不许加：新接口不合规直接失败；
老接口补好后也会失败，提醒把它从名单里删掉。
"""

from __future__ import annotations

import json
import typing
from pathlib import Path

from fastapi.routing import APIRoute
from pydantic import BaseModel

from src.api.app import app

ALLOWLIST_PATH = Path(__file__).with_name("list_coverage_allowlist.json")
COVERAGE_FIELDS = {"has_more", "next_cursor", "total"}


def _data_type(route: APIRoute) -> typing.Any:
    model = route.response_model
    if not (isinstance(model, type) and issubclass(model, BaseModel)) or "data" not in model.model_fields:
        return None
    return model.model_fields["data"].annotation


def _limited_get_routes() -> list[APIRoute]:
    return [
        route
        for route in app.routes
        if isinstance(route, APIRoute)
        and "GET" in (route.methods or ())
        and any(param.name == "limit" for param in route.dependant.query_params)
    ]


def _violation(route: APIRoute) -> str | None:
    data = _data_type(route)
    if data is None:
        return "没有 SuccessEnvelope[T] 响应模型"
    if typing.get_origin(data) is list:
        return "data 是裸列表"
    if isinstance(data, type) and issubclass(data, BaseModel):
        if COVERAGE_FIELDS & set(data.model_fields):
            return None
        return f"{data.__name__} 没有 has_more / next_cursor / total"
    return f"data 类型无法判断：{data!r}"


def test_route_scan_canary() -> None:
    routes = {route.path for route in _limited_get_routes()}
    # 扫描本身坏了（例如 limit 参数的识别方式变了）时先在这里红，而不是空集合假绿。
    assert {"/api/library/search", "/api/matters", "/api/email/list"} <= routes
    assert len(routes) >= 30


def test_library_search_reports_has_more() -> None:
    route = next(r for r in _limited_get_routes() if r.path == "/api/library/search")
    assert _violation(route) is None


def test_limited_list_routes_say_whether_they_are_complete() -> None:
    allowlist = json.loads(ALLOWLIST_PATH.read_text(encoding="utf-8"))["routes"]
    allowed = {entry["route"] for entry in allowlist}
    assert len(allowed) == len(allowlist), "白名单里有重复条目"

    violations = {
        f"GET {route.path}": reason
        for route in _limited_get_routes()
        if (reason := _violation(route)) is not None
    }

    new = sorted(set(violations) - allowed)
    assert not new, (
        "这些带 limit 的列表接口没有说明结果是否完整，请给响应模型混入 ListCoverageFields"
        "（has_more / next_cursor / total）：\n"
        + "\n".join(f"  {key}：{violations[key]}" for key in new)
    )
    fixed = sorted(allowed - set(violations))
    assert not fixed, (
        "这些接口已经合规（或已删除），请从 tests/api/list_coverage_allowlist.json 删掉：\n"
        + "\n".join(f"  {key}" for key in fixed)
    )
