"""`src/standing_rules/models.py` 是零依赖叶子, 建表语句的 CHECK 取值都来自它 (阶段 4 契约 3.6);
可放行集合和「不算外部内容」的白名单按契约钉死 (往里加东西就是放宽)。"""

from __future__ import annotations

import ast
import re
from pathlib import Path

from src.mail import sync_store_schema as schema
from src.matters.models import sql_check_clause
from src.standing_rules import models

REPO_ROOT = Path(__file__).resolve().parents[2]
MODELS_PY = REPO_ROOT / "src" / "standing_rules" / "models.py"
SCHEMA_PY = REPO_ROOT / "src" / "mail" / "sync_store_schema.py"


def test_models_is_a_zero_dependency_leaf():
    """只许 import 标准库里的 `__future__` 和 `typing`: 反向 import 任何带 SyncStore 的模块都会
    让 `sync_store_schema.py` 成环。"""
    tree = ast.parse(MODELS_PY.read_text(encoding="utf-8"))
    imported = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imported.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            imported.add((node.module or "").split(".")[0])
    assert imported <= {"__future__", "typing"}, imported


def test_releasable_classes_are_only_the_two_mail_classes():
    assert models.RELEASABLE_ACTION_CLASSES == ("email.send.internal", "email.send.external")
    assert "teams.send" not in models.RELEASABLE_ACTION_CLASSES
    assert set(models.RELEASABLE_ACTION_CLASSES) <= set(models.STANDING_ACTION_CLASSES)


def test_rule_clean_tools_are_exactly_the_three_in_contract_5_4():
    assert set(models.RULE_CLEAN_TOOLS) == {"plan_update", "suggest_followups", "email_prepare_send"}
    assert len(models.RULE_CLEAN_TOOLS) == 3


def test_standing_rule_tools_map_to_known_classes():
    """契约 4.2 的七个工具; 每个工具能映射到的类别都在词表里, 只有邮件发送有两类。"""
    assert models.STANDING_RULE_TOOLS == {
        "email_prepare_send": ("email.send.internal", "email.send.external"),
        "teams_prepare_send": ("teams.send",),
        "calendar_event_rsvp": ("calendar.rsvp",),
        "calendar_event_reschedule": ("calendar.reschedule",),
        "calendar_event_delete": ("calendar.delete",),
        "notion_agent_chat": ("notion.agent",),
        "computer_use_run": ("browser.submit",),
    }
    mapped = {cls for classes in models.STANDING_RULE_TOOLS.values() for cls in classes}
    # 每个元组里的值都在词表里。
    assert mapped <= set(models.STANDING_ACTION_CLASSES), mapped - set(models.STANDING_ACTION_CLASSES)
    # 每个类别至少有一个工具映射到它：加了类别却没有工具，这条规则就永远不会被问到。
    assert set(models.STANDING_ACTION_CLASSES) <= mapped, set(models.STANDING_ACTION_CLASSES) - mapped


def test_constants_match_contract_3_6():
    assert models.EVALUATED_CONTEXT_MODES == (
        "manual_chat", "untrusted_trigger", "cron_headless", "im_chat",
    )
    assert models.STANDING_RULE_LEVELS == ("deny", "ask", "allow", "allow_if")
    assert models.STANDING_SCOPE_KINDS == ("global", "matter", "agent")
    assert len(models.STANDING_FLOOR_CODES) == 7
    assert (
        models.MAX_ACTIVE_RULES,
        models.MAX_RULE_RECIPIENTS,
        models.TASK_GRANT_TTL_MS,
        models.HIT_MAX_AGE_MS,
        models.RELEASE_RATE_PER_HOUR,
        models.STALE_GRACE_SECONDS,
        models.HIT_RETENTION_DAYS,
    ) == (200, 20, 4 * 3600 * 1000, 5 * 60 * 1000, 10, 20, 90)


def test_schema_checks_take_their_values_from_models():
    ddl = "\n".join(
        (*schema.STANDING_RULE_TABLE_DDLS, *(d for _, d in schema.EMAIL_SCHEDULED_SEND_V82_COLUMNS))
    )
    for values in (
        models.STANDING_ACTION_CLASSES,
        models.STANDING_RULE_LEVELS,
        models.STANDING_SCOPE_KINDS,
        models.STANDING_RULE_CREATED_VIA,
        models.STANDING_HIT_BASES,
        models.STANDING_HIT_OUTCOMES,
        models.STANDING_FLOOR_CODES,
        models.RELEASABLE_ACTION_CLASSES,
        models.SCHEDULED_SEND_RELEASE_BASES,
        models.SCHEDULED_SEND_CANCEL_REASONS,
    ):
        assert sql_check_clause(values) in ddl, values
    # 不另抄一份: 词表里的值不以字面量出现在 sync_store_schema.py 里。表级 CHECK 里点名的
    # 单个值 (如 'global'、'allow_if'、'allowed') 是约束本身, 不是值域; 'user' 在别的表的
    # 注释里本来就有, 不查。
    source = SCHEMA_PY.read_text(encoding="utf-8")
    for value in (
        *models.STANDING_ACTION_CLASSES,
        *models.STANDING_FLOOR_CODES,
        *models.STANDING_RULE_CREATED_VIA,
        *(reason for reason in models.SCHEDULED_SEND_CANCEL_REASONS if reason != "user"),
        "deny",
        "ask",
    ):
        assert not re.search(rf"['\"]{re.escape(value)}['\"]", source), value
