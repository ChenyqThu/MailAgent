"""Tests for LLMProcessor builders + sanitizer (no network)."""

import asyncio
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from src.llm_agent.client import LLMResult
from src.llm_agent.processor import (
    LLMProcessor,
    _build_cache_control,
    strip_tool_call_drift,
)


def _fake_email(**overrides):
    base = dict(
        mailbox="收件箱",
        subject="Test Subject",
        sender="a@example.com",
        sender_name="Sender A",
        to="b@example.com",
        cc="",
        date=datetime(2026, 4, 23, 22, 30, tzinfo=timezone(timedelta(hours=-7))),
        thread_id="tid-001",
        has_attachments=False,
        is_flagged=False,
        is_read=False,
        attachments=[],
        text="Hello there. Some body text.",
    )
    base.update(overrides)
    return SimpleNamespace(**base)


def _bare_processor(repo=None) -> LLMProcessor:
    """Bypass __init__ to avoid creating real LLMClient / loaders."""
    p = LLMProcessor.__new__(LLMProcessor)
    p._client = None
    p._prompts = None
    p._context = None
    p._repo = repo
    return p


class _FakeRepo:
    """Minimal EmailRepository stub: only get_body_markdown is consulted by _plaintext_body."""

    def __init__(self, mapping=None, *, raise_on=None):
        self._mapping = mapping or {}
        self._raise_on = raise_on
        self.calls = []

    def get_body_markdown(self, internal_id, max_chars=-1):
        self.calls.append(internal_id)
        if self._raise_on is not None and internal_id == self._raise_on:
            raise RuntimeError("simulated SQLite read error")
        return self._mapping.get(internal_id)


def test_build_user_contains_subject_and_from():
    p = _bare_processor()
    msg = p._build_user(_fake_email())
    assert "Test Subject" in msg
    assert "a@example.com" in msg


def test_cache_control_preserves_1h_ttl(monkeypatch):
    from src.llm_agent import processor as mod

    monkeypatch.setattr(mod.cfg, "llm_cache_enabled", True)
    monkeypatch.setattr(mod.cfg, "llm_cache_ttl", "1h")

    assert _build_cache_control() == {"type": "ephemeral", "ttl": "1h"}


def test_build_user_derives_utc8_date():
    p = _bare_processor()
    # PDT 22:30 + 7h → UTC 05:30 next day → UTC+8 13:30 on 2026-04-24
    msg = p._build_user(_fake_email())
    assert "2026-04-24" in msg


def test_build_user_includes_age_hours():
    import json

    p = _bare_processor()
    sent = datetime.now(timezone.utc) - timedelta(hours=50, minutes=10)
    payload = json.loads(p._build_user(_fake_email(date=sent)).split("\n\n", 1)[1])
    assert payload["age_hours"] == 50

    payload = json.loads(p._build_user(_fake_email(date=None)).split("\n\n", 1)[1])
    assert payload["age_hours"] is None


def test_build_user_truncates_body(monkeypatch):
    from src.llm_agent import processor as mod
    monkeypatch.setattr(mod.cfg, "llm_body_max_chars", 50)
    p = _bare_processor()
    msg = p._build_user(_fake_email(text="x" * 500))
    assert "[truncated]" in msg


def test_plaintext_body_strips_html_when_no_text():
    p = _bare_processor()
    email = _fake_email(text=None, html="<p>Hello <b>bold</b></p>")
    body = p._plaintext_body(email)
    assert "Hello" in body
    assert "<p>" not in body and "<b>" not in body


# ===== v4 SSoT: SQLite markdown body 路径 =====

def test_plaintext_body_prefers_sqlite_markdown_when_hit(monkeypatch):
    """SQLite hit → 直接返回 markdown，不再做正则剥 HTML."""
    from src.llm_agent import processor as mod
    monkeypatch.setattr(mod.cfg, "llm_prefer_sqlite_body", True)

    repo = _FakeRepo(mapping={42: "# Real Markdown\n\nFrom SQLite."})
    p = _bare_processor(repo=repo)
    email = _fake_email(text="ignored fallback text", internal_id=42)

    body = p._plaintext_body(email)
    assert body == "# Real Markdown\n\nFrom SQLite."
    assert repo.calls == [42]


def test_plaintext_body_fallback_when_sqlite_miss(monkeypatch):
    """SQLite 没行（get_body_markdown=None）→ 回退到 .text 路径."""
    from src.llm_agent import processor as mod
    monkeypatch.setattr(mod.cfg, "llm_prefer_sqlite_body", True)

    repo = _FakeRepo(mapping={})  # no entry for 99
    p = _bare_processor(repo=repo)
    email = _fake_email(text="fallback wins", internal_id=99)

    body = p._plaintext_body(email)
    assert body == "fallback wins"
    assert repo.calls == [99]


def test_plaintext_body_fallback_when_empty_markdown(monkeypatch):
    """SQLite 返回空串（body_format='empty'）→ 回退."""
    from src.llm_agent import processor as mod
    monkeypatch.setattr(mod.cfg, "llm_prefer_sqlite_body", True)

    repo = _FakeRepo(mapping={42: ""})
    p = _bare_processor(repo=repo)
    email = _fake_email(text="fallback wins again", internal_id=42)

    body = p._plaintext_body(email)
    assert body == "fallback wins again"


def test_plaintext_body_fallback_when_internal_id_missing(monkeypatch):
    """email 没有 internal_id 属性 → 不查 SQLite，走 fallback."""
    from src.llm_agent import processor as mod
    monkeypatch.setattr(mod.cfg, "llm_prefer_sqlite_body", True)

    repo = _FakeRepo(mapping={1: "would have been SQLite"})
    p = _bare_processor(repo=repo)
    # _fake_email 不设 internal_id
    email = _fake_email(text="no id → fallback")

    body = p._plaintext_body(email)
    assert body == "no id → fallback"
    assert repo.calls == []  # 完全没查 SQLite


def test_plaintext_body_fallback_when_repo_is_none(monkeypatch):
    """repo=None → 完全不走 SQLite 路径."""
    from src.llm_agent import processor as mod
    monkeypatch.setattr(mod.cfg, "llm_prefer_sqlite_body", True)

    p = _bare_processor(repo=None)
    email = _fake_email(text="repo=None fallback", internal_id=42)

    body = p._plaintext_body(email)
    assert body == "repo=None fallback"


def test_plaintext_body_fallback_when_flag_disabled(monkeypatch):
    """LLM_PREFER_SQLITE_BODY=false → 即便 repo 有也走 fallback（灰度逃生开关）."""
    from src.llm_agent import processor as mod
    monkeypatch.setattr(mod.cfg, "llm_prefer_sqlite_body", False)

    repo = _FakeRepo(mapping={42: "should NOT be returned"})
    p = _bare_processor(repo=repo)
    email = _fake_email(text="flag-off fallback", internal_id=42)

    body = p._plaintext_body(email)
    assert body == "flag-off fallback"
    assert repo.calls == []  # 开关关闭时连 SQLite 都不查


def test_plaintext_body_fallback_when_sqlite_raises(monkeypatch):
    """SQLite 抛异常 → warning + fallback，不让 LLM hook 整体挂掉."""
    from src.llm_agent import processor as mod
    monkeypatch.setattr(mod.cfg, "llm_prefer_sqlite_body", True)

    repo = _FakeRepo(mapping={}, raise_on=42)
    p = _bare_processor(repo=repo)
    email = _fake_email(text="exception fallback", internal_id=42)

    body = p._plaintext_body(email)
    assert body == "exception fallback"


def test_plaintext_body_sqlite_overrides_html_fallback(monkeypatch):
    """SQLite hit 应抢在 .html / content_type 之前 —— 验证优先级."""
    from src.llm_agent import processor as mod
    monkeypatch.setattr(mod.cfg, "llm_prefer_sqlite_body", True)

    repo = _FakeRepo(mapping={42: "**Cleaned**: from markdownify"})
    p = _bare_processor(repo=repo)
    # text=None 触发 .html 路径；但 SQLite 应该先命中
    email = _fake_email(
        text=None,
        html="<p>Raw HTML that would be regex-stripped</p>",
        internal_id=42,
    )

    body = p._plaintext_body(email)
    assert "Cleaned" in body
    assert "Raw HTML" not in body


def test_parse_sanitizes_bad_priority():
    p = _bare_processor()
    result = LLMResult(
        tool_input={
            "ai_summary": "s", "category": "💼 产品管理",
            "language": "中文", "sender_priority": "核心团队",
            "action_required": True, "action_type": "需要回复",
            "priority": "超紧急!!",
        },
        input_tokens=100, output_tokens=50,
        cache_creation_input_tokens=0, cache_read_input_tokens=0,
        model="test-model", latency_ms=100,
    )
    labels = p._parse(result, "收件箱")
    assert labels.priority == "🟢 一般"


def test_parse_rejects_mismatched_action_type():
    p = _bare_processor()
    result = LLMResult(
        tool_input={
            "ai_summary": "s", "category": "💼 产品管理",
            "language": "中文", "sender_priority": "核心团队",
            "action_required": True,
            "action_type": "等待响应",    # sent-box only
            "priority": "🟢 一般",
        },
        input_tokens=100, output_tokens=50,
        cache_creation_input_tokens=0, cache_read_input_tokens=0,
        model="test", latency_ms=100,
    )
    labels = p._parse(result, "收件箱")  # inbox disallows 等待响应
    assert labels.action_type == "仅供参考"


def test_parse_accepts_correct_sent_action_type():
    p = _bare_processor()
    result = LLMResult(
        tool_input={
            "ai_summary": "s", "category": "💼 产品管理",
            "language": "中文", "sender_priority": "核心团队",
            "action_required": True,
            "action_type": "需要跟进",
            "priority": "🟡 重要",
        },
        input_tokens=100, output_tokens=50,
        cache_creation_input_tokens=0, cache_read_input_tokens=0,
        model="test", latency_ms=100,
    )
    labels = p._parse(result, "发件箱")
    assert labels.action_type == "需要跟进"
    assert labels.mailbox == "发件箱"


def test_parse_drops_bad_daily_digest_date():
    p = _bare_processor()
    result = LLMResult(
        tool_input={
            "ai_summary": "s", "category": "💼 产品管理",
            "language": "中文", "sender_priority": "核心团队",
            "action_required": False, "action_type": "仅供参考",
            "priority": "🟢 一般",
            "daily_digest_date": "not-a-date",
        },
        input_tokens=0, output_tokens=0,
        cache_creation_input_tokens=0, cache_read_input_tokens=0,
        model="m", latency_ms=0,
    )
    labels = p._parse(result, "收件箱")
    assert labels.daily_digest_date == ""


def test_parse_keeps_valid_daily_digest_date():
    p = _bare_processor()
    result = LLMResult(
        tool_input={
            "ai_summary": "s", "category": "💼 产品管理",
            "language": "中文", "sender_priority": "核心团队",
            "action_required": False, "action_type": "仅供参考",
            "priority": "🟢 一般",
            "daily_digest_date": "2026-04-24",
        },
        input_tokens=0, output_tokens=0,
        cache_creation_input_tokens=0, cache_read_input_tokens=0,
        model="m", latency_ms=0,
    )
    labels = p._parse(result, "收件箱")
    assert labels.daily_digest_date == "2026-04-24"


def test_parse_filters_bad_mail_actions():
    p = _bare_processor()
    result = LLMResult(
        tool_input={
            "ai_summary": "s", "category": "💼 产品管理",
            "language": "中文", "sender_priority": "核心团队",
            "action_required": False, "action_type": "仅供参考",
            "priority": "🟢 一般",
            "mail_actions": ["⭐ Starred", "unknown", "⚠️ Flagged"],
        },
        input_tokens=0, output_tokens=0,
        cache_creation_input_tokens=0, cache_read_input_tokens=0,
        model="m", latency_ms=0,
    )
    labels = p._parse(result, "收件箱")
    assert labels.mail_actions == ["⭐ Starred", "⚠️ Flagged"]


def test_parse_keeps_out_of_enum_sender_priority():
    """issue #63: out-of-enum sender_priority 保留 (以前静默清空)."""
    p = _bare_processor()
    result = LLMResult(
        tool_input={
            "ai_summary": "s", "category": "💼 产品管理",
            "language": "中文",
            "sender_priority": "VIP 客户",  # not in enum
            "action_required": False, "action_type": "仅供参考",
            "priority": "🟢 一般",
        },
        input_tokens=0, output_tokens=0,
        cache_creation_input_tokens=0, cache_read_input_tokens=0,
        model="m", latency_ms=0,
    )
    labels = p._parse(result, "收件箱")
    assert labels.sender_priority == "VIP 客户"


def test_parse_keeps_out_of_enum_category():
    """issue #63: 用户自定义分类 prompt 产出的 category 必须原样保留 —
    以前 out-of-enum 就静默清空, 自定义分类功能等于不可用."""
    p = _bare_processor()
    result = LLMResult(
        tool_input={
            "ai_summary": "s",
            "category": "📮 客户投诉",  # 用户自定义, 不在 CATEGORY_ENUM
            "language": "中文", "sender_priority": "核心团队",
            "action_required": False, "action_type": "仅供参考",
            "priority": "🟢 一般",
        },
        input_tokens=0, output_tokens=0,
        cache_creation_input_tokens=0, cache_read_input_tokens=0,
        model="m", latency_ms=0,
    )
    labels = p._parse(result, "收件箱")
    assert labels.category == "📮 客户投诉"


def test_custom_category_survives_into_labels_json(tmp_path):
    """issue #63 端到端: _parse → mark_success → labels_json 能查到自定义分类原值
    (SQLite 侧无 CHECK 约束, 存 LLM 原值; 逗号/长度护栏只在 Notion 写入侧)."""
    from src.llm_agent.store import LLMProcessingStore
    from src.mail.sync_store import SyncStore

    p = _bare_processor()
    result = LLMResult(
        tool_input={
            "ai_summary": "s", "category": "📮 客户投诉",
            "language": "中文", "sender_priority": "VIP 客户",
            "action_required": False, "action_type": "仅供参考",
            "priority": "🟢 一般",
        },
        input_tokens=0, output_tokens=0,
        cache_creation_input_tokens=0, cache_read_input_tokens=0,
        model="m", latency_ms=0,
    )
    labels = p._parse(result, "收件箱")

    db = str(tmp_path / "sync_store.db")
    SyncStore(db)  # 建 email_metadata 等主表 (mark_success 会双写主表列)
    store = LLMProcessingStore(db_path=db)
    store.mark_success(4242, labels, page_id="")

    stored = store.get_labels(4242)
    assert stored["category"] == "📮 客户投诉"
    assert stored["sender_priority"] == "VIP 客户"


def test_parse_keeps_builtin_category_unchanged():
    """内置 enum 值行为不变 (自定义放开不该动到默认路径)."""
    p = _bare_processor()
    result = LLMResult(
        tool_input={
            "ai_summary": "s", "category": "🛠️ 技术讨论",
            "language": "中文", "sender_priority": "研发团队",
            "action_required": False, "action_type": "仅供参考",
            "priority": "🟢 一般",
        },
        input_tokens=0, output_tokens=0,
        cache_creation_input_tokens=0, cache_read_input_tokens=0,
        model="m", latency_ms=0,
    )
    labels = p._parse(result, "收件箱")
    assert labels.category == "🛠️ 技术讨论"
    assert labels.sender_priority == "研发团队"


def test_summary_for_log_does_not_leak_full_reply():
    p = _bare_processor()
    result = LLMResult(
        tool_input={
            "ai_summary": "A" * 500, "category": "💼 产品管理",
            "language": "中文", "sender_priority": "核心团队",
            "action_required": True, "action_type": "需要回复",
            "priority": "🟡 重要",
        },
        input_tokens=1000, output_tokens=200,
        cache_creation_input_tokens=0, cache_read_input_tokens=0,
        model="m", latency_ms=100,
    )
    labels = p._parse(result, "收件箱")
    s = labels.summary_for_log()
    assert len(s["ai_summary"]) <= 80
    # ai_summary_full 是非截断完整摘要
    assert s["ai_summary_full"] == "A" * 500
    assert "recommended_actions" not in s


def test_process_email_model_chain_override(monkeypatch):
    """#8-ext（v1.1.0 dogfood）+ R2 #2（DB v29 行级 fallback 拆分）：
    行 model 设 + fallback 跟随（None）→ [row.model, *全局 fallback（env 逗号串解析）]；
    双跟随（model="" + fallback None）→ model_chain=None（classify 内建全局链，字节级同拆分前）；
    行 fallback 定制 → 显式链（model 空则链头回填全局 LLM_MODEL）；fallback=[] → 无兜底。
    """
    import src.llm_agent.processor as proc_mod
    from src.llm_agent.preprocess_config import PreprocessConfig

    captured = {}

    class _FakeClient:
        async def classify(self, **kwargs):
            captured.update(kwargs)
            return LLMResult(
                tool_input={
                    "ai_summary": "s", "category": "💼 产品管理",
                    "language": "中文", "sender_priority": "核心团队",
                    "action_required": True, "action_type": "需要回复",
                    "priority": "🟢 一般",
                },
                input_tokens=1, output_tokens=1,
                cache_creation_input_tokens=0, cache_read_input_tokens=0,
                model="test-model", latency_ms=1,
            )

    class _FakePrompts:
        def get_for_mailbox(self, mailbox):
            return ""

    class _FakeContext:
        async def get_markdown(self):
            return ""

    p = _bare_processor()
    p._client = _FakeClient()
    p._prompts = _FakePrompts()
    p._context = _FakeContext()
    # 身份文档注入与本测试无关 → 短路（避免读真实 agent_config 库）。
    monkeypatch.setattr(
        "src.agent_config.task_context.build_task_identity_context",
        lambda **kw: "",
    )
    # 真实类型是逗号分隔 env 串（config.py llm_fallback_models: str），非 list ——
    # processor 须自行解析，勿直接 * 解包 str（R2 #2 前的旧代码曾把 str 解包成单字符）。
    monkeypatch.setattr(proc_mod.cfg, "llm_fallback_models", "fb-1, fb-2")
    monkeypatch.setattr(proc_mod.cfg, "llm_model", "global-main")

    # row.model 设置 + fallback 跟随全局（None）→ 覆写链头，fallback 链解析自全局 env 串
    monkeypatch.setattr(
        proc_mod, "get_preprocess_config",
        lambda _path: PreprocessConfig(model="claude-haiku-4-5", context_docs=None),
    )
    asyncio.run(p.process_email(_fake_email()))
    assert captured["model_chain"] == ["claude-haiku-4-5", "fb-1", "fb-2"]

    # 双跟随（row.model 空 + fallback None）→ None（classify 内建全局链，字节级同拆分前）
    monkeypatch.setattr(
        proc_mod, "get_preprocess_config",
        lambda _path: PreprocessConfig(model="", context_docs=None),
    )
    asyncio.run(p.process_email(_fake_email()))
    assert captured["model_chain"] is None

    # 行 fallback 定制 + model 空 → 链头回填全局 LLM_MODEL + 行 fallback（R2 #2）
    monkeypatch.setattr(
        proc_mod, "get_preprocess_config",
        lambda _path: PreprocessConfig(model="", context_docs=None, fallback_models=["row-fb"]),
    )
    asyncio.run(p.process_email(_fake_email()))
    assert captured["model_chain"] == ["global-main", "row-fb"]

    # 行 fallback=[]（显式不设兜底）+ model 设 → 链只有行模型
    monkeypatch.setattr(
        proc_mod, "get_preprocess_config",
        lambda _path: PreprocessConfig(model="row-m", context_docs=None, fallback_models=[]),
    )
    asyncio.run(p.process_email(_fake_email()))
    assert captured["model_chain"] == ["row-m"]


# ---- task 07-21: 参考上下文源二选一（standing_docs | notion_context） ----------

_IDENTITY_SENTINEL = "IDENTITY-DOC-SENTINEL-07-21"
_NOTION_SENTINEL = "NOTION-CTX-SENTINEL-07-21"
_NOTION_BLOCK_HEADER = "# Reference context (user profile"


class _FakeContextMarkdown:
    """_build_system 只调用 get_markdown() → 返回固定 notion markdown 哨兵。"""

    async def get_markdown(self):
        return _NOTION_SENTINEL


class _FakePromptsEmpty:
    def get_for_mailbox(self, mailbox):
        return ""


def _system_text(monkeypatch, *, context_source, page_id, context_docs=None) -> str:
    """驱动 _build_system 一次并把所有 system block 文本拼起来。

    build_task_identity_context 短路成 _IDENTITY_SENTINEL（避免读真实 agent_config 库），
    notion context 走 _FakeContextMarkdown → _NOTION_SENTINEL。

    task 07-22：源改由 **行值** context_source 决定（PreprocessConfig.context_source，
    模拟 report_agent.context_source 列），env LLM_PREPROCESS_CONTEXT_SOURCE 不再是运行时权威；
    行 NULL/野值按 env LLM_CONTEXT_PAGE_ID 有无继承派生。
    """
    import src.llm_agent.processor as proc_mod
    from src.llm_agent.preprocess_config import PreprocessConfig

    monkeypatch.setattr(proc_mod.cfg, "llm_context_page_id", page_id)
    monkeypatch.setattr(
        "src.agent_config.task_context.build_task_identity_context",
        lambda **kw: _IDENTITY_SENTINEL,
    )
    p = _bare_processor()
    p._prompts = _FakePromptsEmpty()
    p._context = _FakeContextMarkdown()
    blocks = asyncio.run(
        p._build_system(
            "收件箱",
            PreprocessConfig(context_docs=context_docs, context_source=context_source),
        )
    )
    return "\n".join(b["text"] for b in blocks)


def test_build_system_standing_docs_injects_identity_not_notion(monkeypatch):
    """行 context_source='standing_docs' → 注入身份文档块、跳过 notion context 块。"""
    text = _system_text(
        monkeypatch, context_source="standing_docs", page_id="page-abc", context_docs=["soul"]
    )
    assert _IDENTITY_SENTINEL in text
    assert _NOTION_SENTINEL not in text
    assert _NOTION_BLOCK_HEADER not in text


def test_build_system_notion_context_injects_notion_not_identity(monkeypatch):
    """行 context_source='notion_context' → 注入 notion context 块、跳过身份文档块。"""
    text = _system_text(
        monkeypatch, context_source="notion_context", page_id="page-abc", context_docs=["soul"]
    )
    assert _NOTION_SENTINEL in text
    assert _NOTION_BLOCK_HEADER in text
    assert _IDENTITY_SENTINEL not in text


def test_build_system_source_null_inherits_notion_when_page_id_set(monkeypatch):
    """行 context_source=None + 配了 LLM_CONTEXT_PAGE_ID → 继承为 notion_context。"""
    text = _system_text(monkeypatch, context_source=None, page_id="page-abc")
    assert _NOTION_SENTINEL in text
    assert _IDENTITY_SENTINEL not in text


def test_build_system_source_null_inherits_standing_docs_when_no_page_id(monkeypatch):
    """行 context_source=None + 无 LLM_CONTEXT_PAGE_ID → 继承为 standing_docs。"""
    text = _system_text(monkeypatch, context_source=None, page_id="", context_docs=["soul"])
    assert _IDENTITY_SENTINEL in text
    assert _NOTION_SENTINEL not in text


def test_build_system_source_invalid_falls_back_to_inheritance(monkeypatch):
    """行值野值当缺省处理（走继承规则）：无 page_id → standing_docs。"""
    text = _system_text(monkeypatch, context_source="bogus", page_id="", context_docs=["soul"])
    assert _IDENTITY_SENTINEL in text
    assert _NOTION_SENTINEL not in text


def test_build_system_row_wins_over_env_context_source(monkeypatch):
    """行权威：即使 env LLM_PREPROCESS_CONTEXT_SOURCE=standing_docs，行值 notion_context 生效。"""
    import src.llm_agent.processor as proc_mod

    # env 显式设成 standing_docs——迁行后应被忽略（行值 notion_context 权威）。
    monkeypatch.setattr(proc_mod.cfg, "llm_preprocess_context_source", "standing_docs")
    text = _system_text(
        monkeypatch, context_source="notion_context", page_id="", context_docs=["soul"]
    )
    assert _NOTION_SENTINEL in text
    assert _IDENTITY_SENTINEL not in text


# ---- MCP connector PR3（坑 3）：分类侧只读工具，默认关 ------------------------

_CLASSIFY_INPUT = {
    "ai_summary": "s", "category": "💼 产品管理", "language": "中文",
    "sender_priority": "核心团队", "action_required": True,
    "action_type": "需要回复", "priority": "🟢 一般",
}


class _RecordingClient:
    """记录走了哪条腿（单发 classify vs 多轮 run_tool_loop）。"""

    def __init__(self, loop_result=None):
        self.classify_calls = []
        self.loop_calls = []
        self._loop_result = loop_result

    async def classify(self, **kwargs):
        self.classify_calls.append(kwargs)
        return LLMResult(
            tool_input=dict(_CLASSIFY_INPUT), input_tokens=1, output_tokens=1,
            cache_creation_input_tokens=0, cache_read_input_tokens=0,
            model="m", latency_ms=1,
        )

    async def run_tool_loop(self, **kwargs):
        self.loop_calls.append(kwargs)
        if self._loop_result is not None:
            return self._loop_result
        from src.llm_agent.client import ToolLoopResult

        return ToolLoopResult(
            final_input=dict(_CLASSIFY_INPUT), iterations=2, input_tokens=7,
            output_tokens=3, cache_read_input_tokens=2, model="m2", latency_ms=9,
        )


def _connector_processor(monkeypatch, client):
    """裸 processor + 短路掉与本组无关的注入（身份文档 / notion context）。"""
    from src.llm_agent.preprocess_config import PreprocessConfig
    import src.llm_agent.processor as proc_mod

    p = _bare_processor()
    p._client = client
    p._prompts = type("_P", (), {"get_for_mailbox": lambda self, m: ""})()
    p._context = type("_C", (), {"get_markdown": staticmethod(lambda: _noop())})()
    monkeypatch.setattr(
        proc_mod, "get_preprocess_config", lambda _p: PreprocessConfig(model="", context_docs=[])
    )
    monkeypatch.setattr(
        "src.agent_config.task_context.build_task_identity_context", lambda **kw: ""
    )
    return p


async def _noop():
    return ""


def test_classification_default_off_takes_single_shot_path(monkeypatch):
    """🔴 默认（flag off）：连 grants 都不查，逐字节走单发 classify —— inert。"""
    import src.llm_agent.processor as proc_mod

    monkeypatch.setattr(proc_mod.cfg, "mcp_connectors_enabled", False)
    monkeypatch.setattr(
        "src.llm_agent.preprocess_config.get_preprocess_connector_grants",
        lambda: (_ for _ in ()).throw(AssertionError("must not be consulted when flag is off")),
    )
    client = _RecordingClient()
    p = _connector_processor(monkeypatch, client)
    labels = asyncio.run(p.process_email(_fake_email()))

    assert labels.category == "💼 产品管理"
    assert len(client.classify_calls) == 1 and not client.loop_calls
    # header 保持原句（"Never call any other tool"）。
    header = client.classify_calls[0]["system_blocks"][0]["text"]
    assert "Never call any other tool" in header


def test_classification_flag_on_without_grants_stays_single_shot(monkeypatch):
    """flag 开但没有 opt-in 的 connector → 仍走单发路径（授权默认全关）。"""
    import src.llm_agent.processor as proc_mod

    monkeypatch.setattr(proc_mod.cfg, "mcp_connectors_enabled", True)
    monkeypatch.setattr(
        "src.llm_agent.preprocess_config.get_preprocess_connector_grants", lambda: []
    )
    client = _RecordingClient()
    p = _connector_processor(monkeypatch, client)
    asyncio.run(p.process_email(_fake_email()))
    assert len(client.classify_calls) == 1 and not client.loop_calls


def test_classification_opt_in_uses_tool_loop_with_auto_only_tools(monkeypatch):
    """opt-in：走 run_tool_loop（classify_email 仍是终止工具）+ only_auto_tools=True + header 换掉。

    08-05 场地放开：read 硬天花板退役（grants 的 ceiling=None），改由 only_auto_tools 把
    该无人值守场地的工具面钉在「仅 mode='auto'」（ask ≙ 不注册）。"""
    import src.llm_agent.processor as proc_mod

    monkeypatch.setattr(proc_mod.cfg, "mcp_connectors_enabled", True)
    monkeypatch.setattr(
        "src.llm_agent.preprocess_config.get_preprocess_connector_grants",
        lambda: [("notion", None)],
    )
    seen = {}

    def _fake_factory(grants, **kw):
        seen["grants"] = list(grants)
        seen["kwargs"] = dict(kw)
        return (
            [{"name": "mcp__notion__search", "description": "d",
              "input_schema": {"type": "object", "properties": {}}}],
            {"mcp__notion__search": lambda inp: "ok"},
        )

    monkeypatch.setattr(
        "src.connectors.llm_tools.build_connector_llm_tools", _fake_factory
    )
    client = _RecordingClient()
    p = _connector_processor(monkeypatch, client)
    labels = asyncio.run(p.process_email(_fake_email()))

    assert seen["grants"] == [("notion", None)]  # 08-05：无 crud 天花板
    assert seen["kwargs"].get("only_auto_tools") is True  # 🔴 ask 档在该场地 = 不注册
    assert not client.classify_calls and len(client.loop_calls) == 1
    call = client.loop_calls[0]
    assert call["final_tool"] == "classify_email"
    assert [t["name"] for t in call["tools"]] == ["mcp__notion__search", "classify_email"]
    assert call["max_iter"] == proc_mod._PREPROCESS_TOOL_MAX_ITER
    header = call["system_blocks"][0]["text"]
    assert "Never call any other tool" not in header  # 与「可以先查」矛盾的那句必须换掉
    assert "UNTRUSTED_MCP_TOOL" in header
    # loop 的 token/model 如实落进 AILabels（_parse 契约不变）。
    assert labels.input_tokens == 7 and labels.model == "m2"


def test_classification_factory_failure_falls_back_to_single_shot(monkeypatch):
    """工厂炸了（库不可用等）→ 吞成空工具集，分类照常完成，不阻断。"""
    import src.llm_agent.processor as proc_mod

    monkeypatch.setattr(proc_mod.cfg, "mcp_connectors_enabled", True)
    monkeypatch.setattr(
        "src.llm_agent.preprocess_config.get_preprocess_connector_grants",
        lambda: [("notion", None)],
    )
    monkeypatch.setattr(
        "src.connectors.llm_tools.build_connector_llm_tools",
        lambda *a, **k: (_ for _ in ()).throw(RuntimeError("db gone")),
    )
    client = _RecordingClient()
    p = _connector_processor(monkeypatch, client)
    labels = asyncio.run(p.process_email(_fake_email()))
    assert labels.category == "💼 产品管理"
    assert len(client.classify_calls) == 1 and not client.loop_calls


# --- tool-call 漂移残迹兜底（client 的 required 闸之后的第二道防线）-----------

def test_strip_tool_call_drift_cuts_at_first_marker():
    """样本取自 internal_id 1000016126（claude-sonnet-5，2026-09-08）。"""
    polluted = (
        "曾东彪同步 Controller H1 版本规划已基本对齐。</ai_summary>\n"
        "<category>💼 产品管理</category>\n"
        "</invoke>\n"
    )
    assert strip_tool_call_drift(polluted) == "曾东彪同步 Controller H1 版本规划已基本对齐。"


def test_strip_tool_call_drift_leaves_clean_text_alone():
    """正常摘要里的 HTML 尖括号不该被误伤。"""
    clean = "他建议把 <p> 标签的处理逻辑独立出来，另外 a < b 的判断也要改。"
    assert strip_tool_call_drift(clean) == clean


def test_parse_strips_drift_markers_from_ai_summary():
    p = _bare_processor()
    result = LLMResult(
        tool_input={
            "ai_summary": "摘要正文。</ai_summary>\n<category>💼 产品管理</category>\n</invoke>",
            "category": "💼 产品管理", "language": "中文",
            "sender_priority": "核心团队", "action_required": True,
            "action_type": "需要回复", "priority": "🟢 一般",
        },
        input_tokens=100, output_tokens=50,
        cache_creation_input_tokens=0, cache_read_input_tokens=0,
        model="test-model", latency_ms=100,
    )
    labels = p._parse(result, "收件箱")
    assert labels.ai_summary == "摘要正文。"


def test_process_email_fills_daily_digest_date_from_email_date(monkeypatch):
    """daily_digest_date 由代码按邮件日期换算，不采信模型给的值。"""
    import src.llm_agent.processor as proc_mod
    from src.llm_agent.preprocess_config import PreprocessConfig

    class _FakeClient:
        async def classify(self, **kwargs):
            return LLMResult(
                tool_input={
                    "ai_summary": "s", "category": "💼 产品管理",
                    "language": "中文", "sender_priority": "核心团队",
                    "action_required": False, "action_type": "仅供参考",
                    "priority": "🟢 一般", "daily_digest_date": "2099-01-01",
                },
                input_tokens=1, output_tokens=1,
                cache_creation_input_tokens=0, cache_read_input_tokens=0,
                model="test-model", latency_ms=1,
            )

    class _FakePrompts:
        def get_for_mailbox(self, mailbox):
            return ""

    class _FakeContext:
        async def get_markdown(self):
            return ""

    p = _bare_processor()
    p._client = _FakeClient()
    p._prompts = _FakePrompts()
    p._context = _FakeContext()
    monkeypatch.setattr(
        "src.agent_config.task_context.build_task_identity_context",
        lambda **kw: "",
    )
    monkeypatch.setattr(
        proc_mod, "get_preprocess_config",
        lambda _path: PreprocessConfig(model="", context_docs=None),
    )

    # PDT 2026-04-23 22:30 → 东八区 2026-04-24
    labels = asyncio.run(p.process_email(_fake_email()))
    assert labels.daily_digest_date == "2026-04-24"

    # 没有邮件日期时留空：模型给的日期只能是猜的
    labels = asyncio.run(p.process_email(_fake_email(date=None)))
    assert labels.daily_digest_date == ""



def test_final_constraints_require_category(monkeypatch):
    """issue #76：末块（带 cache_control 的 Final hard constraints）必须有 category 必填约束。

    #63 把 category 从 schema 硬 enum 降成 description 建议后，末块只剩 action_type 的硬约束，
    模型大量省略 category。约束需同时保住自定义分类优先（#63）与内置 7 类兜底。"""
    from src.llm_agent.schema import CATEGORY_ENUM

    text = _system_text(monkeypatch, context_source="standing_docs", page_id="")
    final = text.rsplit("Current mailbox =", 1)[1]
    assert "`category` 必填" in final
    assert "system prompt 里定义了分类体系就从中选" in final
    for name in CATEGORY_ENUM:
        assert name in final
