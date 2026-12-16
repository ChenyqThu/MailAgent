"""trigger.kind → context_mode 派生表的**跨表一致性闸**（三张镜像表锁一处）。

这张表存在三份镜像，改任何一份必须同步另外两份（07-24 schedule-builder 批差点漏改的
正是这类 bug —— 只改 gateway 求值侧，Python 盖章侧仍 fall-through：规则的双键
``(context_mode, agent_id)`` 对不上 → owner 配的免卡规则**永不命中**，恒 HITL）：

1. ``src/api/routers/agent.py::_derive_rule_context_mode`` —— 建规时盖章（写侧权威）
2. ``frontend/src/ai-gateway/agentRun.ts::deriveContextMode`` —— headless run 求值侧
3. ``frontend/src/shared/components/agents/custom-agent/shared.ts::deriveHeadlessMode``
   —— 抽屉展示侧（漏改 = 自动化策略区显示「未配置触发」+ 全部规则标 dormant）

做法镜像本仓先例（``frontend/tests/main/db_version_consistency.test.ts`` 跨语言读源码
锁手抄常量 / ``mailboxSemantics`` 跨语言锁集合，方向相反）：canonical 表就是本文件的
``CONTEXT_MODE_TABLE``；Python 侧穷举断言行为，TS 两份从源码正则抽取分支比对。

🔴 抽取器只认当前的单行习语 ``if (kind === '<kind>' [|| kind === '<kind>']) return '<mode>'``。
若把 TS 函数重构成 switch / 查表对象，本测试会**因抽取失败而红**（不是静默放过）——
这是刻意的：重构者必须回来同步更新抽取器，并顺手核对三张表仍一致。
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Dict, Set

import pytest

from src.agents.trigger import TriggerValidationError

_REPO_ROOT = Path(__file__).resolve().parents[2]
_TS_SITES = {
    "gateway deriveContextMode": (
        _REPO_ROOT / "frontend/src/ai-gateway/agentRun.ts",
        "deriveContextMode",
    ),
    "drawer deriveHeadlessMode": (
        _REPO_ROOT / "frontend/src/shared/components/agents/custom-agent/shared.ts",
        "deriveHeadlessMode",
    ),
}

# ── canonical 表（本测试即 SSoT；改语义先改这里再同步三处源码）─────────────────
CONTEXT_MODE_TABLE: Dict[str, str] = {
    "cron": "cron_headless",
    "schedule": "cron_headless",       # 07-24 schedule-builder：与 cron 同为定时 headless
    "email_filter": "untrusted_trigger",
    "calendar_event_change": "untrusted_trigger",
    "calendar_before_start": "untrusted_trigger",
    # 阶段 0b 预置（harness-expansion epic grill Q10=A）：阶段 2 飞书对话的第四场合。
    # parse_trigger 尚不认识 'im'（保存面在阶段 2 才放开），Python 侧靠 parse 前 peek 派生 ——
    # 当前没有任何行能带这个 kind，映射行 dormant。
    "im": "im_chat",
}

_TRIGGER_PAYLOADS = {
    "cron": {"v": 1, "kind": "cron", "cron": "0 9 * * 1-5", "timezone": "Asia/Shanghai"},
    "schedule": {
        "v": 1, "kind": "schedule",
        "rule": {"freq": "daily", "interval": 1, "weekdays": [], "monthMode": "date",
                 "monthDay": 1, "ordinal": 1, "weekday": 0, "hour": 9, "minute": 0,
                 "clamp": False},
        "anchor": "2026-07-24", "timezone": "Asia/Shanghai",
    },
    "email_filter": {"v": 1, "kind": "email_filter", "subject_pattern": "DMS.*审批"},
    "calendar_event_change": {"v": 1, "kind": "calendar_event_change"},
    "calendar_before_start": {
        "v": 1, "kind": "calendar_before_start", "lead_seconds": 86400,
    },
    "im": {"v": 1, "kind": "im"},
}


def _derive(kind: str) -> str:
    from src.api.routers.agent import _derive_rule_context_mode

    return _derive_rule_context_mode({"trigger_json": json.dumps(_TRIGGER_PAYLOADS[kind])})


# ── Python 侧：穷举断言 ────────────────────────────────────────────────────────

def test_python_table_exhaustive():
    assert set(_TRIGGER_PAYLOADS) == set(CONTEXT_MODE_TABLE)  # 表与样例 payload 同域
    for kind, mode in CONTEXT_MODE_TABLE.items():
        assert _derive(kind) == mode, f"kind={kind}"


def test_python_unknown_kind_fails_closed_at_parse():
    """未知 kind 在 parse_trigger 就拒（400），永远走不到盖章 —— 不存在隐式档位。
    （'im' 是唯一的显式例外：0b 预置的 parse 前 peek，见 CONTEXT_MODE_TABLE 注释。）"""
    from src.api.routers.agent import _derive_rule_context_mode

    with pytest.raises(TriggerValidationError):
        _derive_rule_context_mode({"trigger_json": '{"v":1,"kind":"webhook"}'})


# ── TS 侧：从源码抽取分支集合比对 ──────────────────────────────────────────────

def _extract_ts_table(path: Path, func_name: str) -> Dict[str, Set[str]]:
    """TS 源码 → {context_mode: {kind, ...}}。抽取失败（函数缺失 / 习语变了）→ 断言红。"""
    assert path.exists(), f"TS mirror moved? {path}"
    src = path.read_text(encoding="utf-8")
    m = re.search(rf"function {func_name}\b.*?\n}}", src, re.DOTALL)
    assert m, f"function {func_name} not found in {path.name} — 镜像函数被移动/改名，更新本闸"
    body = m.group(0)
    table: Dict[str, Set[str]] = {}
    for cond, mode in re.findall(r"if\s*\(([^)]*)\)\s*return\s*'([a-z_]+)'", body):
        kinds = re.findall(r"kind\s*===\s*'([a-z_]+)'", cond)
        assert kinds, f"{func_name}: 分支条件抽不出 kind 字面量（习语变了？）: {cond!r}"
        table.setdefault(mode, set()).update(kinds)
    assert table, f"{func_name}: 一条分支都没抽到 —— 习语重构了，更新本闸的抽取器"
    return table


@pytest.mark.parametrize("label", sorted(_TS_SITES))
def test_ts_mirrors_match_canonical_table(label):
    path, func = _TS_SITES[label]
    ts_table = _extract_ts_table(path, func)
    expected: Dict[str, Set[str]] = {}
    for kind, mode in CONTEXT_MODE_TABLE.items():
        expected.setdefault(mode, set()).add(kind)
    assert ts_table == expected, (
        f"{label} 与 canonical 表漂移：ts={ts_table} expected={expected} —— "
        "三处镜像（agent.py / agentRun.ts / shared.ts）必须同批改"
    )


# ── Matters MVP P4 D5：第五 context mode `matter_followup` 的**独立**断言节 ──────────────────
#
# 🔴 它刻意**不进**上面那张 trigger-kind 表：`matter_followup` 不是 trigger 的一种，而是服务端
# spec 上的 `runKind` 盖章字段（`src/matters/run_spec.py`）。Matter 手动跟进的 trigger.kind 恒为
# 'manual'，若走 kind 阶梯会 fail-close 到 untrusted_trigger —— 安全方向没错，但**那一档仍放行
# domain_write**，正是本 mode 要禁掉的东西。`deriveHeadlessMode`（shared.ts，custom-agent 抽屉的
# 展示镜像）同理**不加**这一支：Matter run 不是 custom-agent 规则场景。
#
# 🔴 与上面那张表的物理隔离：runKind 分支在 agentRun.ts 里写成**花括号块**
# （`if (...) {\n return '...'\n}`），因为 `_extract_ts_table` 的习语是 `if (…) return '…'` 单行
# 且**要求**条件里抽得出 `kind === '…'`；单行写法会被它抓到却抽不出 kind → 那张表的闸会误红。
# 块写法对它不可见，本节的抽取器则专抓块写法。两边各自抽取失败都必须红，不许静默跳过。

_AGENT_RUN_TS = _REPO_ROOT / "frontend/src/ai-gateway/agentRun.ts"
_POLICY_TS = _REPO_ROOT / "frontend/src/ai-gateway/tools/policy.ts"
MATTER_FOLLOWUP_MODE = "matter_followup"


def _read(path: Path) -> str:
    assert path.exists(), f"TS 源文件移动了？{path}"
    return path.read_text(encoding="utf-8")


def test_run_kind_branch_precedes_the_whole_trigger_kind_ladder():
    """agentRun.ts：runKind 分支存在，且位于 kind 阶梯**之前**（顺序即语义）。"""
    src = _read(_AGENT_RUN_TS)
    match = re.search(r"function deriveContextMode\b.*?\n}", src, re.DOTALL)
    assert match, "deriveContextMode 不见了 —— 镜像函数被移动/改名，更新本闸"
    body = match.group(0)

    branch = re.search(
        r"if\s*\(\s*spec\.runKind\s*===\s*'(?P<kind>[a-z_]+)'\s*\)\s*\{\s*"
        r"return\s*'(?P<mode>[a-z_]+)'",
        body,
    )
    assert branch, (
        "抽不到 runKind 分支（习语变了？）—— 期望块写法 "
        "`if (spec.runKind === 'matter_followup') { return 'matter_followup' }`；"
        "🔴 别改成单行，那会让上面的 trigger-kind 表抽取器误红"
    )
    assert branch.group("kind") == MATTER_FOLLOWUP_MODE
    assert branch.group("mode") == MATTER_FOLLOWUP_MODE

    ladder = re.search(r"const kind\s*=\s*spec\.trigger", body)
    assert ladder, "kind 阶梯的起点（`const kind = spec.trigger…`）不见了 —— 更新本闸"
    assert branch.start() < ladder.start(), (
        "runKind 分支跑到 kind 阶梯后面去了：Matter run 的 trigger.kind='manual' 会先被阶梯"
        "fail-close 成 untrusted_trigger（那一档放行 domain_write）—— 顺序就是语义"
    )


def test_policy_registers_the_fifth_mode():
    src = _read(_POLICY_TS)
    modes = re.search(r"AGENT_CONTEXT_MODES\s*=\s*\[(.*?)\]", src, re.DOTALL)
    assert modes, "AGENT_CONTEXT_MODES 抽取失败 —— 习语变了，更新本闸"
    names = re.findall(r"'([a-z_]+)'", modes.group(1))
    assert names, "AGENT_CONTEXT_MODES 里一个 mode 都没抽到 —— 抽取器坏了"
    assert MATTER_FOLLOWUP_MODE in names, (
        f"{MATTER_FOLLOWUP_MODE} 不在 AGENT_CONTEXT_MODES 里 —— "
        "normalizeContextMode 会把它 fail-close 成 untrusted_trigger，整个跟进 venue 形同虚设"
    )


def test_matter_followup_matrix_branch_precedes_the_generic_pass():
    """policy.ts：matter_followup 分支必须在「read/domain_write/artifact 全放行」那行**之前**。

    那一行对所有非 manual mode 无条件放行 domain_write；插在它后面 = 分支永不生效、写工具照发。

    0812 owner 拍板后分支体是**块**（read/artifact 恒放行 + web 仅 grant 下放行 + 其余
    `return false`）—— 本闸钉：① 顺序（分支在通用放行行之前）② 分支体提到的 class 恰为
    read/artifact/web ③ web 那行必须 grant 条件（`grants?.web`，不许写成无条件放行）
    ④ 分支体以 `return false` 收尾（domain_write/connector_write/exec/capability_change/
    outbound 在这个 venue 结构性拿不到 —— 「一个写工具都不给」的矩阵侧形态）。
    """
    src = _read(_POLICY_TS)
    match = re.search(r"export function isToolClassAllowedInMode\b.*?\n}", src, re.DOTALL)
    assert match, "isToolClassAllowedInMode 不见了 —— 更新本闸"
    body = match.group(0)

    branch = re.search(
        rf"if\s*\(\s*mode\s*===\s*'{MATTER_FOLLOWUP_MODE}'\s*\)\s*\{{(?P<block>.*?)\n  \}}",
        body,
        re.DOTALL,
    )
    assert branch, f"抽不到 {MATTER_FOLLOWUP_MODE} 的矩阵分支块（习语变了？）—— 更新本闸"
    # 🔴 通用放行行的锚要求 'read' 后紧跟 'domain_write'（分支体内的
    # `toolClass === 'read' || toolClass === 'artifact'` 不许被它误认）。
    generic = re.search(
        r"if\s*\(\s*toolClass\s*===\s*'read'\s*\|\|\s*toolClass\s*===\s*'domain_write'"
        r".*?\)\s*return true",
        body,
        re.DOTALL,
    )
    assert generic, "抽不到 read/domain_write/artifact 通用放行行 —— 更新本闸"
    assert branch.start() < generic.start(), (
        "matter_followup 分支排在通用放行行之后：domain_write 会在它之前被无条件放行，"
        "跟进 run 将拿到全部 Matter 写工具"
    )

    block = branch.group("block")
    allowed = set(re.findall(r"toolClass\s*===\s*'([a-z_]+)'", block))
    assert allowed == {"read", "artifact", "web"}, (
        f"matter_followup 分支提到的 class 集合变了：{sorted(allowed)}"
        "（期望 read + artifact + web —— 多出成员 = 有 venue 放宽没过裁决，少了 = 读面塌了）"
    )
    web_line = re.search(r"toolClass\s*===\s*'web'.*", block)
    assert web_line and "grants?.web" in web_line.group(0), (
        "web 在 matter_followup 分支里必须是 grant 条件放行（`grants?.web === 'gated'/'open'`）"
        "—— 无条件放行 = spec 没授权也注册出网工具"
    )
    assert re.search(r"return false\s*$", block.strip()), (
        "matter_followup 分支体必须以 `return false` 收尾 —— 少了它，未列出的 class 会落进"
        "下面的 grant 阶梯（grantExec 将能在这个 venue 抬起 exec）"
    )


# ── Contact Directory WP7：第六 context mode `contact_governance` 的**独立**断言节 ───────────────
#
# 与上面 matter_followup 那一节同构、同理由：它也不是 trigger 的一种，而是服务端 spec 上的
# `runKind` 盖章字段（`src/contacts/governance.py::assemble_contact_governance_spec`）。治理扫描的
# trigger.kind 是 'schedule'（每日）或 'manual'，走 kind 阶梯会落到 cron_headless /
# untrusted_trigger —— **两档都放行 domain_write**，而「身份字段只能建议、绝不直写」正是这个
# venue 的全部意义。`deriveHeadlessMode`（抽屉展示镜像）同样不加这一支：治理扫描不是
# custom-agent 规则场景。
#
# 🔴 分支体同样是花括号块（单行写法会被上面那张 kind 表的抽取器抓到却抽不出 kind → 误红）。
# 本节的抽取器专抓块写法；抽取失败必须红，不许静默跳过。

_CONTACTS_GOVERNANCE_PY = _REPO_ROOT / "src" / "contacts" / "governance.py"
CONTACT_GOVERNANCE_MODE = "contact_governance"


def test_contact_governance_run_kind_literal_matches_python():
    """TS 的 runKind 字面量 == Python 的 job_type/runKind 常量（跨语言手抄，改一侧必红）。"""
    from src.contacts.governance import CONTACT_GOVERNANCE_JOB_TYPE

    assert CONTACT_GOVERNANCE_JOB_TYPE == CONTACT_GOVERNANCE_MODE
    src = _read(_AGENT_RUN_TS)
    const = re.search(r"CONTACT_GOVERNANCE_RUN_KIND\s*=\s*'([a-z_]+)'", src)
    assert const, "agentRun.ts 的 CONTACT_GOVERNANCE_RUN_KIND 常量抽取失败 —— 更新本闸"
    assert const.group(1) == CONTACT_GOVERNANCE_JOB_TYPE, (
        f"runKind 字面量漂移：TS={const.group(1)!r} Python={CONTACT_GOVERNANCE_JOB_TYPE!r} —— "
        "spec 盖的章与 gateway 认的章不一致 = 治理 run 落回 cron_headless（放行 domain_write）"
    )
    # spec 组装侧确实盖了这个章（防「常量还在、投影里被改掉」）。
    assert '"runKind": CONTACT_GOVERNANCE_JOB_TYPE' in _read(_CONTACTS_GOVERNANCE_PY), (
        "assemble_contact_governance_spec 不再用 CONTACT_GOVERNANCE_JOB_TYPE 盖 runKind —— 更新本闸"
    )


def test_contact_governance_run_kind_branch_precedes_the_whole_trigger_kind_ladder():
    """agentRun.ts：contact_governance 的 runKind 分支存在、块写法、且在 kind 阶梯**之前**。"""
    src = _read(_AGENT_RUN_TS)
    match = re.search(r"function deriveContextMode\b.*?\n}", src, re.DOTALL)
    assert match, "deriveContextMode 不见了 —— 镜像函数被移动/改名，更新本闸"
    body = match.group(0)

    branch = re.search(
        rf"if\s*\(\s*spec\.runKind\s*===\s*'{CONTACT_GOVERNANCE_MODE}'\s*\)\s*\{{\s*"
        rf"return\s*'(?P<mode>[a-z_]+)'",
        body,
    )
    assert branch, (
        "抽不到 contact_governance 的 runKind 分支（习语变了？）—— 期望块写法 "
        "`if (spec.runKind === 'contact_governance') { return 'contact_governance' }`；"
        "🔴 别改成单行，那会让上面的 trigger-kind 表抽取器误红"
    )
    assert branch.group("mode") == CONTACT_GOVERNANCE_MODE

    ladder = re.search(r"const kind\s*=\s*spec\.trigger", body)
    assert ladder, "kind 阶梯的起点（`const kind = spec.trigger…`）不见了 —— 更新本闸"
    assert branch.start() < ladder.start(), (
        "contact_governance 分支跑到 kind 阶梯后面去了：治理扫描的 trigger.kind='schedule' 会先被"
        "阶梯判成 cron_headless（那一档放行 domain_write）—— 顺序就是语义"
    )


def test_policy_registers_the_sixth_mode():
    src = _read(_POLICY_TS)
    modes = re.search(r"AGENT_CONTEXT_MODES\s*=\s*\[(.*?)\]", src, re.DOTALL)
    assert modes, "AGENT_CONTEXT_MODES 抽取失败 —— 习语变了，更新本闸"
    names = re.findall(r"'([a-z_]+)'", modes.group(1))
    assert CONTACT_GOVERNANCE_MODE in names, (
        f"{CONTACT_GOVERNANCE_MODE} 不在 AGENT_CONTEXT_MODES 里 —— normalizeContextMode 会把它"
        "fail-close 成 untrusted_trigger，整个治理 venue 形同虚设（且照样放行 domain_write）"
    )


def test_contact_governance_matrix_branch_precedes_the_generic_pass():
    """policy.ts：contact_governance 分支必须在「read/domain_write/artifact 全放行」那行**之前**。

    本闸钉：① 顺序 ② 分支体提到的 class 恰为 read/artifact（🔴 **没有 web** —— 比
    matter_followup 更紧一档：通讯录扫描不出网）③ artifact 那行必须按**名字**放行
    （`CONTACT_PROPOSE_TOOLS`，不许整类放行 —— 那会把 report_write / matter_update_propose
    一并送进无人值守的扫描）④ 分支体以 `return false` 收尾。
    """
    src = _read(_POLICY_TS)
    match = re.search(r"export function isToolClassAllowedInMode\b.*?\n}", src, re.DOTALL)
    assert match, "isToolClassAllowedInMode 不见了 —— 更新本闸"
    body = match.group(0)

    branch = re.search(
        rf"if\s*\(\s*mode\s*===\s*'{CONTACT_GOVERNANCE_MODE}'\s*\)\s*\{{(?P<block>.*?)\n  \}}",
        body,
        re.DOTALL,
    )
    assert branch, f"抽不到 {CONTACT_GOVERNANCE_MODE} 的矩阵分支块（习语变了？）—— 更新本闸"
    generic = re.search(
        r"if\s*\(\s*toolClass\s*===\s*'read'\s*\|\|\s*toolClass\s*===\s*'domain_write'"
        r".*?\)\s*return true",
        body,
        re.DOTALL,
    )
    assert generic, "抽不到 read/domain_write/artifact 通用放行行 —— 更新本闸"
    assert branch.start() < generic.start(), (
        "contact_governance 分支排在通用放行行之后：domain_write 会在它之前被无条件放行，"
        "治理扫描将拿到全部通讯录/邮件写工具"
    )

    block = branch.group("block")
    allowed = set(re.findall(r"toolClass\s*===\s*'([a-z_]+)'", block))
    assert allowed == {"read", "artifact"}, (
        f"contact_governance 分支提到的 class 集合变了：{sorted(allowed)}"
        "（期望恰为 read + artifact —— 多出成员 = 有 venue 放宽没过裁决，"
        "尤其 'web' 属于「扫描出网」，少了 = 读面塌了）"
    )
    # 🔴 抽到分支体收尾的 `return false` 为止，**不是**抽一行：prettier 会按行宽把
    # `if (…) return …` 折成两行（本仓的 PostToolUse formatter 一碰这个文件就折），
    # 单行正则那时抽到的只有 `toolClass === 'artifact')` —— 闸会因为排版变红，
    # 而真出问题（整类放行）时反而与它无法区分。
    artifact_guard = re.search(
        r"toolClass\s*===\s*'artifact'.*?(?=\n\s*return false)", block, re.DOTALL
    )
    assert artifact_guard and "CONTACT_PROPOSE_TOOLS" in artifact_guard.group(0), (
        "artifact 在 contact_governance 分支里必须**按名字**放行（CONTACT_PROPOSE_TOOLS）"
        "—— 整类放行会把 report_write / matter_update_propose 一并交给无人值守的扫描"
    )
    assert re.search(r"return false\s*$", block.strip()), (
        "contact_governance 分支体必须以 `return false` 收尾 —— 少了它，未列出的 class 会落进"
        "下面的 grant 阶梯（grantExec / grantWeb 将能在这个 venue 抬起 exec / web）"
    )


# ── L4 批次3：`matter_item_run` 的 runKind 分支（**复用**第五个 mode，不是第七个）──────────────
#
# 与上面两节同构、同理由：它也不是 trigger 的一种，而是服务端 spec 上的 runKind 盖章字段
# （`src/matters/run_spec.py::assemble_item_spec`）。行动项派发 run 的 trigger.kind 是 'manual'，
# 走 kind 阶梯会 fail-close 到 untrusted_trigger —— **那一档放行 domain_write**。
#
# 🔴 与前两节的**不同**：这一支不新开 mode，而是断言它落在 `matter_followup` 上。venue 姿态
# 完全一样（无人值守 / 无写 class / 只能提案 / connector 天花板服务端钉死 read），新开一个
# mode 只会把同一行矩阵抄两遍，还把 owner 的 per-venue 规则劈成两半。两个 venue 的隔离靠
# **锚**：各自的交付工具只在自己的锚下注册。
# 🔴 分支体同样是花括号块（单行会被上面那张 kind 表的抽取器抓到却抽不出 kind → 误红）。

MATTER_ITEM_RUN_KIND = "matter_item_run"


def test_item_run_kind_literal_matches_python():
    """TS 的 runKind 字面量 == Python 的 job_type/runKind 常量（跨语言手抄，改一侧必红）。"""
    from src.matters.run_spec import MATTER_ITEM_RUN_KIND as PY_KIND
    from src.matters.service import MATTER_ITEM_RUN_JOB_TYPE
    from src.sync.async_jobs import AsyncJobRepository

    assert PY_KIND == MATTER_ITEM_RUN_KIND == MATTER_ITEM_RUN_JOB_TYPE
    # job_type 也必须在 agent 族里，否则 worker 根本 claim 不到这条 job。
    assert MATTER_ITEM_RUN_JOB_TYPE in AsyncJobRepository.AGENT_JOB_TYPES
    src = _read(_AGENT_RUN_TS)
    const = re.search(r"MATTER_ITEM_RUN_KIND\s*=\s*'([a-z_]+)'", src)
    assert const, "agentRun.ts 的 MATTER_ITEM_RUN_KIND 常量抽取失败 —— 更新本闸"
    assert const.group(1) == PY_KIND, (
        f"runKind 字面量漂移：TS={const.group(1)!r} Python={PY_KIND!r} —— "
        "spec 盖的章与 gateway 认的章不一致 = 派发 run 落回 untrusted_trigger（放行 domain_write）"
    )
    # spec 组装侧确实盖了这个章（防「常量还在、投影里被改掉」）。
    assert '"runKind": MATTER_ITEM_RUN_KIND' in _read(
        _REPO_ROOT / "src" / "matters" / "run_spec.py"
    ), "assemble_item_spec 不再用 MATTER_ITEM_RUN_KIND 盖 runKind —— 更新本闸"


def test_item_run_kind_branch_maps_to_matter_venue_before_the_ladder():
    """agentRun.ts：item run 分支存在、块写法、落 matter_followup、且在 kind 阶梯**之前**。"""
    src = _read(_AGENT_RUN_TS)
    match = re.search(r"function deriveContextMode\b.*?\n}", src, re.DOTALL)
    assert match, "deriveContextMode 不见了 —— 镜像函数被移动/改名，更新本闸"
    body = match.group(0)

    branch = re.search(
        rf"if\s*\(\s*spec\.runKind\s*===\s*'{MATTER_ITEM_RUN_KIND}'\s*\)\s*\{{\s*"
        rf"return\s*'(?P<mode>[a-z_]+)'",
        body,
    )
    assert branch, (
        "抽不到 matter_item_run 的 runKind 分支（习语变了？）—— 期望块写法 "
        "`if (spec.runKind === 'matter_item_run') { return 'matter_followup' }`；"
        "🔴 别改成单行，那会让上面的 trigger-kind 表抽取器误红"
    )
    assert branch.group("mode") == MATTER_FOLLOWUP_MODE, (
        "行动项派发 run 必须落在 matter_followup venue 上：换成别的 mode 要先补一整行矩阵"
        "（policy.ts）+ connector 天花板（src/connectors/service.py），少一处就是放宽"
    )

    ladder = re.search(r"const kind\s*=\s*spec\.trigger", body)
    assert ladder, "kind 阶梯的起点（`const kind = spec.trigger…`）不见了 —— 更新本闸"
    assert branch.start() < ladder.start(), (
        "matter_item_run 分支跑到 kind 阶梯后面去了：它的 trigger.kind='manual' 会先被阶梯"
        "fail-close 成 untrusted_trigger（那一档放行 domain_write）—— 顺序就是语义"
    )


def test_item_run_spec_allowed_tools_are_forced_empty():
    """agentRun.ts：item run 的 allowedTools 与另外两个无人值守 venue 一样被 FORCE 成 []。"""
    src = _read(_AGENT_RUN_TS)
    match = re.search(
        r"const allowedRaw: unknown =(?P<expr>.*?)\n\s*//", src, re.DOTALL
    )
    assert match, "allowedRaw 的 FORCE-[] 三元式抽取失败 —— 习语变了，更新本闸"
    expr = match.group("expr")
    assert "MATTER_ITEM_RUN_KIND" in expr, (
        "matter_item_run 不在 FORCE-[] 名单里 —— 一份被篡改/过时的 spec 就能把矩阵放行的工具"
        "经 wrap belt 的 `keep.has(name)` 拉回一个无人值守的 run"
    )


def test_matter_venue_admits_artifact_by_name_including_item_report():
    """policy.ts：matter_followup 的 artifact 仍是**按名字**放行，且名单含两条交付通道。"""
    src = _read(_POLICY_TS)
    match = re.search(r"export function isToolClassAllowedInMode\b.*?\n}", src, re.DOTALL)
    assert match, "isToolClassAllowedInMode 不见了 —— 更新本闸"
    branch = re.search(
        rf"if\s*\(\s*mode\s*===\s*'{MATTER_FOLLOWUP_MODE}'\s*\)\s*\{{(?P<block>.*?)\n  \}}",
        match.group(0),
        re.DOTALL,
    )
    assert branch, "抽不到 matter_followup 的矩阵分支块 —— 更新本闸"
    artifact_guard = re.search(
        r"toolClass\s*===\s*'artifact'.*?(?=\n\s*if\s*\(\s*toolClass\s*===\s*'web')",
        branch.group("block"),
        re.DOTALL,
    )
    assert artifact_guard and "MATTER_RUN_ARTIFACT_TOOLS" in artifact_guard.group(0), (
        "artifact 在 matter_followup 分支里必须**按名字**放行（MATTER_RUN_ARTIFACT_TOOLS）"
        "—— 整类放行会把 report_write（本地写）一并交给无人值守的 run"
    )
    names = re.search(
        r"MATTER_RUN_ARTIFACT_TOOLS[^=]*=\s*new Set\(\[(?P<members>.*?)\]\)", src, re.DOTALL
    )
    assert names, "MATTER_RUN_ARTIFACT_TOOLS 抽取失败 —— 习语变了，更新本闸"
    assert {"MATTER_RUN_PROPOSE_TOOL", "MATTER_ITEM_REPORT_TOOL", "TEAMS_PROPOSE_TOOL"} == set(
        re.findall(r"[A-Z][A-Z0-9_]+", names.group("members"))
    ), (
        "matter venue 的 artifact 名单变了：期望恰为三条交付通道（跟进提案 + 行动项交付 + Teams 回复提案）"
        "—— 多一个成员就是多一条无人值守的写通道"
    )


def test_item_read_face_and_policy_guard_computer_use_strictly():
    """WS-5 Belt 1/2 跨语言结构 pin：
    1) agentRun.ts::itemReadFace 仅在 isMatterItemComputerUseEnabled(ctx.modeGrants) 下放行 computer_use_run；
       matterReadFace / contactReadFace 绝不放行 computer_use_run；
    2) policy.ts::isToolClassAllowedInMode 对 matter_followup + exec 仍恒返 False。
    """
    agent_src = _read(_AGENT_RUN_TS)
    matter_block = re.search(
        r"if \(matterReadFace\)\s*\{(?P<body>.*?)^\s*continue\s*\}",
        agent_src,
        re.DOTALL | re.MULTILINE,
    )
    assert matter_block and "computer_use_run" not in matter_block.group("body")

    item_block = re.search(
        r"if \(itemReadFace\)\s*\{(?P<body>.*?)^\s*continue\s*\}",
        agent_src,
        re.DOTALL | re.MULTILINE,
    )
    assert item_block, "agentRun.ts itemReadFace 分支抽取失败"
    item_body = item_block.group("body")
    assert "name === 'computer_use_run'" in item_body
    assert "isMatterItemComputerUseEnabled(ctx.modeGrants)" in item_body
    for forbidden in ("run_command", "file_write", "file_read"):
        assert forbidden not in item_body

    contact_block = re.search(
        r"if \(contactReadFace\)\s*\{(?P<body>.*?)^\s*continue\s*\}",
        agent_src,
        re.DOTALL | re.MULTILINE,
    )
    assert contact_block and "computer_use_run" not in contact_block.group("body")

    policy_src = _read(_POLICY_TS)
    exec_fn = re.search(
        r"export function isToolClassAllowedInMode\b.*?\n}", policy_src, re.DOTALL
    )
    assert exec_fn, "isToolClassAllowedInMode 抽取失败"
    mf_branch = re.search(
        rf"if\s*\(\s*mode\s*===\s*'{MATTER_FOLLOWUP_MODE}'\s*\)\s*\{{(?P<block>.*?)\n  \}}",
        exec_fn.group(0),
        re.DOTALL,
    )
    assert mf_branch and "computer_use_run" not in mf_branch.group("block")
    assert re.search(r"return false\s*$", mf_branch.group("block").strip())
