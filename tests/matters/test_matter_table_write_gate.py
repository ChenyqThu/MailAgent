"""结构闸：`src/matters/` 之外不许直接写事项表。

事项域的写入要经过 `MatterService._transaction()`（提交后广播 `matter.changed`）、
`_cas_update`（作废目标重叠的待审提案、记版本账本）和 `_append_event`。绕过它们的写
本身是成功的，所以不会有任何行为测试变红 —— 界面不刷新、账本缺一笔、提案不过防编造
校验，这几种后果都是静默的。邮件线程订阅自动关联、Teams 会话摘要提案、Teams 会议纪要
提案三条路径就是这样漏掉的，所以用扫描源码的闸，而不是靠人记得。

扫的两类写法：
  · 字符串里对事项表的 INSERT / REPLACE / UPDATE / DELETE（含多行拼接的 SQL）；
  · 在接收者名字里带 matter、或文件引入了 `MatterRepository` 时，调用仓储的写方法
    （`transaction()`、`insert_*`、`upsert_*` 等，按 `MatterRepository` 的方法表推出来）。
"""

from __future__ import annotations

import ast
import inspect
import pathlib
import re

from src.matters.repository import MatterRepository

ROOT = pathlib.Path(__file__).resolve().parents[2]
SRC = ROOT / "src"

#: 事项表 = 建表文件里 `matter` 开头的表，加上事项域自己维护的资料身份表 `resource`
#: 和它的版本轨迹 `resource_version`（全仓唯一写者是事项服务层，资料行的增量合并规则在
#: `MatterRepository.upsert_resource` 里）。从建表文件现抽，新增事项表自动纳入。
_SCHEMA_TABLES = re.findall(
    r"CREATE TABLE IF NOT EXISTS (\w+)", (SRC / "mail/sync_store_schema.py").read_text()
)
MATTER_TABLES = frozenset(
    t for t in _SCHEMA_TABLES if t.startswith("matter") or t in ("resource", "resource_version")
)

#: 仓储里只读的方法；其余公开方法一律当写方法（新加的方法默认受闸约束）。
_READ_PREFIXES = ("get_", "list_", "find_", "lookup_")
_READ_METHODS = frozenset({"connect", "public_id_of", "resource_available", "tag_is_referenced"})
REPOSITORY_WRITE_METHODS = frozenset(
    name
    for name, _ in inspect.getmembers(MatterRepository, inspect.isfunction)
    if not name.startswith("_")
    and not name.startswith(_READ_PREFIXES)
    and name not in _READ_METHODS
)

_SQL_WRITE = re.compile(
    r"\b(INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)"
    r"\s+[\"`\[]?(\w+)",
    re.IGNORECASE,
)

#: 整个文件放行：建表与迁移。迁移在升级时一次性改写存量行，此时没有服务层可走，
#: 也不该广播事件或作废提案。
FILE_ALLOWLIST = {
    "src/mail/sync_store_schema.py": "建表文件：只有建表、建索引和触发器定义。",
    "src/mail/sync_store_migrations.py": "迁移：升级时一次性改写存量行，不经过服务层。",
}

#: 逐条放行：(文件, 写法) → (出现次数, 理由)。次数要求精确相等 —— 新增同类写入会被拦，
#: 修掉之后也要把这一条删掉，放行清单不能比实际宽。
FINDING_ALLOWLIST = {
    ("src/contacts/service.py", "UPDATE matter_stakeholder"): (
        2,
        "已知旁路，待处理：通讯录合并 / 改绑联系人时直接改干系人的 contact_id，"
        "不走服务层，提交后不广播 matter.changed。",
    ),
}


def _strings(tree: ast.AST):
    """源码里所有参与运行的字符串（跳过独立成句的字符串，也就是文档字符串）。"""
    standalone = {
        id(node.value)
        for node in ast.walk(tree)
        if isinstance(node, ast.Expr)
        and isinstance(node.value, ast.Constant)
        and isinstance(node.value.value, str)
    }
    for node in ast.walk(tree):
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            if id(node) not in standalone:
                yield node.lineno, node.value
        elif isinstance(node, ast.JoinedStr):
            yield node.lineno, "".join(
                part.value if isinstance(part, ast.Constant) else "{}" for part in node.values
            )


def find_direct_matter_writes(source: str) -> list[tuple[int, str]]:
    """返回 `(行号, 写法)`；写法形如 ``UPDATE matter`` 或 ``call insert_update``。"""
    tree = ast.parse(source)
    findings: list[tuple[int, str]] = []
    for lineno, text in _strings(tree):
        for match in _SQL_WRITE.finditer(" ".join(text.split())):
            if match.group(2) in MATTER_TABLES:
                findings.append((lineno, f"{match.group(1).split()[0].upper()} {match.group(2)}"))
    imports_repository = "MatterRepository" in source
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr in REPOSITORY_WRITE_METHODS
            and (imports_repository or "matter" in ast.unparse(node.func.value).lower())
        ):
            findings.append((node.lineno, f"call {node.func.attr}"))
    return sorted(findings)


def test_table_and_method_lists_are_not_empty():
    # 🔴 抽空时闸会零命中通过 —— 那是最坏的失效形态。
    assert {"matter", "matter_event", "matter_update", "matter_resource", "resource"} <= MATTER_TABLES
    assert {"transaction", "insert_update", "insert_event", "cas_update_matter"} <= REPOSITORY_WRITE_METHODS


def test_no_direct_matter_table_writes_outside_matters():
    counts: dict[tuple[str, str], list[int]] = {}
    for path in sorted(SRC.rglob("*.py")):
        rel = path.relative_to(ROOT).as_posix()
        if rel.startswith("src/matters/") or rel in FILE_ALLOWLIST:
            continue
        for lineno, finding in find_direct_matter_writes(path.read_text()):
            counts.setdefault((rel, finding), []).append(lineno)
    unexpected = {
        key: lines
        for key, lines in counts.items()
        if key not in FINDING_ALLOWLIST or FINDING_ALLOWLIST[key][0] != len(lines)
    }
    stale = [key for key in FINDING_ALLOWLIST if key not in counts]
    assert unexpected == {} and stale == [], (
        "src/matters/ 之外出现了直接写事项表的代码（改成调用事项服务层的方法），"
        f"或放行清单与实际不符：unexpected={unexpected} stale={stale}"
    )


# ── 闸能拦住已修掉的三条旁路 ────────────────────────────────────────────────

#: 三条旁路改走服务层之前的写法（节选，保留原样的 SQL 与仓储调用形态）。
_LEGACY_AUTOLINK = '''
def _link():
    conn.execute(
        "INSERT OR IGNORE INTO resource "
        "(kind,provider,external_key,title,metadata_json,access_policy,created_at,updated_at) "
        "VALUES ('email',?,?,?,?, 'allowed',?,?)",
        (),
    )
    cursor = conn.execute(
        "INSERT OR IGNORE INTO matter_resource "
        "(matter_id,resource_id,added_by_kind,provenance_json,sub_state,created_at,updated_at) "
        "VALUES (?,?,'system',?,'none',?,?)",
        (),
    )
    conn.execute(
        "INSERT OR IGNORE INTO matter_event "
        "(matter_id,kind,happened_at,actor_kind,source,resource_id,dedupe_key,payload_json,created_at) "
        "VALUES (?,'resource_linked',?,'system','thread_subscription',?,?,?,?)",
        (),
    )
    conn.execute(
        "UPDATE matter SET last_activity_at=?,updated_at=?,version=version+1 WHERE id=?",
        (),
    )
'''

_LEGACY_DIGEST = '''
def propose(self):
    matter_repo = self._get_matter_repository()
    with matter_repo.transaction() as conn:
        update_id = matter_repo.insert_update(conn, {})
        matter_repo.insert_event(conn, {})
'''

_LEGACY_TRANSCRIPT = '''
from src.matters.repository import MatterRepository

def propose(self):
    with self.matter_repository.transaction() as conn:
        update_id = self.matter_repository.insert_update(conn, {})
        self.matter_repository.insert_event(conn, {})
'''


def test_gate_catches_the_legacy_bypass_shapes():
    assert [f for _, f in find_direct_matter_writes(_LEGACY_AUTOLINK)] == [
        "INSERT resource",
        "INSERT matter_resource",
        "INSERT matter_event",
        "UPDATE matter",
    ]
    for legacy in (_LEGACY_DIGEST, _LEGACY_TRANSCRIPT):
        assert sorted(f for _, f in find_direct_matter_writes(legacy)) == [
            "call insert_event",
            "call insert_update",
            "call transaction",
        ]


def test_gate_ignores_docstrings_and_reads():
    source = '''
def f(conn):
    """这里会 UPDATE matter SET version，但这只是说明。"""
    conn.execute("SELECT id FROM matter WHERE id=?", (1,))
    conn.execute("UPDATE teams_digest SET status=?", ("x",))
'''
    assert find_direct_matter_writes(source) == []

