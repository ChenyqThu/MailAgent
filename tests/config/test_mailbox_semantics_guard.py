"""静态闸: 禁止在 src/mail/mailbox_semantics.py 之外硬编码中英文邮箱变体字面量比较。

强制走 `src.mail.mailbox_semantics` 的 canonical 常量与 `is_*_mailbox()` / `filter_labels_for_mailbox()`。
IMAP 协议层原名 `"INBOX"`（如 `imap_name.upper() == "INBOX"`）除外。
"""

from __future__ import annotations

import ast
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SRC_DIR = REPO_ROOT / "src"
PROTOCOL_EXEMPT_FILES = frozenset(
    {
        "src/mail/mailbox_semantics.py",
        # Outlook COM protocol maps raw Exchange well-known English folder names to OlDefaultFolders enum.
        "src/mail/backend/com_folder_reader.py",
    }
)

BANNED_MAILBOX_LITERALS = frozenset(
    {
        "收件箱",
        "发件箱",
        "已发送",
        "已发送邮件",
        "草稿箱",
        "草稿",
        "存档",
        "Sent",
        "Sent Messages",
        "Sent Items",
        "Drafts",
    }
)


def _string_literals(node: ast.AST) -> set[str]:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return {node.value}
    if isinstance(node, (ast.Tuple, ast.List, ast.Set)):
        vals: set[str] = set()
        for elt in node.elts:
            if isinstance(elt, ast.Constant) and isinstance(elt.value, str):
                vals.add(elt.value)
        return vals
    return set()


def test_no_hardcoded_mailbox_literal_comparisons() -> None:
    violations: list[str] = []

    for py_path in sorted(SRC_DIR.rglob("*.py")):
        rel = py_path.relative_to(REPO_ROOT).as_posix()
        if rel in PROTOCOL_EXEMPT_FILES:
            continue
        tree = ast.parse(py_path.read_text(encoding="utf-8"), filename=rel)
        for node in ast.walk(tree):
            if not isinstance(node, ast.Compare):
                continue
            if not any(isinstance(op, (ast.Eq, ast.NotEq, ast.In, ast.NotIn)) for op in node.ops):
                continue
            candidates = _string_literals(node.left)
            for comp in node.comparators:
                candidates |= _string_literals(comp)
            hit = sorted(candidates & BANNED_MAILBOX_LITERALS)
            if hit:
                violations.append(f"{rel}:L{node.lineno}: {hit}")

    assert not violations, (
        "Hardcoded mailbox literal comparison found outside src/mail/mailbox_semantics.py "
        "(use is_*_mailbox / filter_labels_for_mailbox instead):\n  " + "\n  ".join(violations)
    )
