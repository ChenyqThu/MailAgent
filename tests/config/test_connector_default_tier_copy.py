"""连接器「默认档位」文案 ↔ 实际折算规则的对账。

权威是 ``src/agent_config/store.py::connector_tool_effective_mode``：没有用户设置时，只读工具
自动执行，写入 / 更新 / 破坏性工具先问。设置页用两段文案把这件事告诉用户，规则变了而文案没
跟着改，用户就会以为 AI 可以（或不可以）不经确认改动外部数据。
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from src.agent_config.store import connector_tool_effective_mode

_LOCALES = Path(__file__).resolve().parents[2] / "frontend/src/shared/i18n/locales"

#: 每种语言里「免审批」「先等你批准」的说法，以及读取 / 写入 / 破坏性三段各自的占位符。
_WORDING = {
    "zh-CN": {"auto": "免审批", "ask": "先等你批准", "split": "；"},
    "en-US": {"auto": "need no approval", "ask": "wait for your approval", "split": ";"},
}


def _connectors_copy(locale: str) -> dict:
    raw = json.loads((_LOCALES / locale / "settings.json").read_text(encoding="utf-8"))
    return raw["settings"]["connectors"]


def test_default_tiers_are_what_the_copy_describes():
    assert connector_tool_effective_mode(None, crud_type="read") == "auto"
    for crud in ("write", "update"):
        assert connector_tool_effective_mode(None, crud_type=crud) == "ask"
    assert connector_tool_effective_mode(None, crud_type="read", destructive=True) == "ask"


@pytest.mark.parametrize("locale", sorted(_WORDING))
def test_toolface_notice_matches_default_tiers(locale: str):
    words = _WORDING[locale]
    body = _connectors_copy(locale)["toolfaceNotice"]["body"]
    reads, writes = body.split(words["split"], 1)

    assert "{reads}" in reads
    assert words[connector_tool_effective_mode(None, crud_type="read")] in reads

    assert "{writes}" in writes and "{destructive}" in writes
    assert words[connector_tool_effective_mode(None, crud_type="write")] in writes
    assert words["auto"] not in writes
