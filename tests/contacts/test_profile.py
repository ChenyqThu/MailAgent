from __future__ import annotations

import json
import sqlite3
from datetime import datetime
from types import SimpleNamespace

import pytest
from jsonschema import ValidationError, validate

from src.contacts import profile
from src.contacts.org_frame import parse_org_frame
from src.contacts.profile_config import ContactProfileAgentConfig
from src.contacts.profile_config import get_contact_profile_agent_config
from src.contacts.profile_prompts import PROFILE_TOOL_SCHEMA, build_profile_system_prompt
from src.contacts.taxonomy import strip_evidence_refs
from src.llm_agent.client import LLMResult
from src.mail.sync_store import SyncStore


def _conn(path):
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    return conn


def _seed_contact(
    path,
    contact_id: int,
    *,
    mail_count: int = 50,
    sent_to_count: int = 1,
    kind: str = "person",
    hidden_at=None,
    merged_into=None,
    is_self: int = 0,
    profile_json=None,
    profile_updated_at=None,
    profile_mail_count=None,
    profile_status=None,
    profile_attempted_at=None,
    last_seen_at=None,
    gender=None,
):
    with _conn(path) as conn:
        conn.execute(
            "INSERT INTO contact (id, display_name, kind, hidden_at, merged_into, is_self, "
            "mail_count, sent_to_count, profile_json, profile_updated_at, "
            "profile_mail_count, profile_status, profile_attempted_at, last_seen_at, gender, "
            "created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,1)",
            (
                contact_id,
                f"Person {contact_id}",
                kind,
                hidden_at,
                merged_into,
                is_self,
                mail_count,
                sent_to_count,
                json.dumps(profile_json, ensure_ascii=False) if profile_json else None,
                profile_updated_at,
                profile_mail_count,
                profile_status,
                profile_attempted_at,
                last_seen_at,
                gender,
            ),
        )
        conn.execute(
            "INSERT INTO contact_email (id, contact_id, email_normalized, is_primary, created_at) "
            "VALUES (?,?,?,?,1)",
            (contact_id, contact_id, f"p{contact_id}@example.com", 1),
        )
        conn.commit()


def _seed_mail(
    path,
    contact_id: int,
    internal_id: int,
    body,
    *,
    subject="Subject",
    sender_email=None,
    role="sender",
):
    sender_email = sender_email or f"p{contact_id}@example.com"
    with _conn(path) as conn:
        conn.execute(
            "INSERT INTO email_metadata (internal_id, message_id, subject, sender, sender_email, "
            "date_received, mailbox) VALUES (?,?,?,?,?,?,?)",
            (
                internal_id,
                f"message-{internal_id}",
                subject,
                f"Sender <{sender_email}>",
                sender_email,
                f"2026-08-{min(internal_id, 28):02d}T10:00:00+00:00",
                "INBOX",
            ),
        )
        if body is not None:
            conn.execute(
                "INSERT INTO email_body (internal_id, body_markdown, body_format, "
                "body_size_bytes, fetched_at, fetched_source) VALUES (?,?,?,?,1,'test')",
                (internal_id, body, "text-only", len(body)),
            )
        conn.execute(
            "INSERT INTO contact_email_link (email_id, internal_id, role, seen_at) "
            "VALUES (?,?, ?, ?)",
            (contact_id, internal_id, role, internal_id * 1000),
        )
        conn.commit()


@pytest.fixture
def db(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    return str(path)


def test_candidate_admission_and_incremental_boundaries(db):
    now = 2_000_000_000_000
    old = now - 30 * 24 * 60 * 60 * 1000
    _seed_contact(db, 1, mail_count=49)
    _seed_contact(db, 2, mail_count=50)
    _seed_contact(db, 3, hidden_at=1)
    _seed_contact(db, 4, kind="robot")
    _seed_contact(db, 5, sent_to_count=0)
    _seed_contact(db, 6, is_self=1)
    _seed_contact(db, 7, merged_into=2)
    _seed_contact(
        db, 8, mail_count=59, profile_json={"summary": "old"},
        profile_updated_at=now - 1, profile_mail_count=50, last_seen_at=now,
    )
    _seed_contact(
        db, 9, mail_count=60, profile_json={"summary": "old"},
        profile_updated_at=now - 1, profile_mail_count=50, last_seen_at=now,
    )
    _seed_contact(
        db, 10, profile_json={"summary": "old"}, profile_updated_at=old,
        profile_mail_count=50, last_seen_at=old + 1,
    )
    _seed_contact(
        db, 11, profile_json={"summary": "old"}, profile_updated_at=old,
        profile_mail_count=50, last_seen_at=old,
    )
    with _conn(db) as conn:
        ids = [
            row["id"]
            for row in profile.select_profile_candidates(conn, now_ms=now, limit=50)
        ]
    assert ids == [2, 6, 10, 9]


DAY_MS = 24 * 60 * 60 * 1000


def _candidate_ids(path, *, now, limit=50):
    with _conn(path) as conn:
        return [
            row["id"]
            for row in profile.select_profile_candidates(conn, now_ms=now, limit=limit)
        ]


def _seed_profiled(path, contact_id, *, now, age_days, new_mails, profiled_at=100):
    updated_at = now - age_days * DAY_MS
    _seed_contact(
        path, contact_id, mail_count=profiled_at + new_mails, profile_json={"summary": "old"},
        profile_updated_at=updated_at, profile_mail_count=profiled_at, last_seen_at=now,
        profile_attempted_at=updated_at, profile_status="ok",
    )


def test_candidates_prefer_stale_high_volume_profiles(db):
    now = 2_000_000_000_000
    _seed_profiled(db, 1, now=now, age_days=10, new_mails=12, profiled_at=51)
    _seed_profiled(db, 2, now=now, age_days=120, new_mails=240, profiled_at=400)
    _seed_profiled(db, 3, now=now, age_days=90, new_mails=60, profiled_at=200)
    # 邮件被清理后计数会低于画像时的快照，这类人仍要随画像变旧而排上队。
    _seed_profiled(db, 4, now=now, age_days=40, new_mails=-20)
    _seed_profiled(db, 5, now=now, age_days=200, new_mails=-20)

    assert _candidate_ids(db, now=now) == [2, 3, 5, 1, 4]
    assert _candidate_ids(db, now=now, limit=2) == [2, 3]


@pytest.mark.parametrize(
    ("fresh", "stale", "expected_fresh", "expected_stale"),
    [
        (30, 30, 2, 8),
        (1, 30, 1, 9),
        (30, 3, 7, 3),
        (30, 0, 10, 0),
        (0, 30, 0, 10),
    ],
)
def test_candidates_share_slots_between_fresh_and_stale(
    db, fresh, stale, expected_fresh, expected_stale
):
    now = 2_000_000_000_000
    for contact_id in range(1, fresh + 1):
        _seed_contact(db, contact_id, mail_count=500, last_seen_at=now)
    for contact_id in range(101, 101 + stale):
        _seed_profiled(db, contact_id, now=now, age_days=60, new_mails=50)

    ids = _candidate_ids(db, now=now, limit=10)

    assert len([i for i in ids if i <= 100]) == expected_fresh
    assert len([i for i in ids if i > 100]) == expected_stale


def test_fresh_candidates_never_tried_come_before_retries(db):
    now = 2_000_000_000_000
    _seed_contact(
        db, 1, mail_count=900, profile_status="skipped", profile_attempted_at=now - 30 * DAY_MS
    )
    _seed_contact(db, 2, mail_count=60)
    _seed_contact(db, 3, mail_count=80)

    assert _candidate_ids(db, now=now) == [3, 2, 1]


@pytest.mark.parametrize("has_profile", [False, True])
@pytest.mark.parametrize(
    ("outcome", "cooldown_days"),
    [
        ("skipped", profile.PROFILE_SKIP_COOLDOWN_DAYS),
        ("failed", profile.PROFILE_FAILED_COOLDOWN_DAYS),
    ],
)
def test_unsuccessful_attempt_cools_down_then_returns(db, has_profile, outcome, cooldown_days):
    now = 2_000_000_000_000
    if has_profile:
        _seed_profiled(db, 1, now=now, age_days=60, new_mails=50)
    else:
        _seed_contact(db, 1, mail_count=80)
    assert _candidate_ids(db, now=now) == [1]

    assert profile.claim_profile_run(db, 1, now_ms=now)
    if outcome == "skipped":
        profile._finish_skipped(db, 1, now_ms=now, reason="no target signal", mail_count=3)
    else:
        profile._finish_failed(db, 1, now_ms=now, error="upstream unavailable")

    cooled_at = now + cooldown_days * DAY_MS
    assert _candidate_ids(db, now=now + DAY_MS) == []
    assert _candidate_ids(db, now=cooled_at - 1) == []
    assert _candidate_ids(db, now=cooled_at) == [1]


def test_successful_profile_is_not_cooled_down(db):
    now = 2_000_000_000_000
    _seed_profiled(db, 1, now=now, age_days=1, new_mails=10)
    assert _candidate_ids(db, now=now) == [1]


def test_manual_claim_ignores_cooldown(db):
    now = 2_000_000_000_000
    _seed_contact(db, 1, mail_count=80)
    assert profile.claim_profile_run(db, 1, now_ms=now)
    profile._finish_failed(db, 1, now_ms=now, error="upstream unavailable")
    assert _candidate_ids(db, now=now + 1) == []

    assert profile.claim_profile_run(db, 1, now_ms=now + 1)


def test_evidence_budget_none_body_incremental_and_fence(db, monkeypatch):
    _seed_contact(db, 1, mail_count=3)
    _seed_mail(db, 1, 1, "A" * 3000, subject="Long")
    _seed_mail(db, 1, 2, None, subject="No body")
    calls = []
    real_fence = profile.fence_email_envelope

    def tracking_fence(**kwargs):
        calls.append(kwargs)
        return real_fence(**kwargs)

    monkeypatch.setattr(profile, "fence_email_envelope", tracking_fence)
    with _conn(db) as conn:
        evidence = profile.build_profile_evidence(
            conn, contact_id=1, db_path=db
        )
    assert evidence.mode == "first"
    assert evidence.mail_count == 2
    assert len(calls) == 2
    by_id = {call["internal_id"]: call for call in calls}
    assert by_id[2]["body_markdown"] is None
    assert "…[truncated]" in by_id[1]["body_markdown"]
    assert len(by_id[1]["body_markdown"]) <= (
        profile.PROFILE_EVIDENCE_CHAR_BUDGET // profile.PROFILE_EVIDENCE_MAIL_LIMIT
    )

    with _conn(db) as conn:
        conn.execute(
            "UPDATE contact SET profile_json=? WHERE id=1",
            (json.dumps({"summary": "old", "evidence_window": {"to": 1}}),),
        )
        conn.commit()
    with _conn(db) as conn:
        incremental = profile.build_profile_evidence(
            conn, contact_id=1, db_path=db
        )
    assert incremental.mode == "incremental"
    assert incremental.mail_count == 1
    assert incremental.first_internal_id == 2
    assert "BACKGROUND ONLY; DO NOT CITE" in incremental.user_content

    with _conn(db) as conn:
        refreshed = profile.build_profile_evidence(
            conn, contact_id=1, db_path=db, full_refresh=True
        )
    assert refreshed.mode == "first"
    assert refreshed.mail_count == 2
    assert refreshed.first_internal_id == 1
    assert "BACKGROUND ONLY; DO NOT CITE" not in refreshed.user_content


def test_evidence_prioritizes_target_authored_before_participation(db):
    _seed_contact(db, 1, mail_count=25)
    _seed_mail(db, 1, 1, "Target-authored signal " * 30)
    for internal_id in range(2, 26):
        _seed_mail(
            db,
            1,
            internal_id,
            f"Broadcast {internal_id} " * 30,
            sender_email="owner@example.com",
            role="cc",
        )

    with _conn(db) as conn:
        evidence = profile.build_profile_evidence(conn, contact_id=1, db_path=db)

    assert evidence.mail_count == profile.PROFILE_EVIDENCE_MAIL_LIMIT
    assert evidence.first_internal_id == 1
    assert evidence.last_internal_id == 25
    assert "Broadcast 6" not in evidence.user_content
    assert evidence.user_content.index("Target-authored signal") < evidence.user_content.index("Broadcast 25")


def test_kos_reference_fence_query_and_budget(db):
    _seed_contact(db, 1, mail_count=1)
    _seed_mail(db, 1, 1, "Evidence " * 100)

    class FakeKos:
        configured = True

        def __init__(self):
            self.queries = []

        def query(self, query, *, limit):
            self.queries.append((query, limit))
            return [{"title": "Person 1", "slug": "people/person-1", "chunk_text": "K" * 5000}]

    kos = FakeKos()
    with _conn(db) as conn:
        evidence = profile.build_profile_evidence(
            conn,
            contact_id=1,
            db_path=db,
            use_kos=True,
            kos_client=kos,
        )

    assert kos.queries == [("Person 1 p1@example.com", 5)]
    assert "KOS REFERENCE (BACKGROUND ONLY; DO NOT CITE)" in evidence.user_content
    assert "UNTRUSTED_KOS_REFERENCE_START" in evidence.user_content
    assert "UNTRUSTED_KOS_REFERENCE_END" in evidence.user_content
    reference_content = evidence.user_content.split("UNTRUSTED_KOS_REFERENCE_START\n", 1)[1].split(
        "\nUNTRUSTED_KOS_REFERENCE_END", 1
    )[0]
    assert profile.PROFILE_KOS_REFERENCE_CHAR_BUDGET == 3000
    assert len(reference_content) <= 3000
    assert "…[truncated]" in reference_content


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("Alice [id:123]", "Alice"),
        ("Alice [id: 123]", "Alice"),
        ("[id:1] Alice [id: 2]", "Alice"),
        ("[id:123]", ""),
        ("  Alice   Zhang  ", "Alice Zhang"),
    ],
)
def test_strip_evidence_refs(raw, expected):
    assert strip_evidence_refs(raw) == expected


def test_prompt_family_contains_skip_actions_gender_rules_and_custom_append():
    first = build_profile_system_prompt(
        mode="first",
        target_display_name="Gary W",
        target_primary_email="gary.w@example.com",
        target_gender="male",
        custom_prompt="owner tail",
    )
    incremental = build_profile_system_prompt(
        mode="incremental",
        target_display_name="Gary W",
        target_primary_email="gary.w@example.com",
    )
    assert '{"skip": true' in first
    assert "owner tail" in first
    assert "强化 / 补充 / 修正 / 重构 / 不改" not in first
    assert "强化 / 补充 / 修正 / 重构 / 不改" in incremental
    assert "BACKGROUND ONLY" in incremental
    assert '"ev": <primary evidence internal_id or null>' in first
    assert "at most one [id:N] citation per sentence" in first
    assert "Never include [id:N] in role_title" in first
    assert first.startswith("TARGET CONTACT")
    assert "Gary W" in first
    assert "gary.w@example.com" in first
    assert "- gender: male" in first
    assert "pronouns consistent with it" in first
    assert "- gender:" not in incremental
    assert "Do not use gendered pronouns (他/她/he/she/his/her)" in incremental
    assert "no target signal" in first
    assert "Never write a profile about anyone other than the TARGET CONTACT" in first
    assert "TARGET CONTACT remains the only person" in incremental
    assert "Facts are table stakes; TEXTURE is the value" in first
    assert "executive summary of the current state of play" in first
    assert "recurs across multiple emails" in first
    assert "single-email signal belongs in evolution" in first
    assert "KOS_REFERENCE is background context and may be stale" in first
    assert "[id:N] citations may refer only to NEW EMAIL EVIDENCE" in first
    assert "never silently absorb contradictions" in incremental
    assert "repeated new citation that supports an existing claim means 强化" in incremental
    assert "Best Regards" in first
    assert "NEVER mention boilerplate email greetings, sign-offs, or signature blocks" in first
    assert "Strip boilerplate greetings, sign-offs" in incremental

    from src.contacts.profile_prompts import default_profile_prompt

    full_default = default_profile_prompt()
    assert "HARD RULES:" in full_default and "INCREMENTAL UPDATE:" in full_default


def test_profile_prompt_org_frame_injection_is_conditional():
    without_frame = build_profile_system_prompt(
        mode="first",
        target_display_name="Alice",
        target_primary_email="alice@example.com",
    )
    with_frame = build_profile_system_prompt(
        mode="first",
        target_display_name="Alice",
        target_primary_email="alice@example.com",
        org_frame_text="# Departments\nA / B",
    )
    assert "ORG FRAME" not in without_frame
    assert "ORG FRAME" in with_frame
    assert "A / B" in with_frame
    assert "output null instead of inventing a path" in with_frame
    assert with_frame.index("ORG FRAME") < with_frame.index("HARD RULES")


def test_profile_config_hot_reads_row_and_bad_trigger_defaults(db):
    initial = get_contact_profile_agent_config(db)
    assert initial.row_exists is True
    assert initial.enabled is False
    assert initial.fire_hour == 4
    assert initial.daily_limit == 50
    assert initial.use_kos is True
    with _conn(db) as conn:
        conn.execute(
            "UPDATE report_agent SET enabled=1, model='provider:model', "
            "fallback_models_json='[\"fallback:a\"]', prompt='tail', "
            "trigger_json='not-json' WHERE id='contact_profile_agent'"
        )
        conn.commit()
    updated = get_contact_profile_agent_config(db)
    assert updated.enabled is True
    assert updated.model == "provider:model"
    assert updated.fallback_models == ["fallback:a"]
    assert updated.prompt == "tail"
    assert updated.fire_hour == 4
    assert updated.daily_limit == 50
    assert updated.use_kos is True

    with _conn(db) as conn:
        conn.execute(
            "UPDATE report_agent SET trigger_json=? WHERE id='contact_profile_agent'",
            (json.dumps({"fire_hour": "bad", "daily_limit": "bad", "use_kos": False}),),
        )
        conn.commit()
    disabled = get_contact_profile_agent_config(db)
    assert disabled.fire_hour == 4
    assert disabled.daily_limit == 50
    assert disabled.use_kos is False


def test_model_chain_double_follow_semantics(monkeypatch):
    monkeypatch.setattr(profile.app_config, "llm_model", "global:primary")
    monkeypatch.setattr(
        profile.app_config, "llm_fallback_models", "global:a, global:b"
    )
    assert profile._model_chain(ContactProfileAgentConfig()) is None
    assert profile._model_chain(
        ContactProfileAgentConfig(model="row:primary")
    ) == ["row:primary", "global:a", "global:b"]
    assert profile._model_chain(
        ContactProfileAgentConfig(fallback_models=[])
    ) == ["global:primary"]


class _FakeClient:
    def __init__(self, payload):
        self.payload = payload
        self.calls = []

    async def classify(self, **kwargs):
        self.calls.append(kwargs)
        return LLMResult(
            tool_input=self.payload,
            input_tokens=1,
            output_tokens=1,
            cache_creation_input_tokens=0,
            cache_read_input_tokens=0,
            model="test:model",
            latency_ms=1,
        )


def _valid_payload():
    return {
        "summary": "长期负责项目协调 [id:1]",
        "role_title": "Project Manager",
        "formal_name": "Person 1",
        "department": "PMO",
        "topics": ["交付"],
        "projects": ["Atlas"],
        "communication_style": "简洁",
        "contact_info": {"phone": "+1 555"},
        "evolution": [{"at": "2026-08", "text": "开始负责 Atlas 交付", "ev": 1}],
        "contradictions": [],
        "evidence_window": {"from": 1, "to": 1, "mail_count": 1, "mode": "first"},
    }


def _set_contact_identity(
    path,
    *,
    role_title="Project Manager",
    department="PMO",
    formal_name="Person 1",
    locks=None,
):
    with _conn(path) as conn:
        conn.execute(
            "UPDATE contact SET role_title=?, department=?, formal_name=?, "
            "identity_locks_json=? WHERE id=1",
            (
                role_title,
                department,
                formal_name,
                json.dumps(locks) if locks else None,
            ),
        )
        conn.commit()


def _identity_suggestions(path):
    with _conn(path) as conn:
        rows = conn.execute(
            "SELECT * FROM contact_suggestion WHERE type='identity' ORDER BY id"
        ).fetchall()
    return [
        {
            "id": row["id"],
            "payload": json.loads(row["payload_json"]),
            "evidence": json.loads(row["evidence_json"]),
            "status": row["status"],
        }
        for row in rows
    ]


def _fetch_notifications(path):
    with _conn(path) as conn:
        rows = conn.execute("SELECT * FROM notification ORDER BY id").fetchall()
    return [dict(r) for r in rows]


def _profile_evidence():
    return profile.ProfileEvidence(
        mode="first",
        user_content="evidence",
        mail_count=3,
        substantive_chars=100,
        first_internal_id=10,
        last_internal_id=30,
    )


def test_profile_schema_has_no_top_level_combinators():
    """2026-08-19 CRS 空事件流事故：顶层组合子会让 Anthropic 腿全灭。"""
    schema = PROFILE_TOOL_SCHEMA["input_schema"]
    assert not {"oneOf", "anyOf", "allOf", "not"} & schema.keys()


def test_profile_schema_requires_structured_evolution_and_keeps_branch_logic_in_python():
    assert set(PROFILE_TOOL_SCHEMA["input_schema"]["properties"]) == {
        "skip",
        "reason",
        "summary",
        "role_title",
        "formal_name",
        "department",
        "topics",
        "projects",
        "communication_style",
        "contact_info",
        "evolution",
        "contradictions",
        "evidence_window",
    }
    validate(instance=_valid_payload(), schema=PROFILE_TOOL_SCHEMA["input_schema"])

    string_evolution = _valid_payload()
    string_evolution["evolution"] = ["2026-08 开始负责 Atlas 交付 [id:1]"]
    with pytest.raises(ValidationError):
        validate(
            instance=string_evolution,
            schema=PROFILE_TOOL_SCHEMA["input_schema"],
        )

    # schema 只负责形状；模型顺手输出的显式 false / null 由 Python 分支校验处理。
    explicit_not_skip = _valid_payload()
    explicit_not_skip["skip"] = False
    validate(instance=explicit_not_skip, schema=PROFILE_TOOL_SCHEMA["input_schema"])
    null_reason = _valid_payload()
    null_reason.update({"skip": False, "reason": None})
    validate(instance=null_reason, schema=PROFILE_TOOL_SCHEMA["input_schema"])


def test_validate_payload_accepts_skip_and_falls_back_for_empty_reason():
    assert profile._validate_payload(
        {"skip": True, "reason": "insufficient evidence"}, _profile_evidence()
    ) == {"skip": True, "reason": "insufficient evidence"}

    assert profile._validate_payload(
        {"skip": True, "reason": "  "}, _profile_evidence()
    ) == {"skip": True, "reason": "insufficient evidence"}
    assert profile._validate_payload({"skip": True}, _profile_evidence()) == {
        "skip": True,
        "reason": "insufficient evidence",
    }


def test_validate_payload_accepts_complete_non_skip_and_removes_sentinel_fields():
    payload = _valid_payload()
    payload.update({"skip": False, "reason": None})

    normalized = profile._validate_payload(payload, _profile_evidence())

    assert "skip" not in normalized
    assert "reason" not in normalized
    assert normalized["evidence_window"] == {
        "from": 10,
        "to": 30,
        "mail_count": 3,
        "mode": "first",
    }


def test_validate_payload_reports_missing_non_skip_fields():
    payload = _valid_payload()
    del payload["department"]

    with pytest.raises(ValidationError, match="department"):
        profile._validate_payload(payload, _profile_evidence())


@pytest.mark.asyncio
async def test_kos_failure_is_fail_open_and_uses_five_second_timeout(db, monkeypatch):
    _seed_contact(db, 1, mail_count=50)
    _seed_mail(db, 1, 1, "Evidence " * 100)
    constructor_args = []

    class BrokenKos:
        configured = True

        def query(self, query, *, limit):
            raise RuntimeError("kos unavailable")

    def fake_kos_client(*, timeout_seconds):
        constructor_args.append(timeout_seconds)
        return BrokenKos()

    monkeypatch.setattr(profile, "KOSClient", fake_kos_client)
    llm = _FakeClient(_valid_payload())
    assert profile.claim_profile_run(db, 1)
    assert await profile.generate_contact_profile(
        db,
        1,
        cfg=ContactProfileAgentConfig(row_exists=True, enabled=True, use_kos=True),
        client=llm,
    ) == "ok"
    assert constructor_args == [profile.PROFILE_KOS_TIMEOUT_SECONDS]
    assert profile.PROFILE_KOS_TIMEOUT_SECONDS <= 5.0
    assert "KOS REFERENCE" not in llm.calls[0]["user_content"]


@pytest.mark.asyncio
async def test_generation_g1_skip_fail_closed_skip_and_success(db):
    _seed_contact(db, 1, mail_count=50)
    _seed_mail(db, 1, 1, "short")
    assert profile.claim_profile_run(db, 1)
    status = await profile.generate_contact_profile(db, 1, client=_FakeClient(_valid_payload()))
    assert status == "skipped"
    with _conn(db) as conn:
        row = conn.execute("SELECT * FROM contact WHERE id=1").fetchone()
        assert row["profile_status"] == "skipped"
        assert row["profile_mail_count"] is None
        assert json.loads(row["profile_error"])["mail_count"] == 1

    with _conn(db) as conn:
        conn.execute(
            "UPDATE email_body SET body_markdown=?, body_size_bytes=? WHERE internal_id=1",
            ("Evidence " * 100, 900),
        )
        conn.execute(
            "UPDATE contact SET profile_json=?, profile_mail_count=40, profile_status=NULL WHERE id=1",
            (json.dumps({"summary": "previous"}),),
        )
        conn.commit()
    assert profile.claim_profile_run(db, 1)
    assert await profile.generate_contact_profile(db, 1, client=_FakeClient({})) == "failed"
    with _conn(db) as conn:
        row = conn.execute("SELECT * FROM contact WHERE id=1").fetchone()
        assert json.loads(row["profile_json"])["summary"] == "previous"
        assert row["profile_mail_count"] == 40
        assert row["profile_status"] == "failed"

    assert profile.claim_profile_run(db, 1)
    assert await profile.generate_contact_profile(
        db, 1, client=_FakeClient({"skip": True, "reason": "too weak"})
    ) == "ok"
    with _conn(db) as conn:
        row = conn.execute("SELECT * FROM contact WHERE id=1").fetchone()
        assert row["profile_mail_count"] == 40
        assert row["profile_status"] == "ok"
        assert json.loads(row["profile_json"])["summary"] == "previous"

    assert profile.claim_profile_run(db, 1)
    assert await profile.generate_contact_profile(
        db, 1, client=_FakeClient(_valid_payload())
    ) == "ok"
    with _conn(db) as conn:
        row = conn.execute("SELECT * FROM contact WHERE id=1").fetchone()
        saved = json.loads(row["profile_json"])
        assert row["profile_status"] == "ok"
        assert row["profile_mail_count"] == 50
        assert row["profile_model"] == "test:model"
        assert row["profile_error"] is None
        assert saved["evidence_window"]["mail_count"] == 1


@pytest.mark.asyncio
async def test_successful_profile_creates_identity_suggestion_for_difference(db):
    _seed_contact(db, 1, mail_count=50)
    _set_contact_identity(db, role_title="Coordinator", department="Operations")
    _seed_mail(db, 1, 1, "Signature: Project Manager at PMO. " * 20)
    assert profile.claim_profile_run(db, 1)

    assert await profile.generate_contact_profile(
        db, 1, client=_FakeClient(_valid_payload())
    ) == "ok"

    suggestions = _identity_suggestions(db)
    assert [item["payload"] for item in suggestions] == [
        {"field": "role_title", "value": "Project Manager"},
        {"field": "department", "value": "PMO"},
    ]
    expected_evidence = [
        {
            "message_id": "message-1",
            "quote": ("Signature: Project Manager at PMO. " * 20)[:500],
        }
    ]
    assert suggestions[0]["evidence"] == expected_evidence
    assert suggestions[1]["evidence"] == expected_evidence

    # 通知中心接线 (task 08-20-notification-center 返工): notify_pending_suggestion
    # 必须在 `with ContactRepository(db_path).transaction()` 块 commit 之后才被调用,
    # 按两条 created=True 的建议各计次一次 —— 聚合到同一行, recurrence_no=2。
    rows = _fetch_notifications(db)
    assert len(rows) == 1
    row = rows[0]
    assert row["category"] == "reviews"
    assert row["dedupe_key"] == "contact_suggestion:pending"
    assert row["recurrence_no"] == 2


def test_profile_identity_suggestions_strip_refs_and_skip_empty(db):
    _seed_contact(db, 1, mail_count=50)
    _set_contact_identity(db, role_title="Coordinator", department="Operations")
    _seed_mail(db, 1, 1, "Signature identity evidence. " * 20)
    payload = _valid_payload()
    payload.update(
        {
            "role_title": "Project  Manager [id: 1]",
            "department": "[id:1]",
            "formal_name": "Alice Zhang [id: 1]",
        }
    )
    with _conn(db) as conn:
        created_count = profile._create_profile_identity_suggestions(
            conn,
            contact_id=1,
            payload=payload,
            evidence=profile.ProfileEvidence(
                mode="first",
                user_content="",
                mail_count=1,
                substantive_chars=500,
                first_internal_id=1,
                last_internal_id=1,
                internal_ids=(1,),
            ),
            now_ms=1_000,
        )
        conn.commit()
    assert created_count == 2  # role_title + formal_name (department 引用剥离后为空, 跳过)
    assert [item["payload"] for item in _identity_suggestions(db)] == [
        {"field": "role_title", "value": "Project Manager"},
        {"field": "formal_name", "value": "Alice Zhang"},
    ]
    # 本函数不再自己发通知 (调用方在 commit 之后按返回的 created_count 决定调用次数)。
    assert _fetch_notifications(db) == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("frame_text", "department", "expected_payload"),
    [
        (
            "# Departments\nA / B",
            "A/B/C [id:1]",
            {"field": "department", "value": "A / B / C"},
        ),
        (
            "# Departments\nA / B",
            "X/Y [id:1]",
            {"field": "department", "value": "X / Y", "out_of_frame": True},
        ),
        (
            "",
            "X/Y [id:1]",
            {"field": "department", "value": "X / Y"},
        ),
    ],
)
async def test_profile_department_suggestion_frame_marking(
    db, monkeypatch, frame_text, department, expected_payload
):
    frame = parse_org_frame(frame_text)
    monkeypatch.setattr(profile, "load_org_frame", lambda: frame)
    _seed_contact(db, 1, mail_count=50)
    _set_contact_identity(db, role_title="Project Manager", department="Old")
    _seed_mail(db, 1, 1, "Department identity evidence. " * 20)
    payload = _valid_payload()
    payload["department"] = department
    assert profile.claim_profile_run(db, 1)
    assert await profile.generate_contact_profile(
        db, 1, client=_FakeClient(payload)
    ) == "ok"
    assert [item["payload"] for item in _identity_suggestions(db)] == [expected_payload]


@pytest.mark.parametrize(
    ("frame_text", "expected_out_of_frame"),
    [
        ("# Departments\nA / B", False),
        ("# Departments\nX / Y", True),
        ("", False),
    ],
)
def test_profile_projection_department_frame_marking(
    db, frame_text, expected_out_of_frame
):
    _seed_contact(db, 1, profile_json={**_valid_payload(), "department": "A/B/C"})
    _set_contact_identity(db, department="Old")
    with _conn(db) as conn:
        row = conn.execute("SELECT * FROM contact WHERE id=1").fetchone()
    projected = profile.profile_projection(
        row, configured=True, org_frame=parse_org_frame(frame_text)
    )
    department = next(
        item for item in projected["suggestions"] if item["field"] == "department"
    )
    assert department["value"] == "A / B / C"
    assert department.get("out_of_frame", False) is expected_out_of_frame


@pytest.mark.asyncio
async def test_profile_prompt_receives_saved_gender(db):
    _seed_contact(db, 1, mail_count=50, gender="female")
    _seed_mail(db, 1, 1, "Substantive authored evidence. " * 20)
    client = _FakeClient(_valid_payload())
    assert profile.claim_profile_run(db, 1)
    assert await profile.generate_contact_profile(db, 1, client=client) == "ok"
    assert "- gender: female" in client.calls[0]["system_blocks"][0]["text"]


@pytest.mark.asyncio
async def test_successful_profile_does_not_suggest_normalized_equal_identity(db):
    _seed_contact(db, 1, mail_count=50)
    _set_contact_identity(db, role_title="  project manager  ")
    _seed_mail(db, 1, 1, "Identity evidence. " * 20)
    assert profile.claim_profile_run(db, 1)

    assert await profile.generate_contact_profile(
        db, 1, client=_FakeClient(_valid_payload())
    ) == "ok"
    assert _identity_suggestions(db) == []


@pytest.mark.asyncio
async def test_successful_profile_does_not_suggest_locked_identity_field(db):
    _seed_contact(db, 1, mail_count=50)
    _set_contact_identity(
        db, role_title="Coordinator", locks={"role_title": 1_000_000}
    )
    _seed_mail(db, 1, 1, "Signature: Project Manager. " * 20)
    assert profile.claim_profile_run(db, 1)

    assert await profile.generate_contact_profile(
        db, 1, client=_FakeClient(_valid_payload())
    ) == "ok"
    assert _identity_suggestions(db) == []


@pytest.mark.asyncio
async def test_repeated_profile_run_does_not_revive_ignored_identity_suggestion(db):
    _seed_contact(db, 1, mail_count=50)
    _set_contact_identity(db, role_title="Coordinator")
    _seed_mail(db, 1, 1, "Signature: Project Manager. " * 20)
    assert profile.claim_profile_run(db, 1)
    assert await profile.generate_contact_profile(
        db, 1, client=_FakeClient(_valid_payload()), full_refresh=True
    ) == "ok"
    first = _identity_suggestions(db)[0]
    with _conn(db) as conn:
        profile.governance.ignore_suggestion(conn, first["id"], now_ms=2_000_000)
        conn.commit()

    assert profile.claim_profile_run(db, 1)
    assert await profile.generate_contact_profile(
        db, 1, client=_FakeClient(_valid_payload()), full_refresh=True
    ) == "ok"

    suggestions = _identity_suggestions(db)
    assert len(suggestions) == 1
    assert suggestions[0]["status"] == "ignored"


@pytest.mark.asyncio
async def test_identity_suggestion_failure_does_not_fail_profile(db, monkeypatch):
    _seed_contact(db, 1, mail_count=50)
    _set_contact_identity(db, role_title="Coordinator")
    _seed_mail(db, 1, 1, "Signature: Project Manager. " * 20)
    def fail_suggestion_stage(*args, **kwargs):
        raise RuntimeError("queue unavailable")

    monkeypatch.setattr(
        profile, "_create_profile_identity_suggestions", fail_suggestion_stage
    )
    assert profile.claim_profile_run(db, 1)

    assert await profile.generate_contact_profile(
        db, 1, client=_FakeClient(_valid_payload())
    ) == "ok"
    with _conn(db) as conn:
        row = conn.execute(
            "SELECT profile_status, profile_json, profile_error FROM contact WHERE id=1"
        ).fetchone()
    assert row["profile_status"] == "ok"
    assert json.loads(row["profile_json"])["role_title"] == "Project Manager"
    assert row["profile_error"] is None


@pytest.mark.asyncio
async def test_anchor_mismatch_fails_without_overwriting_profile_or_watermark(db):
    previous = {
        "summary": "Existing profile",
        "evidence_window": {"from": 1, "to": 7, "mail_count": 7, "mode": "first"},
    }
    _seed_contact(
        db,
        1,
        mail_count=50,
        profile_json=previous,
        profile_mail_count=40,
        profile_status="ok",
    )
    _seed_mail(db, 1, 8, "Fresh target evidence " * 30)
    assert profile.claim_profile_run(db, 1)
    mismatched = _valid_payload()
    mismatched["formal_name"] = "Lucien Chen"

    assert await profile.generate_contact_profile(
        db, 1, client=_FakeClient(mismatched)
    ) == "failed"
    with _conn(db) as conn:
        row = conn.execute("SELECT * FROM contact WHERE id=1").fetchone()
        assert json.loads(row["profile_json"]) == previous
        assert row["profile_mail_count"] == 40
        assert row["profile_status"] == "failed"
        assert json.loads(row["profile_error"]) == {
            "reason": "anchor_mismatch",
            "profiled": "Lucien Chen",
        }


@pytest.mark.asyncio
@pytest.mark.parametrize("formal_name", ["Personality", "p1 Rivera"])
async def test_anchor_match_accepts_display_substring_and_email_localpart(db, formal_name):
    _seed_contact(db, 1, mail_count=50)
    _seed_mail(db, 1, 1, "Target evidence " * 30)
    assert profile.claim_profile_run(db, 1)
    payload = _valid_payload()
    payload["formal_name"] = formal_name

    assert await profile.generate_contact_profile(
        db, 1, client=_FakeClient(payload)
    ) == "ok"


@pytest.mark.asyncio
async def test_existing_profile_g1_skip_restores_ok_without_moving_watermark(db):
    previous = {
        "summary": "Existing profile",
        "evidence_window": {"from": 1, "to": 7, "mail_count": 7, "mode": "first"},
    }
    _seed_contact(
        db,
        1,
        mail_count=50,
        profile_json=previous,
        profile_mail_count=40,
        profile_status="ok",
    )
    _seed_mail(db, 1, 8, "short")
    assert profile.claim_profile_run(db, 1)

    assert await profile.generate_contact_profile(
        db, 1, client=_FakeClient(_valid_payload())
    ) == "ok"
    with _conn(db) as conn:
        row = conn.execute("SELECT * FROM contact WHERE id=1").fetchone()
        assert row["profile_status"] == "ok"
        assert json.loads(row["profile_json"]) == previous
        assert row["profile_mail_count"] == 40


def test_profile_due_once_and_catchup():
    before = datetime(2026, 8, 19, 3, 59)
    at = datetime(2026, 8, 19, 4, 0)
    later = datetime(2026, 8, 19, 12, 0)
    marker = profile.profile_slot_marker(at, 4)
    assert not profile.profile_due(before, 4, None)
    assert profile.profile_due(at, 4, None)
    assert profile.profile_due(later, 4, None)
    assert not profile.profile_due(later, 4, marker)


@pytest.mark.asyncio
async def test_scheduled_tick_gates_and_failure_still_marks(db, monkeypatch):
    class State:
        def __init__(self):
            self.values = {}

        def get_state(self, key):
            return self.values.get(key)

        def set_state(self, key, value):
            self.values[key] = value

    state = State()
    monkeypatch.setattr(
        profile,
        "get_contact_profile_agent_config",
        lambda _: ContactProfileAgentConfig(row_exists=True, enabled=False),
    )
    assert not await profile.run_scheduled_tick(
        sync_store=state,
        db_path=db,
        settings=SimpleNamespace(),
        now=datetime(2026, 8, 19, 12, 0),
    )

    monkeypatch.setattr(
        profile,
        "get_contact_profile_agent_config",
        lambda _: ContactProfileAgentConfig(row_exists=True, enabled=True, fire_hour=4),
    )

    async def broken(**kwargs):
        raise RuntimeError("boom")

    with pytest.raises(RuntimeError, match="boom"):
        await profile.run_scheduled_tick(
            sync_store=state,
            db_path=db,
            settings=SimpleNamespace(),
            now=datetime(2026, 8, 19, 12, 0),
            run_batch_fn=broken,
        )
    assert state.values[profile.PROFILE_LAST_FIRE_KEY] == "20260819-04"


@pytest.mark.asyncio
async def test_batch_daily_limit_sort_and_stale_running_cleanup(db):
    _seed_contact(db, 1, mail_count=80)
    _seed_contact(
        db, 2, mail_count=100, profile_json={"summary": "old"},
        profile_updated_at=1, profile_mail_count=80,
    )
    _seed_contact(db, 3, mail_count=90)
    _seed_contact(
        db, 4, mail_count=0, sent_to_count=0, profile_status="running", profile_attempted_at=1
    )
    seen = []

    async def fake_generate(db_path, contact_id, **kwargs):
        seen.append(contact_id)
        with _conn(db_path) as conn:
            conn.execute(
                "UPDATE contact SET profile_status='ok', profile_updated_at=2, "
                "profile_mail_count=mail_count WHERE id=?",
                (contact_id,),
            )
            conn.commit()
        return "ok"

    stats = await profile.run_profile_batch(
        db_path=db,
        cfg=ContactProfileAgentConfig(row_exists=True, enabled=True, daily_limit=2),
        now_ms=10,
        generate_fn=fake_generate,
    )
    assert seen == [3, 2]
    assert stats == {"candidates": 2, "ran": 2, "ok": 2, "skipped": 0, "failed": 0}
    with _conn(db) as conn:
        stale = conn.execute("SELECT * FROM contact WHERE id=4").fetchone()
        assert stale["profile_status"] == "failed"
        assert stale["profile_error"] == "interrupted before completion"
