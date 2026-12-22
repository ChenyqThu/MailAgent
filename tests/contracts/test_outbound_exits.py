"""后端外发调用点白名单快照（R3-OUT）。

会到达别人那里的动作（发信、回复会议邀请、新建 / 改 / 删有与会者的会议）只能从已登记的
调用点发出。这里用 ast 扫 ``src/**/*.py``，收集两类节点：

- 对 ``OUTBOUND_METHODS`` 里方法的调用；
- 作为 ``asyncio.to_thread`` 第一个实参的同名引用（``svc.send`` 这种）。

``send`` 太常见（httpx、websocket 都有），只认接收者名字带 svc / service 的。
豁免：``src/mail/backend/*`` 内部的 ``smtp_send``（发信后端自身）；
``src/calendar_sync/service.py`` 对 writer 的调用（日历服务层的内部实现）。

白名单就是现状快照：新增一条外发路径、或者某个调用点的次数变了，测试都会红，
改白名单时写清楚它有没有经过撤销窗口。
"""

from __future__ import annotations

import ast
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "src"

OUTBOUND_METHODS = frozenset(
    {
        "send",
        "send_email",
        "smtp_send",
        "send_itip_reply_smtp",
        "schedule_send",
        "send_rsvp",
        "create_event",
        "update_event",
        "update_occurrence",
        "split_series",
        "delete_event",
    }
)

#: 进了延迟队列（撤销窗口内可撤回），或就是到点发出的队列本身。
QUEUED = "queued"
#: 后端立即执行；界面在调用之前已经过了撤销窗口（前端 pushCalendarUndo / deferCommit）。
UNDO_IN_CALLER = "undo_in_caller"
#: 立即外发，没有撤销窗口。是否改走队列待 owner 定（decisions.md 第三轮「外发出口」）。
PENDING_OWNER = "pending_owner"
#: 命令行带 --yes 显式确认，不在界面约定范围内。
CLI_CONFIRMED = "cli_confirmed"
#: 服务层内部转调，真正的入口在上面几类里。
IMPLEMENTATION = "implementation"

STATUSES = frozenset({QUEUED, UNDO_IN_CALLER, PENDING_OWNER, CLI_CONFIRMED, IMPLEMENTATION})

#: 「文件::所在函数::调用」→（出现次数，状态，说明）
WHITELIST: dict[str, tuple[int, str, str]] = {
    # ── HTTP：撰写发送 ──────────────────────────────────────────────────────────
    "src/api/routers/email.py::compose_send::svc.schedule_send": (
        1, QUEUED, "POST /email/send 带 delaySeconds：进 10 秒撤销发送队列（前端恒带）"),
    "src/api/routers/email.py::compose_send::svc.send": (
        1, PENDING_OWNER, "POST /email/send 不带 delaySeconds 的立即分支；前端不走，接口仍开放"),
    "src/api/routers/email.py::send_approved::svc.schedule_send": (
        1, QUEUED, "POST /email/send-approved 带 delaySeconds：AI 代发进 10 秒队列"),
    "src/api/routers/email.py::send_approved::svc.send": (
        1, PENDING_OWNER, "POST /email/send-approved 不带 delaySeconds 的立即分支"),
    "src/matters/item_draft_send.py::_queue_email::svc.schedule_send": (
        1, QUEUED, "POST /assistant/item-drafts/{id}/send：用户在界面上按发送，恒进 10 秒队列"),
    # ── HTTP：日历写入（界面经 pushCalendarUndo 8 秒后调用；AI 对话的 by-uid 调用立即执行）──
    "src/api/routers/calendar.py::create_event::svc.create_event": (
        1, UNDO_IN_CALLER, "有与会者的新建由界面 pushCalendarUndo 延迟提交"),
    "src/api/routers/calendar.py::_update_event_impl::svc.split_series": (
        1, PENDING_OWNER, "表单编辑有与会者的会议立即保存；AI calendar_event_reschedule 批准后立即执行"),
    "src/api/routers/calendar.py::_update_event_impl::svc.update_occurrence": (
        1, PENDING_OWNER, "同上；拖拽改期经 pushCalendarUndo"),
    "src/api/routers/calendar.py::_update_event_impl::svc.update_event": (
        1, PENDING_OWNER, "同上；拖拽改期经 pushCalendarUndo"),
    "src/api/routers/calendar.py::_delete_event_impl::svc.delete_event": (
        1, PENDING_OWNER, "界面删除经 pushCalendarUndo；AI calendar_event_delete 批准后立即执行"),
    "src/api/routers/calendar.py::_event_rsvp_impl::svc.send_rsvp": (
        1, PENDING_OWNER, "界面回复邀请经 deferCommit；AI calendar_event_rsvp 批准后立即发出"),
    # ── 外部 MCP / Agent 工具 ─────────────────────────────────────────────────────
    "src/skills/builtin/email.py::_email_send::svc.send": (
        1, PENDING_OWNER, "外部 MCP mailagent_email_send：SMTP 立即发出，不进 10 秒队列（维持现状，待定）"),
    "src/skills/builtin/calendar.py::_calendar_event_rsvp::ctx.calendar_service.send_rsvp": (
        1, PENDING_OWNER, "MCP calendar_event_rsvp 立即发出"),
    "src/skills/builtin/calendar.py::_calendar_event_reschedule::svc.update_occurrence": (
        1, PENDING_OWNER, "MCP reschedule 单场"),
    "src/skills/builtin/calendar.py::_calendar_event_reschedule::svc.update_event": (
        1, PENDING_OWNER, "MCP reschedule 系列"),
    "src/skills/builtin/calendar.py::_calendar_event_delete::ctx.calendar_service.delete_event": (
        1, PENDING_OWNER, "MCP calendar_event_delete"),
    # ── 命令行 ───────────────────────────────────────────────────────────────────
    "src/cli/commands/email.py::email_send::svc.send": (1, CLI_CONFIRMED, "mailagent email send --yes"),
    "src/cli/commands/calendar.py::calendar_rsvp::svc.send_rsvp": (1, CLI_CONFIRMED, "calendar rsvp"),
    "src/cli/commands/calendar.py::calendar_create::svc.create_event": (1, CLI_CONFIRMED, "calendar create"),
    "src/cli/commands/calendar.py::calendar_update::svc.split_series": (1, CLI_CONFIRMED, "calendar update"),
    "src/cli/commands/calendar.py::calendar_update::svc.update_occurrence": (1, CLI_CONFIRMED, "calendar update"),
    "src/cli/commands/calendar.py::calendar_update::svc.update_event": (1, CLI_CONFIRMED, "calendar update"),
    "src/cli/commands/calendar.py::calendar_delete::svc.delete_event": (1, CLI_CONFIRMED, "calendar delete"),
    # ── 队列与实现层 ─────────────────────────────────────────────────────────────
    "src/services/scheduled_send.py::ScheduledSendWorker._send::svc.send": (
        1, QUEUED, "撤销发送队列到点发出"),
    "src/services/mail_write.py::MailWriteService.send::self._ctx.backend.send_email": (
        1, IMPLEMENTATION, "MailWriteService.send 转给邮件后端"),
    "src/calendar_sync/rsvp.py::send_rsvp::send_itip_reply_smtp": (
        1, IMPLEMENTATION, "CalendarService.send_rsvp 的 SMTP 回复实现"),
}


def _dotted(node: ast.AST) -> str:
    parts: list[str] = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    if isinstance(node, ast.Name):
        parts.append(node.id)
    elif isinstance(node, ast.Call):
        parts.append(_dotted(node.func))
    else:
        parts.append(type(node).__name__)
    return ".".join(reversed(parts))


def _counts(attr: ast.Attribute) -> bool:
    if attr.attr not in OUTBOUND_METHODS:
        return False
    if attr.attr != "send":
        return True
    receiver = _dotted(attr.value).rsplit(".", 1)[-1].lower()
    return "svc" in receiver or "service" in receiver


def _exempt(rel: str, callee: str) -> bool:
    if rel.startswith("src/mail/backend/") and callee == "smtp_send":
        return True
    if rel == "src/calendar_sync/service.py" and callee.split(".")[0] == "writer":
        return True
    return False


class _Collector(ast.NodeVisitor):
    def __init__(self, rel: str, out: Counter[str]) -> None:
        self.rel = rel
        self.out = out
        self.scope: list[str] = []

    def _scoped(self, node: ast.AST) -> None:
        self.scope.append(node.name)  # type: ignore[attr-defined]
        self.generic_visit(node)
        self.scope.pop()

    visit_FunctionDef = _scoped
    visit_AsyncFunctionDef = _scoped
    visit_ClassDef = _scoped

    def _record(self, callee: str) -> None:
        if not _exempt(self.rel, callee):
            self.out[f"{self.rel}::{'.'.join(self.scope)}::{callee}"] += 1

    def visit_Call(self, node: ast.Call) -> None:
        func = node.func
        if isinstance(func, ast.Attribute) and _counts(func):
            self._record(_dotted(func))
        elif isinstance(func, ast.Name) and func.id in OUTBOUND_METHODS - {"send"}:
            self._record(func.id)
        if isinstance(func, ast.Attribute) and func.attr == "to_thread" and node.args:
            target = node.args[0]
            if isinstance(target, ast.Attribute) and _counts(target):
                self._record(_dotted(target))
            elif isinstance(target, ast.Name) and target.id in OUTBOUND_METHODS - {"send"}:
                self._record(target.id)
        self.generic_visit(node)


def _scan() -> Counter[str]:
    found: Counter[str] = Counter()
    for path in sorted(SRC.rglob("*.py")):
        rel = path.relative_to(ROOT).as_posix()
        _Collector(rel, found).visit(ast.parse(path.read_text(encoding="utf-8"), rel))
    return found


def test_scan_canary() -> None:
    found = _scan()
    # 扫描本身坏了时先在这里红，而不是空集合假绿。
    assert found["src/api/routers/email.py::compose_send::svc.schedule_send"] == 1
    assert "src/api/ssrf.py::pinned_send::client.send" not in found, "send 只认 svc / service 接收者"


def test_whitelist_entries_are_well_formed() -> None:
    for key, (count, status, note) in WHITELIST.items():
        assert count >= 1 and status in STATUSES and note.strip(), key


def test_outbound_call_sites_match_the_whitelist() -> None:
    found = _scan()
    expected = {key: count for key, (count, _, _) in WHITELIST.items()}
    new = sorted(key for key in found if key not in expected)
    assert not new, (
        "发现没登记的外发调用点。会到达别人那里的动作要先进撤销窗口（R3-OUT）；"
        "确实要加时，把它写进 WHITELIST 并注明状态：\n" + "\n".join(f"  {key}" for key in new)
    )
    gone = sorted(key for key in expected if key not in found)
    assert not gone, "这些调用点已经不在了，请从 WHITELIST 删掉：\n" + "\n".join(f"  {k}" for k in gone)
    changed = sorted(
        f"{key}：白名单 {expected[key]} 次，实际 {found[key]} 次"
        for key in expected
        if found[key] != expected[key]
    )
    assert not changed, "调用次数变了，请核对后更新 WHITELIST：\n" + "\n".join(changed)
