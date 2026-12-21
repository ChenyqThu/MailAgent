"""闸：规则只能从界面建；三张表只有一个写者（契约 7.4、13.1、3.9）。

全部是读源码的静态检查。抽取先断言自己抽到了东西，免得正则失效时空集合假绿。
"""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "src"
GATEWAY = ROOT / "frontend" / "src" / "ai-gateway"

_RULE_TABLE_WRITE = re.compile(
    r"\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s+"
    r"(standing_rule|standing_rule_hit|standing_task_grant)\b",
    re.IGNORECASE,
)
_QUEUE_WRITE = re.compile(
    r"\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|UPDATE)\s+email_scheduled_send\b",
    re.IGNORECASE,
)


def _py_files(base: Path):
    return [p for p in base.rglob("*.py") if "__pycache__" not in p.parts]


def _code_lines(path: Path):
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if line.lstrip().startswith("#"):
            continue
        yield number, line


def test_rule_tables_are_written_only_by_the_standing_rules_package():
    writers: dict[str, set[str]] = {}
    for path in _py_files(SRC):
        rel = path.relative_to(ROOT).as_posix()
        for _, line in _code_lines(path):
            for match in _RULE_TABLE_WRITE.finditer(line):
                writers.setdefault(match.group(1), set()).add(rel)
    # 抽取活着：本包自己的写入必须被看见。
    assert "src/standing_rules/service.py" in writers.get("standing_rule", set())
    assert "src/standing_rules/service.py" in writers.get("standing_rule_hit", set())
    outside = {
        table: sorted(f for f in files if not f.startswith("src/standing_rules/"))
        for table, files in writers.items()
    }
    assert all(not files for files in outside.values()), outside


def test_scheduled_send_rows_are_written_only_by_the_queue_module():
    writers = set()
    for path in _py_files(SRC):
        for _, line in _code_lines(path):
            if _QUEUE_WRITE.search(line):
                writers.add(path.relative_to(ROOT).as_posix())
    assert "src/services/scheduled_send.py" in writers
    assert writers == {"src/services/scheduled_send.py"}


_RULE_WRITE_REFS = re.compile(
    r"standing_rules\.service|StandingRuleService|create_rule|revoke_rule|/standing-rules"
)


def test_no_rule_writes_from_skills_im_mcp_or_cli():
    checked = 0
    hits = []
    for sub in ("skills", "im", "mcp", "cli"):
        base = SRC / sub
        assert base.is_dir(), sub
        for path in _py_files(base):
            checked += 1
            for number, line in _code_lines(path):
                if _RULE_WRITE_REFS.search(line):
                    hits.append(f"{path.relative_to(ROOT)}:{number}")
    assert checked > 20
    assert hits == []


def test_gateway_only_mentions_the_local_token_rule_endpoints():
    seen = []
    for path in GATEWAY.rglob("*.ts"):
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            for match in re.finditer(r"/standing-rules[^\s'\"`)]*", line):
                seen.append((f"{path.relative_to(ROOT)}:{number}", match.group(0)))
    assert seen, "Gateway 里应当至少有判定的调用"
    allowed = re.compile(r"^/standing-rules/(?:evaluate|task-grants)\b")
    assert [s for s in seen if not allowed.match(s[1])] == []


def test_gateway_tool_classes_have_no_rule_tool():
    source = (GATEWAY / "tools" / "policy.ts").read_text(encoding="utf-8")
    start = source.index("export const GATEWAY_TOOL_CLASSES")
    body = source[start : source.index("\n}\n", start)]
    keys = re.findall(r"^\s+([a-z][a-z0-9_]*)\s*:\s*'", body, re.MULTILINE)
    assert "email_prepare_send" in keys and len(keys) > 50
    assert [k for k in keys if "rule" in k or "standing" in k] == []


def test_rule_router_does_not_take_scoped_api_keys():
    source = (SRC / "api" / "routers" / "standing_rules.py").read_text(encoding="utf-8")
    assert "agent_auth" not in source
    assert "authenticate_principal" not in source
    assert "verify_cf_access" in source and "verify_local_token" in source


def test_rule_tables_have_no_free_text_columns():
    """规则和命中记录里只有结构化字段（S13）：加名字、说明、主题、正文一类的列要先改契约。"""
    from src.mail.sync_store_schema import STANDING_RULE_TABLE_DDLS

    columns = set()
    for ddl in STANDING_RULE_TABLE_DDLS:
        columns |= set(re.findall(r"^\s+([a-z_]+)\s+(?:INTEGER|TEXT)", ddl, re.MULTILINE))
    assert {"action_class", "recipients_json", "tool_call_id"} <= columns
    forbidden = {"name", "title", "label", "description", "note", "reason", "subject", "body"}
    assert columns & forbidden == set()
