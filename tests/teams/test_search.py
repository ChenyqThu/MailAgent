"""Tests for 3-way parallel FTS5 search (porter + trigram + cjk_bigram)."""

from __future__ import annotations

from pathlib import Path

from src.teams.db import TeamsDb
from src.teams.normalizer import normalize_message
from src.teams.repository import TeamsRepository

ACCOUNT_ID = "tid-1:8:orgid:11111111-1111-1111-1111-111111111111"
SELF_MRI = "8:orgid:11111111-1111-1111-1111-111111111111"


def _setup_repo(tmp_path: Path) -> TeamsRepository:
    db = TeamsDb(str(tmp_path / "teams_store.db"))
    repo = TeamsRepository(db)
    repo.upsert_account(account_id=ACCOUNT_ID, tenant_id="tid-1", user_mri=SELF_MRI, auth_state="ok")
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": "19:c1@thread.v2",
            "chat_type": "group",
            "display_name": "Firmware Team",
            "sync_policy_effective": "full",
        }
    )
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": "19:c2@thread.v2",
            "chat_type": "oneOnOne",
            "display_name": "Legal",
            "sync_policy_effective": "full",
        }
    )

    msgs = [
        ("19:c1@thread.v2", 1001, "Alice", "Omada固件升级计划已定在周五", "RichText/Html"),
        ("19:c1@thread.v2", 1002, "Bob", "Please review the PR before deploying", "RichText/Html"),
        ("19:c2@thread.v2", 2001, "Carol", "本周合同审核完成，请查看周报", "RichText/Html"),
        # System & call messages must NEVER be returned by search
        ("19:c1@thread.v2", 1003, "System", "周报 合同 Omada固件升级", "ThreadActivity/AddMember"),
    ]
    for cid, mid, sender, body, mtype in msgs:
        res = normalize_message(
            {
                "id": str(mid),
                "version": str(mid),
                "from": f"8:orgid:{mid}",
                "imdisplayname": sender,
                "messagetype": mtype,
                "content": f"<p>{body}</p>" if mtype == "RichText/Html" else body,
            },
            conversation_id=cid,
            account_id=ACCOUNT_ID,
            self_mri=SELF_MRI,
        )
        repo.ingest_normalized_message(ACCOUNT_ID, cid, res)
    return repo


def test_search_cjk_2char_bigram_lane(tmp_path: Path) -> None:
    repo = _setup_repo(tmp_path)
    res = repo.search_messages("周报", account_id=ACCOUNT_ID)
    assert res.warnings == []
    assert [h.message_id for h in res.hits] == [2001]
    assert "<mark>周报</mark>" in res.hits[0].snippet

    res_contract = repo.search_messages("合同", account_id=ACCOUNT_ID)
    assert [h.message_id for h in res_contract.hits] == [2001]


def test_search_cjk_trigram_and_unspaced_latin(tmp_path: Path) -> None:
    repo = _setup_repo(tmp_path)
    # >= 3 char CJK
    res_cjk3 = repo.search_messages("固件升级", account_id=ACCOUNT_ID)
    assert [h.message_id for h in res_cjk3.hits] == [1001]

    # Unspaced Latin inside CJK text ('Omada固件升级')
    res_latin = repo.search_messages("Omada", account_id=ACCOUNT_ID)
    assert [h.message_id for h in res_latin.hits] == [1001]


def test_search_porter_stemming_and_short_latin(tmp_path: Path) -> None:
    repo = _setup_repo(tmp_path)
    # Porter stemming: 'reviewing' matches 'review'
    res_stem = repo.search_messages("reviewing", account_id=ACCOUNT_ID)
    assert [h.message_id for h in res_stem.hits] == [1002]

    # < 3 char Latin token
    res_short = repo.search_messages("PR", account_id=ACCOUNT_ID)
    assert [h.message_id for h in res_short.hits] == [1002]


def test_search_single_cjk_char_blocked_with_warning(tmp_path: Path) -> None:
    repo = _setup_repo(tmp_path)
    res = repo.search_messages("我", account_id=ACCOUNT_ID)
    assert res.hits == []
    assert "cjk_too_short:我" in res.warnings


def test_search_conversation_filter_and_multi_term_and(tmp_path: Path) -> None:
    repo = _setup_repo(tmp_path)
    res = repo.search_messages("合同 周报", account_id=ACCOUNT_ID)
    assert [h.message_id for h in res.hits] == [2001]

    scoped = repo.search_messages("合同", account_id=ACCOUNT_ID, conversation_id="19:c1@thread.v2")
    assert scoped.hits == []
