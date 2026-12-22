"""GET /api/skills manifest v1 —— 结构 + 字段完整性 + 工具清单 snapshot。

DoD ②：tool 含 name/input_schema/output_schema/auth_scopes/confirmation_tier/
side_effect/handler/mcp_exposed，并通过 snapshot（锁工具清单不漂移）。
"""

from __future__ import annotations

from src.skills.registry import build_manifest

# 工具清单 snapshot（稳定真源；新增/改 tool 必须同步更新此表 → 防意外漂移）。
EXPECTED_TOOLS = {
    "email": {
        "email_get": ("read", "none", ["email:read"], True),
        "email_body": ("read", "none", ["email:read"], True),
        "email_thread": ("read", "none", ["email:read"], True),
        "email_draft": ("write", "edit", ["email:draft"], True),
        "email_send": ("send", "edit", ["email:write"], True),
    },
    "search": {
        "email_search": ("read", "none", ["email:read"], True),
        "attachment_search": ("read", "none", ["attachment:read"], True),
    },
    "report": {
        "report_list": ("read", "none", ["report:read"], True),
        "report_get": ("read", "none", ["report:read"], True),
        "report_run": ("external_call", "preview", ["report:run"], True),
    },
    "calendar": {
        "calendar_events": ("read", "none", ["calendar:read"], True),
        "calendar_event_get": ("read", "none", ["calendar:read"], True),
        "calendar_event_rsvp": ("send", "edit", ["calendar:write"], True),
        "calendar_event_reschedule": ("external_call", "edit", ["calendar:write"], True),
        "calendar_event_delete": ("external_call", "edit", ["calendar:write"], True),
    },
    "notion_agent": {
        # 07-21 (codex HIGH-2) — edit tier (was preview): the invoke chokepoint now requires an
        # explicit boolean confirm=true, so a direct /api/skills/invoke of this external-AI /
        # irreversible-write tool can't skip confirmation. side_effect stays external_call.
        "notion_agent_chat": ("external_call", "edit", ["notion_agent:invoke"], False),
    },
    # Configuration/workflow-only builtin. The six CRUD tools live in the gateway and remain
    # manual-chat-only capability changes rather than manifest invocation tools.
    "custom_agent": {},
    "skill_creator": {},
    # 0812 —— Matter follow-up methodology. Zero tools on purpose: the matter_* tools live in the
    # gateway and are CORE_UNGATED there (with approval guarding the mixed family),
    # so this skill teaches the method rather than unlocking a capability.
    "matters": {},
    # 10-26 —— 四块对外读面 + 唯一一个触发型写（custom_agent_run_now）。
    "contacts": {
        "contact_search": ("read", "none", ["contacts:read"], True),
        "contact_get": ("read", "none", ["contacts:read"], True),
        "contact_list_mails": ("read", "none", ["contacts:read"], True),
    },
    "library": {
        "library_list": ("read", "none", ["library:read"], True),
        "library_search": ("read", "none", ["library:read"], True),
        "library_read": ("read", "none", ["library:read"], True),
    },
    "matter_lookup": {
        "matter_find": ("read", "none", ["matters:read"], True),
        "matter_get": ("read", "none", ["matters:read"], True),
        "matter_attention_list": ("read", "none", ["matters:read"], True),
    },
    "agents": {
        "custom_agent_list": ("read", "none", ["agents:read"], True),
        "custom_agent_get": ("read", "none", ["agents:read"], True),
        "custom_agent_run_now": ("external_call", "edit", ["agents:run"], True),
    },
    # 10-27 —— 对外写工具（scope 默认不授）。
    "email_organize": {
        "email_flag": ("write", "preview", ["email:organize"], True),
        "email_pin": ("write", "preview", ["email:organize"], True),
        "email_archive": ("write", "preview", ["email:organize"], True),
    },
    "matter_write": {
        "matter_create": ("write", "preview", ["matters:write"], True),
        "matter_add_note": ("write", "preview", ["matters:write"], True),
        "matter_item_add": ("write", "preview", ["matters:write"], True),
        "matter_item_update": ("write", "preview", ["matters:write"], True),
        "matter_item_move": ("write", "preview", ["matters:write"], True),
    },
    "artifact_studio": {},
    "teams": {
        "teams_conversations_list": ("read", "none", ["teams:read"], True),
        "teams_messages_read": ("read", "none", ["teams:read"], True),
        "teams_search": ("read", "none", ["teams:read"], True),
        "teams_attention_list": ("read", "none", ["teams:read"], True),
        "teams_digests_list": ("read", "none", ["teams:read"], True),
        "teams_meeting_transcript_get": ("read", "none", ["teams:read"], True),
        "teams_people_search": ("read", "none", ["teams:read"], True),
        "teams_draft_reply": ("write", "edit", ["teams:draft"], True),
        "teams_send_message": ("send", "edit", ["teams:write"], True),
    },
}


def test_manifest_snapshot_owner():
    """principal=None（owner 视角）→ 全部 skill/tool 可见，清单与 snapshot 逐字段一致。"""
    m = build_manifest(None, generated_at="2026-06-21T00:00:00+00:00")
    assert m.manifest_version == "1.0"
    got = {
        s.name: {
            t.name: (t.side_effect, t.confirmation_tier, t.auth_scopes, t.mcp_exposed)
            for t in s.tools
        }
        for s in m.skills
    }
    assert got == EXPECTED_TOOLS


def test_manifest_tool_fields_complete():
    """每个 tool 必填字段齐全（DoD ②）。"""
    m = build_manifest(None, generated_at="2026-06-21T00:00:00+00:00")
    for skill in m.skills:
        for tool in skill.tools:
            assert isinstance(tool.name, str) and tool.name
            assert isinstance(tool.input_schema, dict) and tool.input_schema.get("type") == "object"
            assert isinstance(tool.output_schema, dict) and tool.output_schema
            assert isinstance(tool.auth_scopes, list) and tool.auth_scopes
            assert tool.confirmation_tier in ("none", "preview", "edit")
            assert tool.side_effect in ("read", "write", "external_call", "send")
            assert tool.handler.kind in ("service", "repository", "subprocess", "api")
            assert tool.handler.target
            assert isinstance(tool.mcp_exposed, bool)


def test_manifest_http_shape(skill_client):
    """GET /api/skills (bypass on) → 200 envelope，data 是 manifest dict。"""
    r = skill_client.get("/api/skills")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "success"
    data = body["data"]
    assert data["manifest_version"] == "1.0"
    names = {s["name"] for s in data["skills"]}
    assert names == set(EXPECTED_TOOLS)
    assert body["meta"]["skills"] == len(EXPECTED_TOOLS)


def test_manifest_scopes_within_known_catalog():
    """codex low 回归：每个 tool.auth_scopes ⊆ KNOWN_SCOPES（防 manifest↔key-store scope 漂移）。

    若 manifest 用了 key store 不认的 scope，该 tool 将永远无法被任何 key 授权（ungrantable）。
    """
    from src.security.api_keys import KNOWN_SCOPES

    m = build_manifest(None, generated_at="x")
    for s in m.skills:
        for t in s.tools:
            for sc in t.auth_scopes:
                assert sc in KNOWN_SCOPES, f"{s.name}.{t.name} scope {sc!r} not in KNOWN_SCOPES"


def test_send_tool_always_edit_confirmation():
    """发信工具恒 confirmation_tier=edit + side_effect=send（硬约束）。"""
    m = build_manifest(None, generated_at="x")
    send = next(t for s in m.skills for t in s.tools if t.name == "email_send")
    assert send.confirmation_tier == "edit"
    assert send.side_effect == "send"
