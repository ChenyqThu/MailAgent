"""Tests for src.reports（报告 Agent 系统：models / data / store / assembler / summarizer / worker）。

建临时 SQLite（SyncStore 建 email_metadata + 种子 agent，LLMProcessingStore 建
llm_processing），直接 INSERT fixture rows。LLM 全 mock（不烧 token）。
"""

from __future__ import annotations

import asyncio
import json
import sqlite3
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from src.chat.group_limits import MAIN_AGENT_MEMBER_ID, MATTER_FOLLOWUP_MEMBER_ID
from src.llm_agent.client import LLMResult
from src.llm_agent.store import LLMProcessingStore
from src.mail.sync_store import SyncStore
from src.reports import data as rdata
from src.reports import models as m
from src.reports.assembler import assemble_fallback_doc, assemble_report_doc
from src.reports.store import ReportStore, ReservedAgentIdError
from src.reports.summarizer import (
    _FIXED_RULES,
    REPORT_TOOL_SCHEMA,
    ReportDraft,
    _build_system,
    _build_system_agentic,
    _build_user_agentic,
    _parse,
)
from src.reports.agent_tools import build_report_tools
from src.reports.worker import (
    _daily_window,
    _due_occurrence,
    _period_bounds,
    _sum_counts,
    run_report_once,
    tick_loop,
)

_BJ = timezone(timedelta(hours=8))
_NOW = datetime(2026, 6, 2, 9, 5, 0, tzinfo=_BJ)  # 周二 09:05


@pytest.fixture
def db(tmp_path: Path) -> Path:
    p = tmp_path / "t.db"
    SyncStore(str(p))            # email_metadata + report_agent(种子) + report
    LLMProcessingStore(str(p))   # llm_processing
    return p


def _iso(hours_ago: float) -> str:
    return (_NOW - timedelta(hours=hours_ago)).isoformat()


def _insert(
    db: Path,
    iid: int,
    *,
    subject: str = "S",
    sender: str = "a@x.com",
    sender_name: str = "A",
    hours_ago: float = 1,
    is_read: int = 0,
    is_flagged: int = 0,
    is_pinned: int = 0,
    mailbox: str = "收件箱",
    thread_id: str | None = None,
    notion_page_id: str | None = "page-x",
    labels: dict | None = None,
) -> None:
    now = time.time()
    conn = sqlite3.connect(str(db))
    conn.execute(
        """
        INSERT INTO email_metadata
            (internal_id, subject, sender, sender_name, date_received, mailbox,
             is_read, is_flagged, is_pinned, thread_id, sync_status, notion_page_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'synced', ?, ?, ?)
        """,
        (iid, subject, sender, sender_name, _iso(hours_ago), mailbox,
         is_read, is_flagged, is_pinned, thread_id, notion_page_id, now, now),
    )
    if labels is not None:
        conn.execute(
            "INSERT INTO llm_processing (internal_id, status, labels_json, created_at, updated_at) "
            "VALUES (?, 'success', ?, ?, ?)",
            (iid, json.dumps(labels, ensure_ascii=False), now, now),
        )
    conn.commit()
    conn.close()


def _labels(priority="🟡 重要", action="需要回复", category="📊 项目管理", ai_summary="摘要"):
    return {"priority": priority, "action_type": action, "category": category, "ai_summary": ai_summary}


# ============================================================
# models
# ============================================================

class TestModels:
    def test_notion_url(self):
        assert m.notion_url("ab-cd-ef") == "https://www.notion.so/abcdef"
        assert m.notion_url(None) is None

    def test_email_item_omits_empty_keeps_source(self):
        b = m.email_item(internal_id=7, subject="S", sender_name="A", time="t")
        assert b["type"] == "email_item" and b["internal_id"] == 7
        assert "category" not in b and "priority" not in b  # 空字段省略
        assert b["source"]["app_deeplink"] == "mailagent://email/7"
        assert b["source"]["notion_url"] is None

    def test_section_summary_optional(self):
        # 无 summary → 省略（向后兼容）；有 summary → 带上。
        assert "summary" not in m.section("a", "T")
        s = m.section("a", "T", summary="本组 [x](#email-1) 待办。")
        assert s["summary"] == "本组 [x](#email-1) 待办。"

    def test_reportdoc_to_dict_and_headline(self):
        doc = m.ReportDoc(
            agent_id="a", cadence="daily", report_date="2026-06-02",
            window_start="s", window_end="e", generated_at="g", model="mk",
            blocks=[m.header("邮件日报"), m.overview("今天 3 封紧急。"), m.divider()],
        )
        d = doc.to_dict()
        assert d["version"] == 1 and d["window"] == {"start": "s", "end": "e"}
        assert d["cadence"] == "daily" and len(d["blocks"]) == 3
        assert doc.derive_headline() == "今天 3 封紧急。"  # overview 优先


# ============================================================
# data
# ============================================================

class TestData:
    def test_fetch_reads_labels_and_sender(self, db: Path):
        _insert(db, 1, subject="预算", sender="gary@x.com", sender_name="Gary", labels=_labels())
        briefs = rdata.fetch_report_briefs(str(db), now=_NOW)
        assert len(briefs) == 1
        b = briefs[0]
        assert b.internal_id == 1 and b.subject == "预算"
        assert b.sender_addr == "gary@x.com" and b.sender_name == "Gary"
        assert b.priority == "🟡 重要" and b.action_type == "需要回复"
        assert b.notion_page_id == "page-x"

    def test_fetch_window_filter(self, db: Path):
        _insert(db, 1, hours_ago=1)     # 窗口内
        _insert(db, 2, hours_ago=48)    # 窗口外（24h）
        briefs = rdata.fetch_report_briefs(str(db), window_hours=24, now=_NOW)
        assert [b.internal_id for b in briefs] == [1]

    def test_drafts_excluded(self, db: Path):
        """草稿不进报告：窗口查询 + 置顶补充都排除草稿 mailbox。"""
        _insert(db, 1, hours_ago=1)                                   # 收件箱 ✓
        _insert(db, 2, hours_ago=1, mailbox="草稿箱")                  # 窗口内草稿 ✗
        _insert(db, 3, hours_ago=999, mailbox="草稿箱", is_pinned=1)   # 置顶草稿 ✗
        briefs = rdata.fetch_report_briefs(str(db), window_hours=24, now=_NOW)
        assert [b.internal_id for b in briefs] == [1]

    def test_grouping_rules(self, db: Path):
        # attention: 🟡重要 + 需要回复
        _insert(db, 1, labels=_labels(priority="🟡 重要", action="需要回复"))
        # fyi: 仅供参考
        _insert(db, 2, labels=_labels(priority="🟢 一般", action="仅供参考", category="🌐 外部沟通"))
        # fyi: 系统通知
        _insert(db, 3, labels=_labels(priority="🟢 一般", action="需要回复", category="🔔 系统通知"))
        # handled: 🟢一般 + 需要回复（非 urgent priority → 非 attention；非 fyi）
        _insert(db, 4, labels=_labels(priority="🟢 一般", action="需要回复", category="📊 项目管理"))
        # 🔴紧急 + 仅供参考 → fyi（不是 attention，因为 action 非 NEEDS_FLAG）
        _insert(db, 5, labels=_labels(priority="🔴 紧急", action="仅供参考", category="📊 项目管理"))
        briefs = rdata.fetch_report_briefs(str(db), now=_NOW)
        g = rdata.group_for_report(briefs)
        assert {b.internal_id for b in g["attention"]} == {1}
        assert {b.internal_id for b in g["fyi"]} == {2, 3, 5}
        assert {b.internal_id for b in g["handled"]} == {4}
        # 互斥：每封只在一组
        allids = [b.internal_id for grp in g.values() for b in grp]
        assert sorted(allids) == [1, 2, 3, 4, 5]

    def test_counts(self, db: Path):
        _insert(db, 1, is_read=0, labels=_labels(priority="🟡 重要", action="需要回复"))  # attention+unread
        _insert(db, 2, is_read=1, labels=_labels(priority="🟢 一般", action="仅供参考"))  # read
        _insert(db, 3, is_read=0, labels=None)  # 无 label → ai_handled 不计
        c = rdata.compute_report_counts(rdata.fetch_report_briefs(str(db), now=_NOW))
        assert c["total"] == 3 and c["unread"] == 2
        assert c["urgent"] == 1 and c["todo"] == 1
        assert c["ai_handled"] == 2  # 1,2 有 priority；3 无

    def test_sent_brought_in_replied_derived(self, db: Path):
        # 收件箱：紧急 + 需回复（thread t1）
        _insert(db, 1, thread_id="t1", labels=_labels(priority="🔴 紧急", action="需要回复"))
        # 同 thread 的发件箱回复（更晚 0.5h）→ 推出 replied；发件箱带入但不算收件条目
        _insert(db, 2, mailbox="发件箱", thread_id="t1", hours_ago=0.5)
        briefs = rdata.fetch_report_briefs(str(db), now=_NOW)
        inbound = [b for b in briefs if not b.is_outbound]
        outbound = [b for b in briefs if b.is_outbound]
        assert [b.internal_id for b in inbound] == [1]   # 发件箱不算收件条目
        assert [b.internal_id for b in outbound] == [2]  # 发件箱带入（供统计/上下文）
        assert inbound[0].replied is True                # 同 thread 有更晚发件箱邮件 → 已回复
        assert rdata.is_attention(inbound[0]) is False   # 已回复 → 不再算待办
        c = rdata.compute_report_counts(briefs)
        assert c["replied"] == 1 and c["urgent"] == 0
        assert c["sent"] == 1 and c["total"] == 1        # total 只数收件；sent 数发件箱

    def test_pinned_always_included(self, db: Path):
        # 置顶邮件在窗口外（48h 前）+ 非 urgent → 仍固定带入且算「需关注」
        _insert(db, 1, hours_ago=48, is_pinned=1,
                labels=_labels(priority="🟢 一般", action="仅供参考"))
        # 普通窗口外邮件（无置顶）→ 不带入
        _insert(db, 2, hours_ago=48, labels=_labels())
        briefs = rdata.fetch_report_briefs(str(db), window_hours=24, now=_NOW)
        assert {b.internal_id for b in briefs} == {1}    # 仅置顶的固定带入
        assert briefs[0].is_pinned is True
        assert rdata.is_attention(briefs[0]) is True     # 置顶（未回复）→ 需关注
        # 已回复的置顶不再算待办
        briefs[0].replied = True
        assert rdata.is_attention(briefs[0]) is False

    def test_flag_status_in_brief(self, db: Path):
        _insert(db, 1, is_flagged=1, labels=_labels())
        b = rdata.fetch_report_briefs(str(db), now=_NOW)[0]
        assert b.is_flagged is True and b.replied is False


# ============================================================
# 线程分组（07-21：日报按事件串联）
# ============================================================


class TestThreadGrouping:
    def test_full_history_status_outside_window(self, db: Path):
        # owner 案例：7-13 已回，7-20/21 对方再来信 —— 历史回复在 24h 窗口外，
        # 线程状态必须按**全历史**算出「你最后回复于」；per-email replied 仍严格 False。
        _insert(db, 1, thread_id="t1", hours_ago=200, subject="网安一体机", labels=_labels())
        _insert(db, 2, mailbox="发件箱", thread_id="t1", hours_ago=190, subject="Re: 网安一体机")
        _insert(db, 3, thread_id="t1", hours_ago=2, subject="Re: 网安一体机",
                labels=_labels(priority="🔴 紧急"))
        briefs = rdata.fetch_report_briefs(str(db), now=_NOW)
        assert [b.internal_id for b in briefs] == [3]     # 窗口内只有对方新来信
        assert briefs[0].replied is False                 # 严格语义：发件早于这一封
        g = rdata.build_thread_groups(str(db), briefs)[0]
        assert g.replied_by_me is True                    # 全历史软信号：你回过
        assert g.latest_is_outbound is False              # 对方又来信 → 球在你这
        assert g.last_sent_at is not None
        assert g.last_inbound_at > g.last_sent_at

    def test_group_mixed_direction_sorted_and_counts(self, db: Path):
        _insert(db, 1, thread_id="t1", hours_ago=5, labels=_labels())
        _insert(db, 2, mailbox="发件箱", thread_id="t1", hours_ago=4)
        _insert(db, 3, thread_id="t1", hours_ago=1, labels=_labels())
        _insert(db, 4, hours_ago=3, labels=_labels())      # 无 thread_id 单封
        briefs = rdata.fetch_report_briefs(str(db), now=_NOW)
        groups = rdata.build_thread_groups(str(db), briefs)
        tg = next(g for g in groups if g.thread_id == "t1")
        assert [b.internal_id for b in tg.emails] == [1, 2, 3]  # 收发混合按真实时刻升序
        assert tg.inbound_count == 2 and tg.outbound_count == 1
        solos = [g for g in groups if g.thread_id == ""]
        assert len(solos) == 1 and solos[0].emails[0].internal_id == 4

    def test_latest_is_outbound_ball_kicked(self, db: Path):
        # 我方最后发言（全历史最新一封是发件）→ latest_is_outbound=True。
        _insert(db, 1, thread_id="t1", hours_ago=5, labels=_labels())
        _insert(db, 2, mailbox="发件箱", thread_id="t1", hours_ago=1)
        briefs = rdata.fetch_report_briefs(str(db), now=_NOW)
        g = next(g for g in rdata.build_thread_groups(str(db), briefs) if g.thread_id == "t1")
        assert g.latest_is_outbound is True and g.replied_by_me is True


# ============================================================
# store
# ============================================================

class TestStore:
    def test_agent_seed_and_patch_whitelist(self, db: Path):
        store = ReportStore(str(db))
        a = store.get_agent("daily_email_digest")
        assert a is not None and a["title"] == "邮件日报" and a["enabled"] == 0
        upd = store.update_agent("daily_email_digest",
                                 {"enabled": 1, "prompt": "P", "id": "HACK", "evil": 1})
        assert upd["enabled"] == 1 and upd["prompt"] == "P"
        assert upd["id"] == "daily_email_digest"  # 主键不被 patch

    def test_search_agent_seed_v26(self, db: Path):
        """v26 migration 播种 type='search' 行：enabled=1, model/prompt NULL,
        tools_json=['email_search_fulltext']。"""
        store = ReportStore(str(db))
        a = store.get_agent("email_search_agent")
        assert a is not None
        assert a["type"] == "search"
        assert a["enabled"] == 1
        assert a["title"] == "邮件搜索"
        assert a["model"] is None and a["prompt"] is None
        assert json.loads(a["tools_json"]) == ["email_search_fulltext"]

    def test_search_agent_resolve_no_report_defaults(self, db: Path):
        """seeded search agent 经 wire.resolve_agent 投影：prompt/model 不泄漏 report 默认
        （type 门控），tools_json 投影成数组。"""
        from src.reports import wire

        store = ReportStore(str(db))
        out = wire.resolve_agent(store.get_agent("email_search_agent"))
        assert out["type"] == "search"
        assert out["prompt"] == ""  # 不回退 get_default_prompt
        assert out["model"] == ""  # 不回退 DEFAULT_REPORT_MODEL
        assert out["tools_json"] == ["email_search_fulltext"]

    def test_report_agent_resolve_keeps_defaults(self, db: Path):
        """report 路径逐字节不变：prompt/model NULL → 仍回填 report 默认（非空）。"""
        from src.reports import wire
        from src.reports.summarizer import DEFAULT_REPORT_MODEL

        store = ReportStore(str(db))
        store.create_agent("plain_report", type="report", title="R")
        out = wire.resolve_agent(store.get_agent("plain_report"))
        assert out["type"] == "report"
        assert isinstance(out["prompt"], str) and len(out["prompt"]) > 0
        assert out["model"] == DEFAULT_REPORT_MODEL

    def test_search_agent_seed_idempotent(self, db: Path):
        """重跑 _init_database (migration) 不重复播种 + 不覆盖用户改过的字段。"""
        import sqlite3 as _sq

        store = ReportStore(str(db))
        # 用户改 model + 禁用
        store.update_agent("email_search_agent", {"model": "gpt-5.5", "enabled": 0})
        # 重跑迁移（同库 init）
        SyncStore(str(db))
        # 仍只一行 + 用户改动未被 INSERT OR IGNORE 覆盖
        conn = _sq.connect(str(db))
        n = conn.execute(
            "SELECT COUNT(*) FROM report_agent WHERE id = 'email_search_agent'"
        ).fetchone()[0]
        ver = conn.execute("SELECT value FROM sync_state WHERE key='db_version'").fetchone()[0]
        conn.close()
        assert n == 1
        assert int(ver) == SyncStore.DB_VERSION  # migration 把库带到当前版本（钉常量不硬编码）
        a = store.get_agent("email_search_agent")
        assert a["model"] == "gpt-5.5" and a["enabled"] == 0  # 用户改动保留

    def test_create_agent_and_conflict(self, db: Path):
        store = ReportStore(str(db))
        a = store.create_agent(
            "custom_search", type="search", title="My Search", enabled=True,
            model=None, prompt=None, tools_json='["email_search_fulltext"]',
        )
        assert a["id"] == "custom_search" and a["type"] == "search"
        assert a["enabled"] == 1 and a["title"] == "My Search"
        assert json.loads(a["tools_json"]) == ["email_search_fulltext"]
        # 冲突 → ValueError
        with pytest.raises(ValueError):
            store.create_agent("custom_search", type="search")

    def test_create_agent_rejects_main_reserved_id(self, db: Path):
        """T4：唯一写点拒收主 agent 的保留成员 id —— 四条建行路径都经这里。

        ``ReservedAgentIdError`` 是 ``ValueError`` 子类，所以既有的 ``except ValueError``
        调用点（CLI agent-create / 插件导入端点）不改一行就已经拒收。
        """
        assert issubclass(ReservedAgentIdError, ValueError)  # 三条无专门 handler 的路径靠这个继承
        store = ReportStore(str(db))
        with pytest.raises(ReservedAgentIdError):
            store.create_agent(MAIN_AGENT_MEMBER_ID, type="custom", title="冒名的")
        assert store.get_agent(MAIN_AGENT_MEMBER_ID) is None

    def test_create_agent_rejects_matter_followup_reserved_id(self, db: Path):
        """事项跟进的保留成员 id 同样由唯一写点拒收（碰撞会让群里的事项跟进被这行顶替）。"""
        store = ReportStore(str(db))
        with pytest.raises(ReservedAgentIdError):
            store.create_agent(MATTER_FOLLOWUP_MEMBER_ID, type="custom", title="冒名的")
        assert store.get_agent(MATTER_FOLLOWUP_MEMBER_ID) is None

    def test_delete_agent(self, db: Path):
        store = ReportStore(str(db))
        store.create_agent("tmp_search", type="search", title="T")
        assert store.delete_agent("tmp_search") is True
        assert store.get_agent("tmp_search") is None
        assert store.delete_agent("tmp_search") is False  # 已不存在

    def test_report_crud_and_list_excludes_blocks(self, db: Path):
        store = ReportStore(str(db))
        rid = "daily_email_digest:daily:2026-06-02"
        store.create_report(report_id=rid, agent_id="daily_email_digest", cadence="daily",
                            report_date="2026-06-02", window_start="s", window_end="e")
        assert store.get_report(rid)["status"] == "generating"
        store.finish_report(rid, status="ready", blocks_json='[{"type":"header"}]',
                           counts_json='{"total":1}', headline="H", input_tokens=10, output_tokens=5)
        got = store.get_report(rid)
        assert got["status"] == "ready" and got["headline"] == "H" and got["input_tokens"] == 10
        lst = store.list_reports(cadence="daily")
        assert len(lst) == 1 and "blocks_json" not in lst[0]  # 列表不返重字段

    def test_reclaim_stale_generating(self, db: Path):
        """dogfood round 3 — 进程在生成中途被杀的 generating 孤儿行必须可回收:
        否则 UI 永远转圈且 worker 视作"已在生成"不重试。"""
        import sqlite3 as _sq
        import time as _t

        store = ReportStore(str(db))
        old_id = "daily_email_digest:daily:2026-06-13"
        fresh_id = "daily_email_digest:daily:2026-06-14"
        for rid, date in ((old_id, "2026-06-13"), (fresh_id, "2026-06-14")):
            store.create_report(report_id=rid, agent_id="daily_email_digest",
                                cadence="daily", report_date=date,
                                window_start="s", window_end="e")
        done_id = "daily_email_digest:daily:2026-06-11"
        store.create_report(report_id=done_id, agent_id="daily_email_digest",
                            cadence="daily", report_date="2026-06-11",
                            window_start="s", window_end="e")
        store.finish_report(done_id, status="ready", headline="H")
        # 把 old_id 行的 created_at 拨老到阈值外 (20min 前)
        with _sq.connect(str(db)) as conn:
            conn.execute("UPDATE report SET created_at = ? WHERE id = ?",
                         (_t.time() - 1200, old_id))
            conn.commit()

        assert store.reclaim_stale_generating(stale_sec=900) == 1
        assert store.get_report(old_id)["status"] == "failed"
        assert "orphaned" in store.get_report(old_id)["error"]
        assert store.get_report(fresh_id)["status"] == "generating"  # 新行不动
        assert store.get_report(done_id)["status"] == "ready"        # 终态不动
        assert store.reclaim_stale_generating(stale_sec=900) == 0    # 幂等


# ============================================================
# assembler
# ============================================================

class TestAssembler:
    def _briefs(self):
        return [
            rdata.ReportEmailBrief(1, "S1", "A", "a@x.com", _iso(1), "📊 项目管理", "🟡 重要", "需要回复", "sum1", False, "pg1"),
            rdata.ReportEmailBrief(2, "S2", "B", "b@x.com", _iso(2), "🔔 系统通知", "🟢 一般", "仅供参考", "", True, "pg2"),
        ]

    def test_assemble_drops_hallucinated_and_dedups(self):
        draft = ReportDraft(
            headline="h", overview="ov",
            sections=[
                {"id": "attention", "title": "关注", "icon": "alert", "intro": "i", "email_refs": [1, 999, 1]},
                {"id": "handled", "title": "已处理", "icon": "check", "intro": "", "email_refs": [2]},
            ],
            key_points=["kp"], highlights=[{"tone": "warn", "title": "T", "body": "B"}], model="mk",
        )
        doc = assemble_report_doc(draft=draft, briefs=self._briefs(), counts={"total": 2, "urgent": 1},
                                  agent_id="a", cadence="daily", report_date="2026-06-02",
                                  window_start="s", window_end="e", generated_at="g", model="mk", now=_NOW)
        d = doc.to_dict()
        eids = [b["internal_id"] for b in d["blocks"] if b["type"] == "email_item"]
        assert eids == [1, 2]  # 999 幻觉丢弃, 1 不重复
        sr = next(b for b in d["blocks"] if b["type"] == "stat_row")
        assert {s["key"]: s["value"] for s in sr["stats"]}["urgent"] == 1  # counts 来自代码
        assert any(b["type"] == "callout" for b in d["blocks"])
        assert any(b["type"] == "key_points" for b in d["blocks"])

    def test_assemble_summary_sanitizes_hallucinated_links(self):
        # summary 里真实 #email-1 保留跳转，幻觉 #email-999 降级为纯锚文本。
        draft = ReportDraft(
            headline="h", overview="ov",
            sections=[{
                "id": "attention", "title": "关注", "icon": "alert", "intro": "i",
                "summary": "见 [真实邮件](#email-1) 和 [假邮件](#email-999)，注意**截止**。",
                "email_refs": [1],
            }],
            model="mk",
        )
        doc = assemble_report_doc(draft=draft, briefs=self._briefs(), counts={"total": 2},
                                  agent_id="a", cadence="daily", report_date="2026-06-02",
                                  window_start="s", window_end="e", generated_at="g", model="mk", now=_NOW)
        sec = next(b for b in doc.blocks if b["type"] == "section")
        assert "[真实邮件](#email-1)" in sec["summary"]   # 命中真实 → 保留跳转
        assert "[假邮件](#email-999)" not in sec["summary"]  # 幻觉 → 去链接
        assert "假邮件" in sec["summary"]                  # 锚文本保留
        assert "**截止**" in sec["summary"]                # 其他标记不动

    def test_assemble_skips_empty_section(self):
        draft = ReportDraft(headline="h", overview="",
                            sections=[{"id": "x", "title": "空", "email_refs": [999], "intro": ""}])
        doc = assemble_report_doc(draft=draft, briefs=self._briefs(), counts={},
                                  agent_id="a", cadence="daily", report_date="2026-06-02",
                                  window_start="s", window_end="e", generated_at="g", model="mk", now=_NOW)
        assert not any(b["type"] == "section" for b in doc.blocks)  # 空 section 跳过

    def test_fallback_doc_groups_and_caps(self):
        briefs = self._briefs()
        doc = assemble_fallback_doc(briefs=briefs, counts={"total": 2, "urgent": 1, "unread": 1},
                                    agent_id="a", cadence="daily", report_date="2026-06-02",
                                    window_start="s", window_end="e", generated_at="g", model="", now=_NOW)
        titles = [b["title"] for b in doc.blocks if b["type"] == "section"]
        assert "需要你亲自关注" in titles  # brief 1 是 attention

    def test_outbound_not_rendered_even_if_referenced(self):
        # 发件箱 brief（is_outbound）即使被 LLM 放进 email_refs，也不渲染成条目。
        inbound = rdata.ReportEmailBrief(1, "收到的", "A", "a@x.com", _iso(1),
                                         "📊 项目管理", "🟡 重要", "需要回复", "", False, "pg1")
        outbound = rdata.ReportEmailBrief(3, "我发的", "Me", "me@x.com", _iso(0.5),
                                          "", "", "", "", True, None, is_outbound=True)
        draft = ReportDraft(headline="h", overview="",
                            sections=[{"id": "a", "title": "T", "email_refs": [1, 3]}])
        doc = assemble_report_doc(draft=draft, briefs=[inbound, outbound], counts={},
                                  agent_id="a", cadence="daily", report_date="2026-06-02",
                                  window_start="s", window_end="e", generated_at="g",
                                  model="mk", now=_NOW)
        eids = [b["internal_id"] for b in doc.blocks if b["type"] == "email_item"]
        assert eids == [1]  # 发件箱 id=3 被丢弃（不在 brief_map）

    def test_stat_row_includes_sent(self):
        draft = ReportDraft(headline="h", overview="ov",
                            sections=[{"id": "a", "title": "T", "email_refs": [1]}])
        doc = assemble_report_doc(draft=draft, briefs=self._briefs(),
                                  counts={"total": 2, "replied": 1, "sent": 4},
                                  agent_id="a", cadence="daily", report_date="2026-06-02",
                                  window_start="s", window_end="e", generated_at="g",
                                  model="mk", now=_NOW)
        sr = next(b for b in doc.blocks if b["type"] == "stat_row")
        kv = {s["key"]: s["value"] for s in sr["stats"]}
        assert kv["sent"] == 4 and kv["replied"] == 1  # 已发出/已回复 都进统计卡

    def test_email_item_badges_from_status(self):
        # replied + flagged → email_item.badges 含「已回复」「已标旗」
        b = rdata.ReportEmailBrief(
            7, "S", "A", "a@x.com", _iso(1), "📊 项目管理", "🔴 紧急", "需要回复",
            "", True, "pg", is_flagged=True, replied=True,
        )
        draft = ReportDraft(headline="h", overview="",
                            sections=[{"id": "a", "title": "T", "email_refs": [7]}])
        doc = assemble_report_doc(draft=draft, briefs=[b], counts={}, agent_id="a",
                                  cadence="daily", report_date="2026-06-02", window_start="s",
                                  window_end="e", generated_at="g", model="mk", now=_NOW)
        item = next(x for x in doc.blocks if x["type"] == "email_item")
        # 徽章给稳定键，前端按 agents.block.badge.<key> 显示（R3-COPY-API）。
        assert item["badge_keys"] == ["replied", "flagged"]
        assert set(item["badge_keys"]) <= set(m.REPORT_EMAIL_BADGES)
        # badges 是旧的中文文本，前端迁完后删除。
        assert "已回复" in item["badges"] and "已标旗" in item["badges"]

    def test_pinned_email_item_has_only_the_pinned_key(self):
        b = rdata.ReportEmailBrief(
            8, "S", "A", "a@x.com", _iso(1), "📊 项目管理", "🔴 紧急", "需要回复",
            "", True, "pg", is_pinned=True,
        )
        draft = ReportDraft(headline="h", overview="",
                            sections=[{"id": "a", "title": "T", "email_refs": [8]}])
        doc = assemble_report_doc(draft=draft, briefs=[b], counts={}, agent_id="a",
                                  cadence="daily", report_date="2026-06-02", window_start="s",
                                  window_end="e", generated_at="g", model="mk", now=_NOW)
        item = next(x for x in doc.blocks if x["type"] == "email_item")
        assert item["badge_keys"] == ["pinned"]

    def test_block_order_highlights_top_keypoints_before_fyi(self):
        # 重排契约（按信息重要度）：highlights(callout) + key_points 并置顶部「必看区」
        # ——紧随 stat_row、在所有 section 之前；FYI section 整组殿后，避免海量 list
        # 淹没关键信息。
        draft = ReportDraft(
            headline="h", overview="ov",
            sections=[
                {"id": "attention", "title": "需要关注", "icon": "alert", "email_refs": [1]},
                {"id": "fyi", "title": "FYI 已汇总", "icon": "inbox", "email_refs": [2]},
            ],
            key_points=["必须知道的事"],
            highlights=[{"tone": "critical", "title": "截止", "body": "周五前交付"}],
            model="mk",
        )
        doc = assemble_report_doc(draft=draft, briefs=self._briefs(), counts={"total": 2, "urgent": 1},
                                  agent_id="a", cadence="daily", report_date="2026-06-02",
                                  window_start="s", window_end="e", generated_at="g", model="mk", now=_NOW)
        types = [b["type"] for b in doc.blocks]
        sec_is = [i for i, t in enumerate(types) if t == "section"]
        kp_i = types.index("key_points")
        # ① 顶部「必看区」：stat_row → callout(核心要点) → key_points，全在首个 section 之前。
        assert types.index("stat_row") < types.index("callout") < kp_i < sec_is[0]
        # ② 末尾 section 即 FYI；其邮件(id=2)整组殿后，排在 attention 邮件(id=1)之后。
        assert doc.blocks[sec_is[-1]]["id"] == "fyi"
        att_eid_i = next(i for i, b in enumerate(doc.blocks)
                         if b["type"] == "email_item" and b["internal_id"] == 1)
        fyi_eid_i = next(i for i, b in enumerate(doc.blocks)
                         if b["type"] == "email_item" and b["internal_id"] == 2)
        assert kp_i < att_eid_i < fyi_eid_i

    def test_is_fyi_section_multiple_signals(self):
        # FYI 识别多重兜底：id / icon / 标题任一命中即整组殿后（LLM 偶尔不严格遵守也能 catch）。
        from src.reports.assembler import _is_fyi_section
        assert _is_fyi_section({"id": "fyi", "title": "随便", "icon": "info"})
        assert _is_fyi_section({"id": "x", "title": "随便", "icon": "inbox"})
        assert _is_fyi_section({"id": "x", "title": "FYI / 系统通知", "icon": "info"})
        assert not _is_fyi_section({"id": "attention", "title": "需要关注", "icon": "alert"})
        assert not _is_fyi_section({"id": "handled", "title": "已处理", "icon": "check"})

    def test_is_attention_section_signals(self):
        # attention 识别：id=attention/alert 或 icon=alert → 排在 key_points 之前、other 之前。
        from src.reports.assembler import _is_attention_section
        assert _is_attention_section({"id": "attention", "title": "x", "icon": "alert"})
        assert _is_attention_section({"id": "alert", "title": "x", "icon": "info"})
        assert _is_attention_section({"id": "x", "title": "x", "icon": "alert"})
        assert not _is_attention_section({"id": "handled", "title": "已处理", "icon": "check"})
        assert not _is_attention_section({"id": "fyi", "title": "FYI", "icon": "inbox"})

    def test_block_order_three_tier_keypoints_top(self):
        # 三档分类：callout + key_points 提顶；section 重排为 attention → other(handled) → fyi
        # （即便 LLM 把 handled 给在前面也纠正）。
        draft = ReportDraft(
            headline="h", overview="ov",
            sections=[
                {"id": "handled", "title": "已处理", "icon": "check", "intro": "x", "email_refs": []},
                {"id": "attention", "title": "需要关注", "icon": "alert", "intro": "x", "email_refs": []},
                {"id": "fyi", "title": "FYI", "icon": "inbox", "intro": "x", "email_refs": []},
            ],
            key_points=["要点"], highlights=[{"tone": "warn", "body": "B"}], model="mk",
        )
        doc = assemble_report_doc(draft=draft, briefs=[], counts={"total": 0},
                                  agent_id="a", cadence="daily", report_date="2026-06-02",
                                  window_start="s", window_end="e", generated_at="g", model="mk", now=_NOW)
        sec_ids = [b["id"] for b in doc.blocks if b["type"] == "section"]
        assert sec_ids == ["attention", "handled", "fyi"]
        types = [b["type"] for b in doc.blocks]
        assert types.index("callout") < types.index("key_points") < types.index("section")

    def test_weekly_text_sections_preserved(self):
        # 周报 / 聚合层：section 纯文字概述（email_refs 空），有 intro/summary 即保留（不跳过、
        # 无 email_item）；key_points/highlights 同样提顶。
        draft = ReportDraft(
            headline="h", overview="ov",
            sections=[
                {"id": "trend", "title": "本周态势", "icon": "info", "intro": "主线推进", "email_refs": []},
                {"id": "followup", "title": "仍需跟进", "icon": "info", "summary": "PoC 待拍板", "email_refs": []},
            ],
            key_points=["本周要点"], highlights=[{"tone": "warn", "body": "风险"}], model="mk",
        )
        doc = assemble_report_doc(draft=draft, briefs=[], counts={"total": 0},
                                  agent_id="a", cadence="weekly", report_date="2026-06-02",
                                  window_start="s", window_end="e", generated_at="g", model="mk", now=_NOW)
        types = [b["type"] for b in doc.blocks]
        assert types.count("section") == 2 and "email_item" not in types
        assert types.index("callout") < types.index("key_points") < types.index("section")
        assert doc.blocks[0]["title"] == "邮件周报"

    def test_replied_forced_out_of_attention(self):
        # 07-21 硬闸：per-email replied=True 的邮件被 LLM 放进 attention 类 section
        # → 强制迁 handled 档（独立「已回复」section），attention 里不再出现。
        not_replied = rdata.ReportEmailBrief(
            1, "S1", "A", "a@x.com", _iso(1), "📊 项目管理", "🔴 紧急", "需要回复",
            "", False, "pg1")
        replied = rdata.ReportEmailBrief(
            2, "S2", "B", "b@x.com", _iso(2), "📊 项目管理", "🔴 紧急", "需要回复",
            "", False, "pg2", replied=True)
        draft = ReportDraft(
            headline="h", overview="ov",
            sections=[
                {"id": "attention", "title": "需要关注", "icon": "alert", "email_refs": [1, 2]},
                {"id": "fyi", "title": "FYI", "icon": "inbox", "intro": "x", "email_refs": []},
            ],
            model="mk",
        )
        doc = assemble_report_doc(draft=draft, briefs=[not_replied, replied],
                                  counts={"total": 2, "urgent": 1},
                                  agent_id="a", cadence="daily", report_date="2026-06-02",
                                  window_start="s", window_end="e", generated_at="g",
                                  model="mk", now=_NOW)
        secs = [(i, b) for i, b in enumerate(doc.blocks) if b["type"] == "section"]
        att_i = next(i for i, b in secs if b["id"] == "attention")
        rep_i = next(i for i, b in secs if b["id"] == "replied")
        fyi_i = next(i for i, b in secs if b["id"] == "fyi")
        assert att_i < rep_i < fyi_i                      # attention → handled 档 → fyi
        items = [(i, b["internal_id"]) for i, b in enumerate(doc.blocks)
                 if b["type"] == "email_item"]
        assert [(iid) for _, iid in items] == [1, 2]
        assert att_i < items[0][0] < rep_i                # id=1 留在 attention
        assert rep_i < items[1][0] < fyi_i                # id=2 迁到「已回复」section
        # counts 口径不动（统计卡仍是传入的代码 counts）。
        sr = next(b for b in doc.blocks if b["type"] == "stat_row")
        assert {s["key"]: s["value"] for s in sr["stats"]}["urgent"] == 1

    def test_replied_migration_drops_emptied_attention_section(self):
        # attention section 里全是 replied 且无 intro/summary → 该 section 整个不渲染，
        # 但迁出的邮件仍落在「已回复」section。
        replied = rdata.ReportEmailBrief(
            2, "S2", "B", "b@x.com", _iso(2), "📊 项目管理", "🔴 紧急", "需要回复",
            "", False, "pg2", replied=True)
        draft = ReportDraft(
            headline="h", overview="",
            sections=[{"id": "attention", "title": "需要关注", "icon": "alert",
                       "email_refs": [2]}],
            model="mk",
        )
        doc = assemble_report_doc(draft=draft, briefs=[replied], counts={},
                                  agent_id="a", cadence="daily", report_date="2026-06-02",
                                  window_start="s", window_end="e", generated_at="g",
                                  model="mk", now=_NOW)
        sec_ids = [b["id"] for b in doc.blocks if b["type"] == "section"]
        assert sec_ids == ["replied"]
        items = [b["internal_id"] for b in doc.blocks if b["type"] == "email_item"]
        assert items == [2]
        item = next(b for b in doc.blocks if b["type"] == "email_item")
        assert item["badge_keys"] == ["replied"]


# ============================================================
# summarizer
# ============================================================

class TestSummarizer:
    def test_schema_shape_no_counts_leak(self):
        assert REPORT_TOOL_SCHEMA["name"] == "build_report"
        props = REPORT_TOOL_SCHEMA["input_schema"]["properties"]
        assert set(REPORT_TOOL_SCHEMA["input_schema"]["required"]) == {"headline", "overview", "sections"}
        assert "counts" not in props and "stat_row" not in props  # counts 不交给 LLM
        sec_props = props["sections"]["items"]["properties"]
        assert sec_props["email_refs"]["items"]["type"] == "integer"
        assert "summary" in sec_props  # 设计稿新增：分组汇总（含跳转链接）

    def test_parse_filters(self):
        res = LLMResult(
            tool_input={
                "headline": "h", "overview": "ov",
                "sections": [{"id": "a", "title": "T", "summary": "组 [x](#email-1)", "email_refs": [1, "bad", 2]}],
                "key_points": ["k1", "  ", ""],
                "highlights": [{"tone": "warn", "body": "B"}, {"body": ""}],
            },
            input_tokens=10, output_tokens=5, cache_creation_input_tokens=0,
            cache_read_input_tokens=2, model="mk", latency_ms=1,
        )
        draft = _parse(res)
        assert draft.sections[0]["email_refs"] == [1, 2]  # 非 int 过滤
        assert draft.sections[0]["summary"] == "组 [x](#email-1)"  # summary 透传
        assert draft.key_points == ["k1"]                  # 空白过滤
        assert len(draft.highlights) == 1                  # 空 body 丢弃
        assert draft.model == "mk" and draft.input_tokens == 10

    def test_build_system_no_nameerror(self):
        # af9529d9 在 _build_system/_build_system_agentic 引用 build_task_identity_context
        # 但漏了 import → 每次日报生成 NameError 降级 fallback（07-02/07-03 日报空壳）。
        now = datetime(2026, 7, 3, 9, 0, tzinfo=timezone(timedelta(hours=8)))
        blocks = _build_system("PERSONA_MARKER", now)
        assert "PERSONA_MARKER" in blocks[0]["text"]
        blocks = _build_system_agentic("PERSONA_MARKER", now, kos_enabled=False)
        assert "PERSONA_MARKER" in blocks[0]["text"]
        blocks = _build_system_agentic("PERSONA_MARKER", now, kos_enabled=True)
        assert "kos_query" in blocks[0]["text"]

    def test_build_system_context_docs_param(self, monkeypatch):
        # 增量 2：行级 context_docs 透传——None（缺省）→ 无参调用（默认文档集 soul+user）；
        # [] → 显式传空（不注入身份块）；['soul'] → 只注入所选。
        import src.agent_config.task_context as tc

        calls: list = []

        def fake(doc_names=tc.DEFAULT_TASK_IDENTITY_DOCS):
            calls.append(list(doc_names))
            return "IDENTITY_BLOCK\n\n" if doc_names else ""

        monkeypatch.setattr(tc, "build_task_identity_context", fake)
        now = datetime(2026, 7, 3, 9, 0, tzinfo=_BJ)

        blocks = _build_system("P", now)
        assert calls[-1] == ["soul", "user"] and "IDENTITY_BLOCK" in blocks[0]["text"]
        blocks = _build_system("P", now, context_docs=[])
        assert calls[-1] == [] and "IDENTITY_BLOCK" not in blocks[0]["text"]
        blocks = _build_system("P", now, context_docs=["soul"])
        assert calls[-1] == ["soul"] and "IDENTITY_BLOCK" in blocks[0]["text"]

        blocks = _build_system_agentic("P", now, kos_enabled=False)
        assert calls[-1] == ["soul", "user"] and "IDENTITY_BLOCK" in blocks[0]["text"]
        blocks = _build_system_agentic("P", now, kos_enabled=False, context_docs=[])
        assert calls[-1] == [] and "IDENTITY_BLOCK" not in blocks[0]["text"]

    def test_fixed_rules_replied_and_outbound_guard(self):
        # 「已回复不进紧急 / 不在 summary 点名」从 persona（用户可覆盖）上移进硬规则；
        # 【发】行只作上下文、不可进 email_refs 也是硬规则。
        assert "已回复" in _FIXED_RULES
        assert "【发】" in _FIXED_RULES


# ============================================================
# 线程化 payload（07-21：agentic 日报按事件串联）
# ============================================================


class TestThreadPayload:
    def test_agentic_payload_thread_grouped(self, db: Path):
        _insert(db, 1, thread_id="t1", hours_ago=5, subject="方案A", labels=_labels())
        _insert(db, 2, mailbox="发件箱", thread_id="t1", hours_ago=4, subject="Re: 方案A")
        _insert(db, 3, thread_id="t1", hours_ago=1, subject="Re: 方案A",
                labels=_labels(priority="🔴 紧急"))
        _insert(db, 4, hours_ago=3, subject="独立邮件", labels=_labels())
        briefs = rdata.fetch_report_briefs(str(db), now=_NOW)
        counts = rdata.compute_report_counts(briefs)
        groups = rdata.group_for_report(briefs)
        tgs = rdata.build_thread_groups(str(db), briefs)
        user = _build_user_agentic(
            briefs=briefs, counts=counts, groups=groups, thread_groups=tgs
        )
        # 线程头：根主题 + 收发计数 + 全历史状态标记（已回 + 对方又来信 → 双标记）。
        assert "### 线程：方案A（收 2 发 1）" in user
        assert "[你最后回复于" in user and "[最新一封是对方" in user
        # outbound 进清单（元数据行）；组内成员带方向标记。
        assert "【发】id=2" in user
        assert "【收】id=1" in user and "【收】id=3" in user
        # 单封线程退化为现状单行（无方向标记）+ 下钻提示。
        assert "\n- id=4 [" in user
        assert "get_email_body(4)" in user

    def test_single_outbound_thread_renders_as_sent_line(self, db: Path):
        # 窗口内你主动发出、无对方回信的邮件：以单条【发】行进清单。
        _insert(db, 1, hours_ago=3, labels=_labels())
        _insert(db, 9, mailbox="发件箱", thread_id="t9", hours_ago=1, subject="我发起的")
        briefs = rdata.fetch_report_briefs(str(db), now=_NOW)
        tgs = rdata.build_thread_groups(str(db), briefs)
        user = _build_user_agentic(
            briefs=briefs, counts=rdata.compute_report_counts(briefs),
            groups=rdata.group_for_report(briefs), thread_groups=tgs,
        )
        assert "【发】id=9" in user and "我发起的" in user
        assert "### 线程" not in user   # 单封组不出线程头

    def test_thread_body_attached_only_on_preloaded(self, db: Path):
        # 线程组内正文只附在预载那封（最新收件）下面；其余成员无正文行。
        _insert(db, 1, thread_id="t1", hours_ago=5, subject="方案A",
                labels=_labels(priority="🔴 紧急"))
        _insert(db, 2, thread_id="t1", hours_ago=1, subject="Re: 方案A",
                labels=_labels(priority="🔴 紧急"))
        conn = sqlite3.connect(str(db))
        for iid, text in ((1, "老正文"), (2, "新正文")):
            conn.execute(
                "INSERT INTO email_body (internal_id, body_markdown, body_format, "
                "body_size_bytes, fetched_at, fetched_source) VALUES (?, ?, 'text', ?, ?, 'test')",
                (iid, text, len(text), time.time()),
            )
        conn.commit()
        conn.close()
        briefs = rdata.fetch_report_briefs(str(db), now=_NOW, body_priorities=["🔴 紧急"])
        tgs = rdata.build_thread_groups(str(db), briefs)
        user = _build_user_agentic(
            briefs=briefs, counts=rdata.compute_report_counts(briefs),
            groups=rdata.group_for_report(briefs), thread_groups=tgs,
        )
        assert "【正文已附】新正文" in user
        assert "老正文" not in user


# ============================================================
# worker
# ============================================================

class TestDueHour:
    AGENT = {"id": "x", "type": "report", "schedule_json": '{"cadence":"daily","hours":[9]}'}

    def _at(self, h, mi, marker=None, agent=None, day=2):
        # _due_occurrence 返回 occurrence（aware）；本组用例只断言钟点/None，取 .hour。
        occ = _due_occurrence(
            agent or self.AGENT, datetime(2026, 6, day, h, mi, tzinfo=_BJ), marker
        )
        return None if occ is None else occ.hour

    def test_fire_window(self):
        assert self._at(9, 5) == 9              # 落在即时 fire 窗口
        assert self._at(8, 0) is None           # 钟点前, 无可补
        # 9:35 超出即时窗口, 但当天未 fire → catchup 补 9 点（开机补推）
        assert self._at(9, 35) == 9
        # 9:35 当天已 fire → 不再触发
        assert self._at(9, 35, "20260602-09") is None

    def test_dedup(self):
        assert self._at(9, 5, "20260602-09") is None  # 本 slot 已 fire

    def test_catchup_once(self):
        assert self._at(14, 0, "20260601-09") == 9    # 昨天 fire → 今天补
        assert self._at(14, 0, "20260602-09") is None  # 今天已 fire → 不补

    def test_weekly_monthly_period(self):
        wk = {"id": "w", "schedule_json": '{"cadence":"weekly","hours":[9],"weekday":0}'}
        assert self._at(9, 5, agent=wk, day=1) == 9     # 2026-06-01 是周一(weekday 0)
        assert self._at(9, 5, agent=wk, day=2) is None  # 周二 → 不 fire
        mo = {"id": "m", "schedule_json": '{"cadence":"monthly","hours":[9],"day_of_month":1}'}
        assert self._at(9, 5, agent=mo, day=1) == 9
        assert self._at(9, 5, agent=mo, day=2) is None


class TestRunReportOnce:
    async def _mock_sum(self, **kw):
        ids = [b.internal_id for b in kw["briefs"]]
        return ReportDraft(headline="h", overview="ov",
                           sections=[{"id": "a", "title": "关注", "icon": "alert",
                                      "intro": "i", "email_refs": ids[:2] + [99999]}],
                           key_points=["kp"], highlights=[], model="mk",
                           input_tokens=12, output_tokens=8)

    def test_ready_with_mock(self, db: Path):
        _insert(db, 1, labels=_labels())
        _insert(db, 2, labels=_labels(priority="🟢 一般", action="仅供参考"))
        store = ReportStore(str(db))
        agent = store.get_agent("daily_email_digest")
        rid = asyncio.run(run_report_once(store=store, db_path=str(db), agent=agent,
                                          now=_NOW, summarize_fn=self._mock_sum,
                                          agentic_fn=self._mock_sum))  # daily 走 agentic_fn
        rep = store.get_report(rid)
        assert rep["status"] == "ready" and rep["input_tokens"] == 12
        doc = json.loads(rep["blocks_json"])
        eids = [b["internal_id"] for b in doc["blocks"] if b["type"] == "email_item"]
        assert 99999 not in eids and set(eids) == {1, 2}  # 幻觉丢弃

    def test_empty(self, db: Path):
        store = ReportStore(str(db))
        rid = asyncio.run(run_report_once(store=store, db_path=str(db),
                                          agent=store.get_agent("daily_email_digest"),
                                          now=_NOW, summarize_fn=self._mock_sum))
        assert store.get_report(rid)["status"] == "empty"

    def test_fallback_on_llm_error(self, db: Path):
        _insert(db, 1, labels=_labels())
        store = ReportStore(str(db))

        async def boom(**kw):
            raise RuntimeError("LLM down")

        rid = asyncio.run(run_report_once(store=store, db_path=str(db),
                                          agent=store.get_agent("daily_email_digest"),
                                          now=_NOW, summarize_fn=boom, agentic_fn=boom))
        rep = store.get_report(rid)
        assert rep["status"] == "ready" and "summarize_failed" in (rep["error"] or "")
        assert rep["blocks_json"]  # fallback 仍产出 blocks

    def test_context_docs_row_passed_to_agentic(self, db: Path):
        # 增量 2：agent 行 context_docs_json 解析后透传 summarize——NULL（种子行）→ None
        # （运行时默认 soul+user）；'["soul"]' → ["soul"]。
        _insert(db, 1, labels=_labels())
        store = ReportStore(str(db))
        seen: dict = {}

        async def spy(**kw):
            seen["context_docs"] = kw.get("context_docs", "MISSING")
            return ReportDraft(headline="h", overview="ov", model="mk")

        agent = store.get_agent("daily_email_digest")
        assert agent.get("context_docs_json") is None  # 种子行列值 NULL
        asyncio.run(run_report_once(store=store, db_path=str(db), agent=agent,
                                    now=_NOW, agentic_fn=spy))
        assert seen["context_docs"] is None

        store.update_agent("daily_email_digest", {"context_docs_json": '["soul"]'})
        agent = store.get_agent("daily_email_digest")
        asyncio.run(run_report_once(store=store, db_path=str(db), agent=agent,
                                    now=_NOW, agentic_fn=spy))
        assert seen["context_docs"] == ["soul"]


# ============================================================
# 通知中心接线 (task 08-20-notification-center M2 批 B3b, design §7「报告生成完成」行)
# ============================================================

def _fetch_notifications(db: Path) -> list[dict]:
    conn = sqlite3.connect(str(db))
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute("SELECT * FROM notification ORDER BY id").fetchall()
    finally:
        conn.close()
    return [dict(r) for r in rows]


class TestReportNotifications:
    async def _mock_sum(self, **kw):
        return ReportDraft(headline="今日概览", overview="今日概览", model="mk",
                            input_tokens=1, output_tokens=1)

    async def _mock_agg(self, **kw):
        return ReportDraft(headline="本周概览", overview="本周概览", model="mk")

    def test_ready_notifies_results_info(self, db: Path):
        _insert(db, 1, labels=_labels())
        store = ReportStore(str(db))
        agent = store.get_agent("daily_email_digest")
        rid = asyncio.run(run_report_once(store=store, db_path=str(db), agent=agent,
                                          now=_NOW, summarize_fn=self._mock_sum,
                                          agentic_fn=self._mock_sum))
        rows = _fetch_notifications(db)
        assert len(rows) == 1
        row = rows[0]
        assert row["category"] == "results"
        assert row["severity"] == "info"
        assert row["source"] == "report"
        assert row["dedupe_key"] == f"report:{rid}"
        assert "已生成" in row["title"]
        assert "今日概览" in row["body"]
        payload = json.loads(row["payload_json"])
        assert payload["link"] == {"type": "report", "reportId": rid}

    def test_empty_notifies_info(self, db: Path):
        store = ReportStore(str(db))
        rid = asyncio.run(run_report_once(store=store, db_path=str(db),
                                          agent=store.get_agent("daily_email_digest"),
                                          now=_NOW, summarize_fn=self._mock_sum))
        rows = _fetch_notifications(db)
        assert len(rows) == 1
        row = rows[0]
        assert row["severity"] == "info"
        assert row["dedupe_key"] == f"report:{rid}"
        assert "无新内容" in row["title"]

    def test_fallback_notifies_info_with_degraded_wording(self, db: Path):
        """LLM 失败降级仍是 status=ready → severity=info，但文案须点明「降级」。"""
        _insert(db, 1, labels=_labels())
        store = ReportStore(str(db))

        async def boom(**kw):
            raise RuntimeError("LLM down")

        asyncio.run(run_report_once(store=store, db_path=str(db),
                                    agent=store.get_agent("daily_email_digest"),
                                    now=_NOW, summarize_fn=boom, agentic_fn=boom))
        rows = _fetch_notifications(db)
        assert len(rows) == 1
        row = rows[0]
        assert row["severity"] == "info"
        assert "降级" in row["title"]
        assert "AI 摘要生成失败" in row["body"]

    def test_failed_notifies_warn(self, db: Path, monkeypatch):
        def boom(*a, **kw):
            raise RuntimeError("db exploded")

        monkeypatch.setattr("src.reports.worker.rdata.fetch_report_briefs", boom)
        store = ReportStore(str(db))
        rid = asyncio.run(run_report_once(store=store, db_path=str(db),
                                          agent=store.get_agent("daily_email_digest"),
                                          now=_NOW))
        rows = _fetch_notifications(db)
        assert len(rows) == 1
        row = rows[0]
        assert row["category"] == "results"
        assert row["severity"] == "warn"
        assert row["dedupe_key"] == f"report:{rid}"
        assert "生成失败" in row["title"]
        assert "db exploded" in row["body"]

    def test_weekly_ready_notifies_info(self, db: Path):
        store = ReportStore(str(db))
        for d in ["2026-05-26", "2026-05-27"]:
            sub_rid = f"daily_email_digest:daily:{d}"
            store.create_report(report_id=sub_rid, agent_id="daily_email_digest", cadence="daily",
                                report_date=d, window_start="s", window_end="e")
            store.finish_report(sub_rid, status="ready",
                                blocks_json=json.dumps([{"type": "overview", "text": f"{d} 概览"}]),
                                counts_json=json.dumps({"total": 10, "replied": 2}), headline=d)
        store.update_agent("weekly_email_digest", {"timezone": "Asia/Shanghai"})
        wk = store.get_agent("weekly_email_digest")
        rid = asyncio.run(run_report_once(store=store, db_path=str(db), agent=wk,
                                          now=_NOW, aggregate_fn=self._mock_agg))
        rows = _fetch_notifications(db)
        assert len(rows) == 1
        row = rows[0]
        assert row["category"] == "results"
        assert row["severity"] == "info"
        assert row["dedupe_key"] == f"report:{rid}"

    def test_weekly_empty_notifies_info(self, db: Path):
        store = ReportStore(str(db))
        store.update_agent("weekly_email_digest", {"timezone": "Asia/Shanghai"})
        wk = store.get_agent("weekly_email_digest")
        asyncio.run(run_report_once(store=store, db_path=str(db), agent=wk,
                                    now=_NOW, aggregate_fn=self._mock_agg))
        rows = _fetch_notifications(db)
        assert len(rows) == 1
        row = rows[0]
        assert row["severity"] == "info"
        assert "无新内容" in row["title"]
        assert "没有可综合" in row["body"]

    def test_weekly_failed_notifies_warn(self, db: Path, monkeypatch):
        store = ReportStore(str(db))
        store.update_agent("weekly_email_digest", {"timezone": "Asia/Shanghai"})
        wk = store.get_agent("weekly_email_digest")

        def boom(*a, **kw):
            raise RuntimeError("range query exploded")

        monkeypatch.setattr(store, "list_reports_in_range", boom)
        rid = asyncio.run(run_report_once(store=store, db_path=str(db), agent=wk,
                                          now=_NOW, aggregate_fn=self._mock_agg))
        rows = _fetch_notifications(db)
        assert len(rows) == 1
        row = rows[0]
        assert row["severity"] == "warn"
        assert row["dedupe_key"] == f"report:{rid}"
        assert "生成失败" in row["title"]
        assert "range query exploded" in row["body"]

    def test_rerun_same_slot_bumps_recurrence(self, db: Path):
        """同 slot 重跑 (INSERT OR REPLACE) → 同 dedupe_key 计次, 不是两行。"""
        store = ReportStore(str(db))
        agent = store.get_agent("daily_email_digest")
        asyncio.run(run_report_once(store=store, db_path=str(db), agent=agent,
                                    now=_NOW, summarize_fn=self._mock_sum))
        asyncio.run(run_report_once(store=store, db_path=str(db), agent=agent,
                                    now=_NOW, summarize_fn=self._mock_sum))
        rows = _fetch_notifications(db)
        assert len(rows) == 1
        assert rows[0]["recurrence_no"] == 2

    def test_notify_publish_failure_does_not_break_report_generation(self, db: Path, monkeypatch):
        """design §3.3 纪律同款: 通知路径抛异常不得影响报告生成终态。"""
        _insert(db, 1, labels=_labels())
        store = ReportStore(str(db))

        def boom(*a, **kw):
            raise RuntimeError("notify center down")

        monkeypatch.setattr("src.reports.worker.NotifyCenter.publish", boom)
        rid = asyncio.run(run_report_once(store=store, db_path=str(db),
                                          agent=store.get_agent("daily_email_digest"),
                                          now=_NOW, summarize_fn=self._mock_sum,
                                          agentic_fn=self._mock_sum))
        rep = store.get_report(rid)
        assert rep["status"] == "ready"
        assert _fetch_notifications(db) == []

    def test_reclaim_notifies_warn_aggregated(self, db: Path):
        """reclaim_stale_generating 孤儿回收 (design §7 第二个 failed 产地) → 聚合通知。"""

        class _Store:
            def list_agents(self):
                return []

            def reclaim_stale_generating(self):
                return 2

        class _Sync:
            def get_state(self, k):
                return None

            def set_state(self, k, v):
                return True

        async def _go():
            ev = asyncio.Event()
            task = asyncio.create_task(tick_loop(
                sync_store=_Sync(), store=_Store(), db_path=str(db),
                shutdown_event=ev, interval_sec=0,
            ))
            await asyncio.sleep(0)
            await asyncio.sleep(0)
            ev.set()
            await asyncio.wait_for(task, timeout=2)

        asyncio.run(_go())
        rows = _fetch_notifications(db)
        assert len(rows) == 1
        row = rows[0]
        assert row["category"] == "results"
        assert row["severity"] == "warn"
        assert row["dedupe_key"] == "report:reclaim_stale"
        assert "2" in row["body"]


# ============================================================
# M1-M6: agentic loop / 工具桥 / 触发窗口 / 聚合 / 正文预载
# ============================================================

class TestToolLoop:
    def _msg(self, blocks, in_tok=10, out_tok=5):
        from types import SimpleNamespace as NS
        return NS(
            content=blocks,
            usage=NS(input_tokens=in_tok, output_tokens=out_tok, cache_read_input_tokens=0),
            model="claude-x", stop_reason="tool_use",
        )

    def _tu(self, tid, name, inp):
        from types import SimpleNamespace as NS
        return NS(type="tool_use", id=tid, name=name, input=inp)

    def test_loop_runs_tool_then_final(self, monkeypatch):
        from types import SimpleNamespace as NS
        from src.llm_agent import provider_routing
        from src.llm_agent.client import LLMClient

        # pin registry off：本机 agent_config.db 有真实 default provider 行时，
        # resolve_route 会返回真 route → _anthropic_for 绕过下面注入的 fake client
        # 直连真网络（环境依赖 flake）。镜像 test_loop_requires_anthropic_model 的 pin。
        monkeypatch.setattr(
            provider_routing, "cfg", NS(llm_provider_registry_enabled=False)
        )
        seq = [
            self._msg([self._tu("t1", "get_x", {"q": "a"})]),
            self._msg([self._tu("t2", "build_report", {"headline": "H"})]),
        ]
        calls: list = []

        class FakeStream:
            def __init__(self, msg):
                self._msg = msg

            async def __aenter__(self):
                return self

            async def __aexit__(self, exc_type, exc, tb):
                return None

            def __aiter__(self):
                return self

            async def __anext__(self):
                raise StopAsyncIteration

            async def get_final_message(self):
                return self._msg

        class FakeMessages:
            def stream(self, **kw):
                calls.append(kw)
                return FakeStream(seq[len(calls) - 1])

        client = LLMClient()
        client._client = NS(messages=FakeMessages())  # 注入 fake，跳过 _lazy / 真网络
        handled: list = []

        def h(inp):
            handled.append(inp)
            return "result-x"

        res = asyncio.run(client.run_tool_loop(
            system_blocks=[{"type": "text", "text": "s"}], user_content="u",
            tools=[{"name": "get_x"}, {"name": "build_report"}],
            tool_handlers={"get_x": h}, final_tool="build_report",
            model_chain=["claude-x"], max_iter=5,
        ))
        assert res.final_input == {"headline": "H"}   # final_tool 的 input
        assert res.iterations == 2
        assert handled == [{"q": "a"}]                 # 非 final 工具被执行
        assert res.input_tokens == 20                  # 两轮累加
        replayed = calls[1]["messages"]               # 第 2 轮回灌了 tool_result
        assert any(
            mm.get("role") == "user" and isinstance(mm.get("content"), list)
            and mm["content"][0].get("type") == "tool_result"
            for mm in replayed
        )

    def test_loop_requires_anthropic_model(self, monkeypatch):
        # flag 显式 off（cutover 2026-07-13 后默认 on；on 时 openai proto 不再从链里过滤，
        # 由 test_client_tool_loop_openai.py 覆盖）——pin 应急回退的 anthropic-only 语义。
        from types import SimpleNamespace

        from src.llm_agent import provider_routing
        from src.llm_agent.client import LLMCallError, LLMClient

        monkeypatch.setattr(
            provider_routing, "cfg",
            SimpleNamespace(llm_provider_registry_enabled=False),
        )
        with pytest.raises(LLMCallError):
            asyncio.run(LLMClient().run_tool_loop(
                system_blocks=[], user_content="u", tools=[], tool_handlers={},
                final_tool="build_report", model_chain=["gpt-5.5"],  # 全 openai proto
            ))


class TestAgentTools:
    def test_kos_gate(self):
        tools_no, h_no = build_report_tools("x.db", kos_enabled=False)
        tools_yes, _ = build_report_tools("x.db", kos_enabled=True)
        assert "kos_query" not in {t["name"] for t in tools_no}
        assert "kos_query" in {t["name"] for t in tools_yes}
        assert set(h_no) == {"get_email_body", "search_emails", "search_attachments"}

    def test_handler_bad_input_returns_error(self, db: Path):
        _, handlers = build_report_tools(str(db), kos_enabled=False)
        assert handlers["get_email_body"]({"internal_id": "not-int"}).startswith("error:")
        assert handlers["search_emails"]({"query": ""}).startswith("error:")


class TestWindowBounds:
    def test_period_bounds_weekly(self):
        n = datetime(2026, 6, 3, 9, 0, tzinfo=_BJ)  # 周三 → 过去 7 完整日 [5-27, 6-02]
        assert _period_bounds("weekly", n) == ("2026-05-27", "2026-06-02", "2026-05-27", 7)

    def test_period_bounds_monthly(self):
        n = datetime(2026, 6, 3, 9, 0, tzinfo=_BJ)
        start, end, rdate, expected = _period_bounds("monthly", n)
        assert (start, end, rdate) == ("2026-05-01", "2026-05-31", "2026-05-01")
        # 方案 A：月报聚合整月日报，expected = 当月天数（5 月 31 天）
        assert expected == 31

    def test_daily_window_rolling_vs_natural(self):
        n = datetime(2026, 6, 3, 9, 0, tzinfo=_BJ)
        # rolling_24h 固定回溯 24h，忽略遗留的 window_hours（窗口不再可配）。
        s, e, rd = _daily_window({"trigger_mode": "rolling_24h", "window_hours": 48}, n)
        assert rd == "2026-06-03" and (e - s) == timedelta(hours=24)
        s2, e2, rd2 = _daily_window({"trigger_mode": "natural_day"}, n)
        assert rd2 == "2026-06-02" and s2.hour == 0 and (e2 - s2) == timedelta(days=1)

    def test_sum_counts(self):
        subs = [
            {"counts_json": json.dumps({"total": 10, "replied": 2, "sent": 3})},
            {"counts_json": json.dumps({"total": 5, "replied": 1})},
            {"counts_json": "bad-json"},  # 容错
        ]
        c = _sum_counts(subs)
        assert c["total"] == 15 and c["replied"] == 3 and c["sent"] == 3


class TestBodyPreload:
    def test_important_email_preloads_body(self, db: Path):
        _insert(db, 1, labels=_labels(priority="🔴 紧急", action="需要回复"))  # 重要
        _insert(db, 2, labels=_labels(priority="🟢 一般", action="仅供参考"))  # 普通
        conn = sqlite3.connect(str(db))
        conn.execute(
            "INSERT INTO email_body (internal_id, body_markdown, body_format, "
            "body_size_bytes, fetched_at, fetched_source) VALUES (1, '紧急正文', 'text', 6, ?, 'test')",
            (time.time(),),
        )
        conn.commit()
        conn.close()
        briefs = rdata.fetch_report_briefs(str(db), now=_NOW, body_priorities=["🔴 紧急"])
        bm = {b.internal_id: b for b in briefs}
        assert bm[1].body_text == "紧急正文"   # 紧急（命中勾选优先级）→ 预载
        assert bm[2].body_text is None          # 一般（未命中）→ 不预载
        briefs_none = rdata.fetch_report_briefs(str(db), now=_NOW, body_priorities=None)
        assert all(b.body_text is None for b in briefs_none)  # None → 都不预载
        briefs_empty = rdata.fetch_report_briefs(str(db), now=_NOW, body_priorities=[])
        assert all(b.body_text is None for b in briefs_empty)  # [] → 都不预载

    def _insert_body(self, db: Path, iid: int, text: str) -> None:
        conn = sqlite3.connect(str(db))
        conn.execute(
            "INSERT INTO email_body (internal_id, body_markdown, body_format, "
            "body_size_bytes, fetched_at, fetched_source) VALUES (?, ?, 'text', ?, ?, 'test')",
            (iid, text, len(text), time.time()),
        )
        conn.commit()
        conn.close()

    def test_thread_preloads_only_latest_inbound(self, db: Path):
        # 每线程只预载最新一封收件（最新邮件带引用历史，够用）；priority 门按
        # 「组内任一命中」放宽 —— 紧急线程的最新跟进即使标一般也载它（引用链完整）。
        _insert(db, 1, thread_id="t1", hours_ago=5, labels=_labels(priority="🔴 紧急"))
        _insert(db, 2, thread_id="t1", hours_ago=1, labels=_labels(priority="🟢 一般"))
        self._insert_body(db, 1, "正文1")
        self._insert_body(db, 2, "正文2")
        briefs = rdata.fetch_report_briefs(str(db), now=_NOW, body_priorities=["🔴 紧急"])
        bm = {b.internal_id: b for b in briefs}
        assert bm[1].body_text is None       # 老一封不载
        assert bm[2].body_text == "正文2"    # 组内有紧急 → 载最新一封收件

    def test_no_preload_when_latest_is_outbound(self, db: Path):
        # 线程最新一封（全历史）是我方发件 → 球已踢出，整线程不预载正文。
        _insert(db, 1, thread_id="t1", hours_ago=5, labels=_labels(priority="🔴 紧急"))
        _insert(db, 2, mailbox="发件箱", thread_id="t1", hours_ago=1)
        self._insert_body(db, 1, "正文1")
        briefs = rdata.fetch_report_briefs(str(db), now=_NOW, body_priorities=["🔴 紧急"])
        inbound = [b for b in briefs if not b.is_outbound]
        assert [b.internal_id for b in inbound] == [1]
        assert inbound[0].body_text is None


class TestAggregateRun:
    async def _mock_agg(self, **kw):
        return ReportDraft(
            headline="周报", overview="综合。" + kw.get("missing_note", ""), model="mk"
        )

    def test_weekly_aggregates_subreports_with_missing_note(self, db: Path):
        store = ReportStore(str(db))
        # _NOW=2026-06-02 → 过去 7 完整日 [5-26, 6-01]；seed 2 份日报（缺 5）
        for d in ["2026-05-26", "2026-05-27"]:
            rid = f"daily_email_digest:daily:{d}"
            store.create_report(report_id=rid, agent_id="daily_email_digest", cadence="daily",
                                report_date=d, window_start="s", window_end="e")
            store.finish_report(rid, status="ready",
                                blocks_json=json.dumps([{"type": "overview", "text": f"{d} 概览"}]),
                                counts_json=json.dumps({"total": 10, "replied": 2}), headline=d)
        store.update_agent("weekly_email_digest", {"timezone": "Asia/Shanghai"})
        wk = store.get_agent("weekly_email_digest")
        rid = asyncio.run(run_report_once(store=store, db_path=str(db), agent=wk,
                                          now=_NOW, aggregate_fn=self._mock_agg))
        rep = store.get_report(rid)
        assert rep["status"] == "ready"
        blocks = json.loads(rep["blocks_json"])["blocks"]
        ov = next((b["text"] for b in blocks if b["type"] == "overview"), "")
        assert "缺失" in ov                              # 缺数据标注
        c = json.loads(rep["counts_json"])
        assert c["total"] == 20 and c["replied"] == 4    # 子报告 counts 汇总

    def _seed_daily(self, store: ReportStore, agent_id: str, d: str, total: int) -> None:
        rid = f"{agent_id}:daily:{d}"
        store.create_report(report_id=rid, agent_id=agent_id, cadence="daily",
                            report_date=d, window_start="s", window_end="e")
        store.finish_report(rid, status="ready",
                            blocks_json=json.dumps([{"type": "overview", "text": d}]),
                            counts_json=json.dumps({"total": total}), headline=d)

    def test_weekly_refuses_when_two_daily_agents_cover_same_days(self, db: Path):
        """issue #51: 两个 daily agent 同期各有日报 → 改前两套被一起求和, counts 翻倍仍
        ready。现在宁可 failed 并说清原因, 不发布翻倍的统计。"""
        store = ReportStore(str(db))
        for d in ["2026-05-26", "2026-05-27"]:
            self._seed_daily(store, "daily_email_digest", d, 10)
            self._seed_daily(store, "daily_work_digest", d, 10)
        store.update_agent("weekly_email_digest", {"timezone": "Asia/Shanghai"})
        wk = store.get_agent("weekly_email_digest")
        rid = asyncio.run(run_report_once(store=store, db_path=str(db), agent=wk,
                                          now=_NOW, aggregate_fn=self._mock_agg))
        rep = store.get_report(rid)
        assert rep["status"] == "failed"
        assert "daily_email_digest" in rep["error"] and "daily_work_digest" in rep["error"]
        assert "重复计数" in rep["error"]

    def test_weekly_allows_daily_agent_switch_on_disjoint_days(self, db: Path):
        """周中删旧建新日报 agent: 两个来源各管不同的天, 合并不重复 → 照常综合。"""
        store = ReportStore(str(db))
        self._seed_daily(store, "daily_email_digest", "2026-05-26", 10)
        self._seed_daily(store, "daily_work_digest", "2026-05-27", 7)
        store.update_agent("weekly_email_digest", {"timezone": "Asia/Shanghai"})
        wk = store.get_agent("weekly_email_digest")
        rid = asyncio.run(run_report_once(store=store, db_path=str(db), agent=wk,
                                          now=_NOW, aggregate_fn=self._mock_agg))
        rep = store.get_report(rid)
        assert rep["status"] == "ready"
        assert json.loads(rep["counts_json"])["total"] == 17

    def test_weekly_empty_when_no_subreports(self, db: Path):
        store = ReportStore(str(db))
        store.update_agent("weekly_email_digest", {"timezone": "Asia/Shanghai"})
        wk = store.get_agent("weekly_email_digest")
        rid = asyncio.run(run_report_once(store=store, db_path=str(db), agent=wk,
                                          now=_NOW, aggregate_fn=self._mock_agg))
        assert store.get_report(rid)["status"] == "empty"  # 无子报告 → empty

    def test_context_docs_row_passed_to_aggregate(self, db: Path):
        # 增量 2：weekly/monthly 聚合链路同样透传行级 context_docs（monthly 同走
        # summarize_aggregate，此测试即覆盖）。
        store = ReportStore(str(db))
        d = "2026-05-27"
        rid = f"daily_email_digest:daily:{d}"
        store.create_report(report_id=rid, agent_id="daily_email_digest", cadence="daily",
                            report_date=d, window_start="s", window_end="e")
        store.finish_report(rid, status="ready", blocks_json="[]",
                            counts_json='{"total":1}', headline=d)
        seen: dict = {}

        async def spy(**kw):
            seen["context_docs"] = kw.get("context_docs", "MISSING")
            return ReportDraft(headline="周报", overview="ov", model="mk")

        store.update_agent("weekly_email_digest", {"context_docs_json": '["user"]'})
        wk = store.get_agent("weekly_email_digest")
        asyncio.run(run_report_once(store=store, db_path=str(db), agent=wk,
                                    now=_NOW, aggregate_fn=spy))
        assert seen["context_docs"] == ["user"]

    def test_monthly_aggregates_daily_reports(self, db: Path):
        """方案 A：月报聚合整月「日报」(非周报)。seed 5 月日报 → monthly 读到并综合;
        旧逻辑(月报读周报)下 seed 的 daily 读不到 → empty, 故此测试能区分新旧。

        v28 (dogfood #9): monthly_email_digest 不再默认播种，测试需手动建行（聚合逻辑不受影响）。
        """
        store = ReportStore(str(db))
        # v28 起 monthly_email_digest 不再自动播种：手动建行以测试聚合逻辑（逻辑本身未移除）。
        store.create_agent(
            "monthly_email_digest", type="report", title="邮件月报（测试）",
            enabled=False, model="claude-opus-4-8",
        )
        store.update_agent("monthly_email_digest", {
            "schedule_json": '{"cadence": "monthly", "hours": [9], "day_of_month": 1}',
            "window_hours": 720,
        })
        # _NOW=2026-06-02 → 上一个自然月 5 月 [5-01, 5-31]；seed 2 份日报(缺其余 29 天)
        for d in ["2026-05-01", "2026-05-15"]:
            rid = f"daily_email_digest:daily:{d}"
            store.create_report(report_id=rid, agent_id="daily_email_digest", cadence="daily",
                                report_date=d, window_start="s", window_end="e")
            store.finish_report(rid, status="ready",
                                blocks_json=json.dumps([{"type": "overview", "text": f"{d} 概览"}]),
                                counts_json=json.dumps({"total": 10, "replied": 2}), headline=d)
        store.update_agent("monthly_email_digest", {"timezone": "Asia/Shanghai"})
        mo = store.get_agent("monthly_email_digest")
        rid = asyncio.run(run_report_once(store=store, db_path=str(db), agent=mo,
                                          now=_NOW, aggregate_fn=self._mock_agg))
        rep = store.get_report(rid)
        assert rep["status"] == "ready"                 # 读到 daily(旧逻辑找 weekly 会 empty)
        c = json.loads(rep["counts_json"])
        assert c["total"] == 20 and c["replied"] == 4   # 2 份日报 counts 汇总
        ov = next((b["text"] for b in json.loads(rep["blocks_json"])["blocks"]
                   if b["type"] == "overview"), "")
        assert "缺失" in ov                             # 29 天缺 → 标注


# ============================================================
# MCP connector PR3：报告 Agent 是第三个调用方
# ============================================================


class TestConnectorGrants:
    def test_connector_grants_of_parses_report_and_custom_rows(self):
        from src.reports.wire import connector_grants_of

        row = {"tool_policy_json": json.dumps(
            {"v": 1, "grant_connectors": {"notion": "read", "atlassian": "update"}}
        )}
        assert connector_grants_of(row) == (("atlassian", "update"), ("notion", "read"))

    def test_connector_grants_of_is_lenient_and_fail_closed(self):
        """坏 / 缺失 tool_policy_json → () = 无授权（不抛、不放宽）。"""
        from src.reports.wire import connector_grants_of

        for raw in (None, "", "{not json", '{"v":1}', '["notion"]',
                    '{"v":1,"grant_connectors":{"notion":"delete"}}'):
            assert connector_grants_of({"tool_policy_json": raw}) == (), raw

    def test_report_row_projects_grant_connectors_for_roundtrip(self):
        """report 行的 tool_policy 只投影 grant_connectors（其余键维持 custom-only）。"""
        from src.reports.wire import resolve_agent

        base = {"id": "d", "type": "report", "enabled": 1, "title": "D",
                "schedule_json": '{"cadence":"daily","hours":[9]}'}
        out = resolve_agent({**base, "tool_policy_json": json.dumps(
            {"v": 1, "allowed_tools": ["email_get"], "grant_connectors": {"notion": "read"}}
        )})
        assert out["tool_policy"] == {"v": 1, "grant_connectors": {"notion": "read"}}
        # 未配 → None（前端显示"没配"，与本 task 前一致）。
        assert resolve_agent({**base, "tool_policy_json": None})["tool_policy"] is None
        assert resolve_agent(
            {**base, "tool_policy_json": json.dumps({"v": 1, "grant_exec": True})}
        )["tool_policy"] is None

    def test_worker_passes_row_grants_to_agentic(self, db: Path):
        """worker 把行的 grant_connectors 透传给 summarize_report_agentic。"""
        _insert(db, 1, labels=_labels())
        store = ReportStore(str(db))
        seen: dict = {}

        async def spy(**kw):
            seen["grants"] = kw.get("connector_grants", "MISSING")
            return ReportDraft(headline="h", overview="ov", model="mk")

        agent = store.get_agent("daily_email_digest")
        asyncio.run(run_report_once(store=store, db_path=str(db), agent=agent,
                                    now=_NOW, agentic_fn=spy))
        assert seen["grants"] == ()  # 未配 → 不挂任何 connector 工具

        store.update_agent("daily_email_digest", {"tool_policy_json": json.dumps(
            {"v": 1, "grant_connectors": {"notion": "write"}}
        )})
        agent = store.get_agent("daily_email_digest")
        asyncio.run(run_report_once(store=store, db_path=str(db), agent=agent,
                                    now=_NOW, agentic_fn=spy))
        assert seen["grants"] == (("notion", "write"),)

    def test_agentic_mounts_connector_tools_only_with_grants(self, db: Path, monkeypatch):
        """summarizer：grants 非空 → connector 工具进 tools；空 / flag off → 字节级现状。"""
        from src.reports.summarizer import summarize_report_agentic

        captured: dict = {}

        class _FakeClient:
            async def run_tool_loop(self, **kwargs):
                captured["tools"] = [t["name"] for t in kwargs["tools"]]
                captured["handlers"] = sorted(kwargs["tool_handlers"])
                from src.llm_agent.client import ToolLoopResult

                return ToolLoopResult(
                    final_input={"headline": "h", "overview": "o", "sections": []},
                    iterations=1, input_tokens=1, output_tokens=1,
                    cache_read_input_tokens=0, model="m", latency_ms=1,
                )

            async def close(self):
                pass

        def _fake_factory(grants, **kw):
            if not grants:
                return [], {}
            return (
                [{"name": "mcp__notion__search", "description": "d",
                  "input_schema": {"type": "object", "properties": {}}}],
                {"mcp__notion__search": lambda inp: "ok"},
            )

        monkeypatch.setattr(
            "src.reports.summarizer.build_connector_llm_tools", _fake_factory
        )
        common = dict(briefs=[], counts={}, db_path=str(db), client=_FakeClient())

        asyncio.run(summarize_report_agentic(**common))  # 默认无 grants
        assert "mcp__notion__search" not in captured["tools"]
        assert captured["tools"][-1] == "build_report"  # 终止工具仍在末尾

        asyncio.run(summarize_report_agentic(
            **common, connector_grants=(("notion", "read"),)
        ))
        assert "mcp__notion__search" in captured["tools"]
        assert "mcp__notion__search" in captured["handlers"]
        assert captured["tools"][-1] == "build_report"
