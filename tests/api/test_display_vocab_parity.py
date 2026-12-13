"""后端结构化原因的取值与前端 i18n 键一一对应（R3-COPY-API）。

后端只给稳定键（报告徽章、关注信号原因、查重原因），句子由前端按界面语言组织。
每个键都要在 zh-CN 和 en-US 两份 locale 里有对应文案。

前端文案由后续清理线（R3A / R3M）补。还没补的键记在 ``KNOWN_MISSING_FRONTEND_KEYS``，
只许删不许加：补上文案后这里会红，提醒把它删掉；后端加了新取值而前端没跟，也会红。
"""

from __future__ import annotations

import json
import typing
from pathlib import Path

from src.api.schemas.matters import MatterAttentionReasonCode
from src.matters.attention import ATTENTION_REASON_CODES
from src.matters.service import DUPLICATE_REASON_KINDS
from src.reports.models import REPORT_EMAIL_BADGES

ROOT = Path(__file__).resolve().parents[2]
LOCALE_DIR = ROOT / "frontend/src/shared/i18n/locales"
LOCALES = ("zh-CN", "en-US")

#: 后端取值 → 前端 i18n 键前缀
VOCABULARIES: dict[str, tuple[tuple[str, ...], str]] = {
    "REPORT_EMAIL_BADGES": (REPORT_EMAIL_BADGES, "agents.block.badge"),
    "ATTENTION_REASON_CODES": (ATTENTION_REASON_CODES, "matters.attention.reason"),
    "DUPLICATE_REASON_KINDS": (DUPLICATE_REASON_KINDS, "matters.create.duplicates.reason"),
}

#: 前端还没有的键（locale/键）。只许删不许加。
KNOWN_MISSING_FRONTEND_KEYS = frozenset(
    {
        "zh-CN/agents.block.badge.replied",
        "zh-CN/agents.block.badge.flagged",
        "zh-CN/agents.block.badge.pinned",
        "zh-CN/matters.attention.reason.health_down_at_risk",
        "zh-CN/matters.attention.reason.health_down_off_track",
        "zh-CN/matters.attention.reason.deadline_near",
        "zh-CN/matters.attention.reason.deadline_today",
        "zh-CN/matters.attention.reason.wait_overdue",
        "zh-CN/matters.attention.reason.action_overdue",
        "zh-CN/matters.attention.reason.needs_review",
        "zh-CN/matters.attention.reason.run_failed_manual",
        "zh-CN/matters.attention.reason.run_failed_scheduled",
        "zh-CN/matters.create.duplicates.reason.resource_overlap",
        "zh-CN/matters.create.duplicates.reason.stakeholder_overlap",
        "zh-CN/matters.create.duplicates.reason.semantic_overlap",
        "zh-CN/matters.create.duplicates.reason.time_proximity",
        "en-US/agents.block.badge.replied",
        "en-US/agents.block.badge.flagged",
        "en-US/agents.block.badge.pinned",
        "en-US/matters.attention.reason.health_down_at_risk",
        "en-US/matters.attention.reason.health_down_off_track",
        "en-US/matters.attention.reason.deadline_near",
        "en-US/matters.attention.reason.deadline_today",
        "en-US/matters.attention.reason.wait_overdue",
        "en-US/matters.attention.reason.action_overdue",
        "en-US/matters.attention.reason.needs_review",
        "en-US/matters.attention.reason.run_failed_manual",
        "en-US/matters.attention.reason.run_failed_scheduled",
        "en-US/matters.create.duplicates.reason.resource_overlap",
        "en-US/matters.create.duplicates.reason.stakeholder_overlap",
        "en-US/matters.create.duplicates.reason.semantic_overlap",
        "en-US/matters.create.duplicates.reason.time_proximity",
    }
)


def _flatten(node: typing.Any, prefix: str, out: dict[str, typing.Any]) -> None:
    if isinstance(node, dict):
        for key, value in node.items():
            _flatten(value, f"{prefix}.{key}" if prefix else key, out)
    else:
        out[prefix] = node


def _locale_keys(locale: str) -> dict[str, typing.Any]:
    # 与 locales/<locale>/index.ts 一样：各命名空间文件合并成一棵树。
    keys: dict[str, typing.Any] = {}
    files = sorted((LOCALE_DIR / locale).glob("*.json"))
    assert files, f"没找到 {locale} 的 locale 文件"
    for path in files:
        _flatten(json.loads(path.read_text(encoding="utf-8")), "", keys)
    return keys


def _missing_keys() -> set[str]:
    missing: set[str] = set()
    for locale in LOCALES:
        keys = _locale_keys(locale)
        for values, prefix in VOCABULARIES.values():
            for value in values:
                text = keys.get(f"{prefix}.{value}")
                if not isinstance(text, str) or not text.strip():
                    missing.add(f"{locale}/{prefix}.{value}")
    return missing


def test_locale_extraction_canary() -> None:
    for locale in LOCALES:
        keys = _locale_keys(locale)
        # 解析坏了（目录或结构改了）时先在这里红，而不是把所有键都判成缺失。
        assert "common.retry" in keys and "today.why.report" in keys, locale


def test_backend_vocabularies_are_non_empty_and_unique() -> None:
    for name, (values, _) in VOCABULARIES.items():
        assert values, name
        assert len(set(values)) == len(values), name


def test_attention_reason_schema_matches_the_backend_codes() -> None:
    assert typing.get_args(MatterAttentionReasonCode) == ATTENTION_REASON_CODES


def test_every_backend_value_has_frontend_copy_in_both_locales() -> None:
    missing = _missing_keys()
    unexpected = sorted(missing - KNOWN_MISSING_FRONTEND_KEYS)
    assert not unexpected, (
        "后端新增了取值，前端两份 locale 里没有对应文案，请在 zh-CN 和 en-US 里都加上：\n"
        + "\n".join(f"  {key}" for key in unexpected)
    )
    resolved = sorted(KNOWN_MISSING_FRONTEND_KEYS - missing)
    assert not resolved, (
        "这些键前端已经有文案了，请从 KNOWN_MISSING_FRONTEND_KEYS 里删掉：\n"
        + "\n".join(f"  {key}" for key in resolved)
    )
