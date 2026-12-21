"""常设规则词表的**跨语言一致性闸**（阶段 4 契约 3.6）。

canonical = ``src/standing_rules/models.py``（零依赖叶子，建表 CHECK 也从它取值）。
TS 镜像 = ``frontend/src/shared/lib/standingRuleVocab.ts``（Gateway 和渲染端共用）。
公共邮箱域反过来：TS 原件在 ``assistant/tools/security/hashOutboundPayload.ts``，Python 是镜像。

**漂了会怎样**：Gateway 的工具名集合少一个，那个工具就不去问规则，「不做」规则对它失效；
``RULE_CLEAN_TOOLS`` 两边不一致，Gateway 判当轮和后端扫审计对「外部内容」的结论就不一样；
公共邮箱域不一致，同一个收件人在审批卡上和后端判内部、外部时落到不同的类别。

🔴 抽取失败必须红：声明找不到、不是数组字面量、含非字符串项、抽到空集都 ``AssertionError``；
末尾 canary 用合成源码证明。
"""

from __future__ import annotations

import re
from typing import Optional, Tuple

import pytest

from src.standing_rules import models

from . import _parsers as p

VOCAB_TS = p.REPO_ROOT / "frontend" / "src" / "shared" / "lib" / "standingRuleVocab.ts"
HASH_OUTBOUND_TS = (
    p.REPO_ROOT
    / "frontend"
    / "src"
    / "shared"
    / "assistant"
    / "tools"
    / "security"
    / "hashOutboundPayload.ts"
)


def ts_string_array(path, name: str, src: Optional[str] = None) -> Tuple[str, ...]:
    """``export const <name>[: 类型] = [ … ]`` 里的字符串字面量（跨行，到 ``=`` 之后第一个
    ``]`` 为止；类型注解里的 ``[]`` 在 ``=`` 之前，不算）。"""
    text = path.read_text(encoding="utf-8") if src is None else src
    decl = f"export const {name}"
    idx = text.find(decl)
    assert idx >= 0, f"{path.name} 里找不到 `{decl}` —— 声明改名或搬家了，抽取器需同步更新"
    eq = text.find("=", idx)
    open_idx = text.find("[", eq)
    close_idx = text.find("]", open_idx)
    assert eq > idx and 0 <= open_idx < close_idx and text[eq + 1 : open_idx].strip() == "", (
        f"{path.name}: `{decl}` 不是数组字面量 —— 写法变了，抽取器需更新"
    )
    body = text[open_idx + 1 : close_idx]
    lits = re.findall(r"'([^']*)'", body)
    leftover = re.sub(r"'[^']*'", "", body)
    assert not re.search(r"[A-Za-z0-9_$]", leftover), (
        f"{path.name}: `{decl}` 里有非字符串字面量项 —— 抽取器需更新"
    )
    assert lits, f"{path.name}: `{decl}` 抽到空集 —— 抽取器需更新"
    return tuple(lits)


PAIRS = (
    ("STANDING_ACTION_CLASSES", models.STANDING_ACTION_CLASSES),
    ("RELEASABLE_ACTION_CLASSES", models.RELEASABLE_ACTION_CLASSES),
    ("STANDING_RULE_LEVELS", models.STANDING_RULE_LEVELS),
    ("STANDING_SCOPE_KINDS", models.STANDING_SCOPE_KINDS),
    ("STANDING_FLOOR_CODES", models.STANDING_FLOOR_CODES),
    ("STANDING_RULE_TOOLS", tuple(models.STANDING_RULE_TOOLS)),
    ("EVALUATED_CONTEXT_MODES", models.EVALUATED_CONTEXT_MODES),
    ("RULE_CLEAN_TOOLS", models.RULE_CLEAN_TOOLS),
)


@pytest.mark.parametrize("name,canonical", PAIRS, ids=[name for name, _ in PAIRS])
def test_vocabulary_identical_across_languages(name, canonical):
    assert ts_string_array(VOCAB_TS, name) == canonical, (
        f"standingRuleVocab.ts 的 `{name}` 和 src/standing_rules/models.py 不一致"
    )


def test_releasable_and_clean_tool_sets_are_pinned():
    """两份名单都是「往里加东西就是放宽」：改它们要回到契约第 16 节重新过一遍。"""
    assert ts_string_array(VOCAB_TS, "RELEASABLE_ACTION_CLASSES") == (
        "email.send.internal",
        "email.send.external",
    )
    assert ts_string_array(VOCAB_TS, "RULE_CLEAN_TOOLS") == (
        "plan_update",
        "suggest_followups",
        "email_prepare_send",
    )


def test_personal_email_domains_mirror_the_ts_original():
    assert models.PERSONAL_EMAIL_DOMAINS == ts_string_array(
        HASH_OUTBOUND_TS, "PERSONAL_EMAIL_DOMAINS"
    )


def test_vocab_leaf_has_no_imports():
    """Gateway 和渲染端都引用它：带副作用的 import 会把一侧的依赖拖进另一侧。"""
    text = VOCAB_TS.read_text(encoding="utf-8")
    assert not re.search(r"^\s*(import|export\s+\*|export\s+\{[^}]*\}\s+from)\b", text, re.M)
    assert "require(" not in text


# ── canary：抽取器失效必须红 ───────────────────────────────────────────────────


def test_extraction_failure_is_red_not_silently_green():
    with pytest.raises(AssertionError, match="找不到"):
        ts_string_array(VOCAB_TS, "RULE_CLEAN_TOOLS", src="const x = 1\n")
    with pytest.raises(AssertionError, match="不是数组字面量"):
        ts_string_array(
            VOCAB_TS, "RULE_CLEAN_TOOLS", src="export const RULE_CLEAN_TOOLS = makeList(['a'])\n"
        )
    with pytest.raises(AssertionError, match="非字符串字面量"):
        ts_string_array(
            VOCAB_TS, "RULE_CLEAN_TOOLS", src="export const RULE_CLEAN_TOOLS = ['a', B] as const\n"
        )
    with pytest.raises(AssertionError, match="空集"):
        ts_string_array(VOCAB_TS, "RULE_CLEAN_TOOLS", src="export const RULE_CLEAN_TOOLS = []\n")
    assert ts_string_array(
        VOCAB_TS,
        "PERSONAL_EMAIL_DOMAINS",
        src="export const PERSONAL_EMAIL_DOMAINS: readonly string[] = [\n  'a.test'\n]\n",
    ) == ("a.test",)
