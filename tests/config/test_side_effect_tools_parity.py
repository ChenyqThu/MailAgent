"""带副作用工具名单的**跨语言一致性闸**（阶段 3 契约 3.8、5.2、5.4）。

同一份名单有两份手抄：

- ``src/matters/models.py::SIDE_EFFECT_TOOL_NAMES`` —— canonical：后端 ``record_step`` 收到
  这些工具的成功结束时给计划步骤置 ``side_effect``；派发结局分类按它判「结果未知」（契约 10.1）。
- ``frontend/src/ai-gateway/stepReporter.ts::SIDE_EFFECT_TOOL_NAMES`` —— Gateway 步骤上报器：
  中止信号已触发时，这些工具的失败结束不上报，调用行留在 ``running``。

**漂了会怎样**：TS 少一个名字，被中止的那次调用会被报成「确认失败」，后端就不再把这一轮归
「结果未知」，下一轮的检查点也不会提示「可能已生效、先核对」，写操作可能被原样重做。TS 多一个
名字，只是多压掉一些失败结束，后果轻，但同样说明两边对「什么算写」的认识分叉了。

🔴 抽取失败必须红：锚点找不到、名单不是字面量、抽到空集都 ``AssertionError``；末尾 canary 用
合成源码证明。
"""

from __future__ import annotations

import ast
import re
from typing import Optional, Tuple

import pytest

from . import _parsers as p

MODELS_PY = p.REPO_ROOT / "src" / "matters" / "models.py"
STEP_REPORTER_TS = p.REPO_ROOT / "frontend" / "src" / "ai-gateway" / "stepReporter.ts"
GATEWAY_TOOLS_DIR = p.REPO_ROOT / "frontend" / "src" / "ai-gateway" / "tools"

_NAME = "SIDE_EFFECT_TOOL_NAMES"
_TS_DECL = "export const SIDE_EFFECT_TOOL_NAMES = ["


def py_names(src: Optional[str] = None) -> Tuple[str, ...]:
    text = MODELS_PY.read_text(encoding="utf-8") if src is None else src
    for node in ast.parse(text).body:
        if isinstance(node, ast.Assign) and any(
            isinstance(t, ast.Name) and t.id == _NAME for t in node.targets
        ):
            assert isinstance(node.value, (ast.Tuple, ast.List)), (
                f"models.py: `{_NAME}` 不是 tuple/list 字面量 —— 抽取器需更新"
            )
            out = []
            for el in node.value.elts:
                assert isinstance(el, ast.Constant) and isinstance(el.value, str), (
                    f"models.py: `{_NAME}` 含非字符串字面量项 —— 抽取器需更新"
                )
                out.append(el.value)
            assert out, f"models.py: `{_NAME}` 抽到空集 —— 抽取器需更新"
            return tuple(out)
    raise AssertionError(
        f"models.py 里找不到顶层常量 `{_NAME}` —— 它改名或搬家了，本闸的抽取器需同步更新"
    )


def ts_names(src: Optional[str] = None) -> Tuple[str, ...]:
    text = STEP_REPORTER_TS.read_text(encoding="utf-8") if src is None else src
    idx = text.find(_TS_DECL)
    assert idx >= 0, f"stepReporter.ts 里找不到 `{_TS_DECL}` —— 声明改名或搬家了，抽取器需同步更新"
    end = text.find("]", idx)
    assert end > idx, "stepReporter.ts: 名单的数组字面量没有闭合 —— 抽取器需更新"
    body = text[idx + len(_TS_DECL) : end]
    lits = re.findall(r"'([^']*)'", body)
    leftover = re.sub(r"'[^']*'", "", body)
    assert not re.search(r"[A-Za-z0-9_$]", leftover), (
        "stepReporter.ts: 名单里有非字符串字面量项 —— 抽取器需更新"
    )
    assert lits, "stepReporter.ts: 名单抽到空集 —— 抽取器需更新"
    return tuple(lits)


def test_side_effect_tool_names_match_across_languages():
    canonical = py_names()
    assert canonical == ("library_append", "computer_use_run", "email_draft_reply"), (
        f"名单变成 {canonical!r} —— 这是契约 3.8 的改动，改它必须同步 stepReporter.ts 的镜像、"
        f"结局分类和检查点里「可能已生效」的规则"
    )
    ts = ts_names()
    assert len(ts) == len(set(ts)), f"TS 镜像有重复项：{ts!r}"
    assert set(ts) == set(canonical), (
        f"TS 镜像 {ts!r} 与 Python {canonical!r} 不一致 —— 见本文件开头「漂了会怎样」"
    )


def test_every_name_is_a_real_gateway_tool():
    """名单里的名字拼错时两边可能一起错，规则静默失效：每个名字都要在 Gateway 工具源码里出现。"""
    sources = "\n".join(
        f.read_text(encoding="utf-8") for f in sorted(GATEWAY_TOOLS_DIR.rglob("*.ts"))
    )
    for name in py_names():
        assert f"'{name}'" in sources, f"`{name}` 在 ai-gateway/tools/ 里找不到 —— 名字拼错或工具改名了"


def test_extraction_failure_is_red_not_silently_green():
    with pytest.raises(AssertionError, match="找不到顶层常量"):
        py_names("X = 1\n")
    with pytest.raises(AssertionError, match="含非字符串字面量"):
        py_names(f"{_NAME} = ('library_append', OTHER)\n")
    with pytest.raises(AssertionError, match="抽到空集"):
        py_names(f"{_NAME} = ()\n")
    with pytest.raises(AssertionError, match="找不到"):
        ts_names("const x = 1\n")
    with pytest.raises(AssertionError, match="非字符串字面量"):
        ts_names(f"{_TS_DECL}'library_append', OTHER] as const\n")
    with pytest.raises(AssertionError, match="抽到空集"):
        ts_names(f"{_TS_DECL}] as const\n")
    # 被格式化成多行仍然抽得到。
    assert ts_names(f"{_TS_DECL}\n  'library_append',\n  'computer_use_run'\n] as const\n") == (
        "library_append",
        "computer_use_run",
    )
