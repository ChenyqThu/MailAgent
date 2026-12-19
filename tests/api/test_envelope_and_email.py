"""Read-endpoint envelope conformance + email list/get/body/search happy paths.

Covers REMOTE-ACCESS §3.4 envelope (status / schema_version / data / error /
meta) for the repo-backed read endpoints, plus the core email read contracts
from BACKEND-INTERFACES §2.4 against the temp-DB fixture.
"""

from __future__ import annotations

import pytest
from bs4 import BeautifulSoup

from tests.api.conftest import (
    EMAIL_ID,
    EMAIL_NO_BODY_ID,
    MISSING_ID,
)


def _assert_success_envelope(payload: dict) -> None:
    """Every success read response MUST carry the §3.4 five-key envelope."""
    assert payload["status"] == "success"
    assert payload["schema_version"] == 1
    assert "data" in payload
    assert payload["error"] is None  # §3.4: error present-but-null on success
    meta = payload["meta"]
    assert meta["source"] == "sqlite"
    assert isinstance(meta["duration_ms"], int) and meta["duration_ms"] >= 0


def _assert_error_envelope(payload: dict, *, code: str) -> None:
    assert payload["status"] == "error"
    assert payload["schema_version"] == 1
    assert payload["data"] is None
    assert payload["error"]["code"] == code
    assert isinstance(payload["error"]["message"], str) and payload["error"]["message"]
    assert payload["meta"]["duration_ms"] >= 0


# ---------------------------------------------------------------------------
# /api/health (unauthenticated liveness)
# ---------------------------------------------------------------------------


def test_liveness_ok(client):
    r = client.get("/api/health")
    assert r.status_code == 200
    assert r.json() == {"status": "ok", "schema_version": 1}


# ---------------------------------------------------------------------------
# GET /api/email/list
# ---------------------------------------------------------------------------


def test_email_list_envelope_and_pagination(client):
    r = client.get("/api/email/list")
    assert r.status_code == 200
    body = r.json()
    _assert_success_envelope(body)

    data = body["data"]
    assert isinstance(data, list)
    # Both seeded emails present.
    ids = {row["internal_id"] for row in data}
    assert {EMAIL_ID, EMAIL_NO_BODY_ID}.issubset(ids)

    # list_item shape: has notion_url, NOT to_addr/sync_error (narrower than get).
    item = next(row for row in data if row["internal_id"] == EMAIL_ID)
    assert "notion_url" in item
    assert "to_addr" not in item
    assert item["notion_url"].startswith("https://www.notion.so/")

    # meta pagination keys mirror CLI email-list.schema.json.
    meta = body["meta"]
    assert meta["total"] >= 2
    assert meta["limit"] == 50
    assert meta["offset"] == 0
    assert meta["count"] == len(data)


def test_email_list_filter_mailbox_and_flag(client):
    # F2: the router now binds the camelCase ListOpts keys from types.ts
    # (isFlagged), matching the frontend contract. The snake_case form is no
    # longer a query alias (see test_email_list_snakecase_isflagged_is_ignored).
    r = client.get("/api/email/list", params={"mailbox": "收件箱", "isFlagged": "true"})
    assert r.status_code == 200
    data = r.json()["data"]
    # Only EMAIL_ID is flagged.
    assert [row["internal_id"] for row in data] == [EMAIL_ID]


def test_email_list_camelcase_isflagged_filters(client):
    """F2: camelCase ListOpts keys (isFlagged/hasNotion/sinceDate/...) now bind.

    Previously the router only aliased `from`; isRead/isFlagged/hasNotion/since/
    until were bound by snake_case names, so a frontend sending the documented
    camelCase `isFlagged` got it silently dropped (FastAPI ignores unknown query
    params) → unfiltered results. F2 added the camelCase aliases; the filter now
    applies as the frontend contract intends.
    """
    r = client.get("/api/email/list", params={"isFlagged": "true"})
    assert r.status_code == 200
    ids = {row["internal_id"] for row in r.json()["data"]}
    # camelCase honored → only the flagged email comes back.
    assert ids == {EMAIL_ID}


def test_email_list_snakecase_isflagged_is_ignored(client):
    """F2 corollary: the snake_case key is no longer an alias → silently ignored.

    After F2 the query contract is the camelCase ListOpts shape. A stray
    snake_case `is_flagged` param (the pre-fix binding) is now an unknown query
    param and FastAPI drops it, so BOTH emails come back (no filter applied).
    Guards against accidentally re-introducing dual snake/camel binding.
    """
    r = client.get("/api/email/list", params={"is_flagged": "true"})
    assert r.status_code == 200
    ids = {row["internal_id"] for row in r.json()["data"]}
    assert {EMAIL_ID, EMAIL_NO_BODY_ID}.issubset(ids)


def test_email_list_invalid_status_400(client):
    r = client.get("/api/email/list", params={"status": "bogus"})
    assert r.status_code == 400
    _assert_error_envelope(r.json(), code="E_INVALID_ARG")


def test_email_list_limit_out_of_range_422(client):
    # limit le=500 is enforced by FastAPI Query validation → 422 (not our envelope).
    r = client.get("/api/email/list", params={"limit": 9999})
    assert r.status_code == 422


# ---------------------------------------------------------------------------
# GET /api/email/list — 草稿排除 (C-1) + mailbox 变体展开 (C-2)  [prd 07-27]
# ---------------------------------------------------------------------------

DRAFT_ID = 990101          # mailbox='草稿箱' (canonical)
DRAFT_VARIANT_ID = 990102  # mailbox='Drafts' (IMAP 原名变体)
CUSTOM_FOLDER_ID = 990103  # mailbox='ProjectX' (自定义同步文件夹)


@pytest.fixture()
def draft_rows(temp_db):
    """往共享 temp_db 临时插入 草稿箱/Drafts/自定义文件夹 三行, 测试后删除。

    session 级 fixture 的种子语料只有收件箱行 —— 草稿排除/变体展开都需要这三种
    mailbox 值才能证伪。沿用 test_email_views.py 同款「插入 → try/finally 删除」
    做法, 不污染其余测试看到的语料。
    """
    import sqlite3

    rows = (
        (DRAFT_ID, "<draft-canonical@example.com>", "Draft canonical", "草稿箱"),
        (DRAFT_VARIANT_ID, "<draft-variant@example.com>", "Draft variant", "Drafts"),
        (CUSTOM_FOLDER_ID, "<custom@example.com>", "Custom folder row", "ProjectX"),
    )
    conn = sqlite3.connect(str(temp_db))
    try:
        for iid, mid, subject, mailbox in rows:
            conn.execute(
                """INSERT INTO email_metadata
                   (internal_id, message_id, subject, sender, date_received,
                    mailbox, is_read, is_flagged, sync_status, retry_count)
                   VALUES (?,?,?,?,?,?,?,?,?,?)""",
                (iid, mid, subject, "eve@example.com", "2026-05-04 09:00:00",
                 mailbox, 0, 0, "synced", 0),
            )
        conn.commit()
        yield
    finally:
        conn.execute(
            "DELETE FROM email_metadata WHERE internal_id IN (?,?,?)",
            (DRAFT_ID, DRAFT_VARIANT_ID, CUSTOM_FOLDER_ID),
        )
        conn.commit()
        conn.close()


def _list_ids(client, **params) -> set[int]:
    r = client.get("/api/email/list", params={"limit": 500, **params})
    assert r.status_code == 200
    return {row["internal_id"] for row in r.json()["data"]}


def test_email_list_includes_drafts_by_default(client, draft_rows):
    """C-1 缺省契约: 不传 exclude_drafts → 草稿行照常在结果里 (行为与该参数引入前一致)。

    CLI ``mailagent email list`` 与既有 HTTP 调用方都走这条路径, opt-in 之前的
    跨邮箱列表本来就含草稿 —— 默认值变了就是静默的破坏性变更。
    """
    ids = _list_ids(client)
    assert {DRAFT_ID, DRAFT_VARIANT_ID}.issubset(ids)
    # 非草稿行不受影响。
    assert {EMAIL_ID, EMAIL_NO_BODY_ID, CUSTOM_FOLDER_ID}.issubset(ids)

    # 显式 false 与缺省同解。
    assert _list_ids(client, exclude_drafts="false") == ids


def test_email_list_exclude_drafts_drops_all_variants(client, draft_rows):
    """C-1: exclude_drafts=true → 草稿行 (canonical + 变体) 全出局, 其余行一个不少。"""
    baseline = _list_ids(client)
    ids = _list_ids(client, exclude_drafts="true")

    assert DRAFT_ID not in ids
    assert DRAFT_VARIANT_ID not in ids  # 'Drafts' 变体同样被排除 (单源变体集)
    # 差集恰好只有那两行 —— 排除谓词不得误伤别的邮箱。
    assert baseline - ids == {DRAFT_ID, DRAFT_VARIANT_ID}


def test_email_list_exclude_drafts_meta_total_consistent(client, draft_rows):
    """meta.total 与 data 同口径 (COUNT 与 SELECT 共用 WHERE) —— 分页数字不能骗人。"""
    r = client.get("/api/email/list", params={"limit": 500, "exclude_drafts": "true"})
    body = r.json()
    assert body["meta"]["total"] == len(body["data"]) == body["meta"]["count"]


def test_email_list_mailbox_variants_hit_drafts(client, draft_rows):
    """C-2: 内建 canonical 与其变体互通 —— '草稿箱'/'草稿'/'Drafts' 都命中两行草稿。

    展开前 mailbox 是 ``= ?`` 精确匹配, AI 必须逐字传 '草稿箱' 才有结果,
    'Drafts'/'草稿' 静默返回空集 (与 UI 的 filter_labels_for_mailbox 口径分裂)。
    """
    for value in ("草稿箱", "草稿", "Drafts"):
        assert _list_ids(client, mailbox=value) == {DRAFT_ID, DRAFT_VARIANT_ID}, (
            f"mailbox={value!r} 未展开成草稿变体集"
        )


def test_email_list_mailbox_custom_folder_stays_exact(client, draft_rows):
    """C-2 反向锁: 自定义文件夹维持精确匹配, 既不被展开也不被内建视图带出来。"""
    assert _list_ids(client, mailbox="ProjectX") == {CUSTOM_FOLDER_ID}
    # 不因任何内建视图的变体展开而混进去。
    assert CUSTOM_FOLDER_ID not in _list_ids(client, mailbox="草稿箱")
    assert CUSTOM_FOLDER_ID not in _list_ids(client, mailbox="收件箱")


def test_email_list_inbox_variant_expansion(client, draft_rows):
    """C-2: 收件箱同样展开 (变体集单源, 不是只给草稿开的特例)。"""
    assert {EMAIL_ID, EMAIL_NO_BODY_ID}.issubset(_list_ids(client, mailbox="INBOX"))


# ---------------------------------------------------------------------------
# GET /api/email/{id}
# ---------------------------------------------------------------------------


def test_email_get_metadata_only(client):
    r = client.get(f"/api/email/{EMAIL_ID}")
    assert r.status_code == 200
    body = r.json()
    _assert_success_envelope(body)
    data = body["data"]
    assert data["internal_id"] == EMAIL_ID
    assert data["subject"] == "Quarterly redis timeout review"
    # is_important is the types.ts EmailDetail extension the router promises.
    assert data["is_important"] is True
    # No include → body null, attachments empty.
    assert data["body"] is None
    assert data["attachments"] == []


def test_email_get_reports_meeting_invite_marker(client, repo, monkeypatch):
    """has_meeting_invite: 邀请卡反查失败时，前端只对带邀请的邮件说「没读到」。"""
    # 测试库没有 email_meeting 表（v34 前的库同理）：按不是邀请算，不报错。
    r = client.get(f"/api/email/{EMAIL_ID}", params={"include": "attachments"})
    assert r.status_code == 200
    assert r.json()["data"]["has_meeting_invite"] is False

    monkeypatch.setattr(repo, "has_meeting_invite", lambda internal_id: internal_id == EMAIL_ID)
    for include in ("", "attachments"):
        r = client.get(f"/api/email/{EMAIL_ID}", params={"include": include})
        assert r.json()["data"]["has_meeting_invite"] is True
    r = client.get(f"/api/email/{EMAIL_NO_BODY_ID}")
    assert r.json()["data"]["has_meeting_invite"] is False


def test_repo_has_meeting_invite_reads_email_meeting(tmp_path):
    import sqlite3

    from src.repository import EmailRepository

    db = tmp_path / "m.db"
    conn = sqlite3.connect(str(db))
    conn.executescript(
        """
        CREATE TABLE email_meeting (
            internal_id INTEGER PRIMARY KEY, ical_uid TEXT NOT NULL, method TEXT,
            recurrence_id TEXT, sequence INTEGER NOT NULL DEFAULT 0,
            is_recurring INTEGER NOT NULL DEFAULT 0,
            created_at REAL NOT NULL, updated_at REAL NOT NULL
        );
        INSERT INTO email_meeting (internal_id, ical_uid, method, created_at, updated_at)
        VALUES (7, 'uid-7', 'REQUEST', 0, 0);
        """
    )
    conn.close()
    repo = EmailRepository(db_path=str(db))
    assert repo.has_meeting_invite(7) is True
    assert repo.has_meeting_invite(8) is False
    assert EmailRepository(db_path=str(tmp_path / "empty.db")).has_meeting_invite(7) is False


def test_email_get_with_body_and_attachments(client, repo, monkeypatch):
    monkeypatch.setattr(
        repo,
        "get_email_full",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(AssertionError("full body read")),
    )
    monkeypatch.setattr(
        repo,
        "get_body",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(AssertionError("body blob read")),
    )
    r = client.get(f"/api/email/{EMAIL_ID}", params={"include": "body,attachments"})
    assert r.status_code == 200
    data = r.json()["data"]

    # body is a SUMMARY object (NOT the content) per email-get.schema.json.
    body_summary = data["body"]
    assert body_summary is not None
    assert set(body_summary) == {
        "format", "size_bytes", "has_inline_images",
        "fetched_at", "fetched_source", "raw_mime_sha256",
    }
    assert "content" not in body_summary  # content lives on /body, not here.

    # attachments embedded; local_path / internal_id stripped (gotcha #1).
    atts = data["attachments"]
    assert len(atts) == 3
    for a in atts:
        assert "local_path" not in a
        assert "internal_id" not in a
        assert "id" in a and "filename" in a


def test_email_get_include_all_expands(client):
    r = client.get(f"/api/email/{EMAIL_ID}", params={"include": "all"})
    assert r.status_code == 200
    data = r.json()["data"]
    assert data["body"] is not None
    assert len(data["attachments"]) == 3


def test_email_get_missing_404(client):
    r = client.get(f"/api/email/{MISSING_ID}")
    assert r.status_code == 404
    _assert_error_envelope(r.json(), code="E_NOT_FOUND")


def test_email_get_invalid_include_400(client):
    r = client.get(f"/api/email/{EMAIL_ID}", params={"include": "garbage"})
    assert r.status_code == 400
    _assert_error_envelope(r.json(), code="E_INVALID_ARG")


# ---------------------------------------------------------------------------
# GET /api/email/{id}/body
# ---------------------------------------------------------------------------


def test_email_body_markdown_default(client):
    r = client.get(f"/api/email/{EMAIL_ID}/body")
    assert r.status_code == 200
    body = r.json()
    _assert_success_envelope(body)
    data = body["data"]
    assert data["internal_id"] == EMAIL_ID
    assert data["format"] == "markdown"
    assert data["content"] == "Hello **redis** timeout body"
    assert data["fetched_source"] == "davmail"
    assert data["truncated"] is False


def test_email_body_html(client):
    r = client.get(f"/api/email/{EMAIL_ID}/body", params={"format": "html"})
    assert r.status_code == 200
    data = r.json()["data"]
    assert data["format"] == "html"
    assert "<b>redis</b>" in data["content"]


def test_email_body_raw_rejected_with_hash_hint(client):
    """issue #72: raw 曾把 raw_mime_sha256 当 content 返回 (形状像正文、实为哈希), 且与
    schema「raw 模式 content 为 null」的声明矛盾。与 skills 面一致删掉 raw, 拒绝时指路。"""
    r = client.get(f"/api/email/{EMAIL_ID}/body", params={"format": "raw"})
    assert r.status_code == 400
    err = r.json()["error"]
    assert err["code"] == "E_INVALID_ARG"
    assert "raw_mime_sha256" in (err.get("hint") or "")


def test_email_get_include_body_still_exposes_raw_hash(client):
    """哈希没有丢: 仍从 GET /api/email/{id}?include=body 的 body.raw_mime_sha256 读。"""
    r = client.get(f"/api/email/{EMAIL_ID}", params={"include": "body"})
    assert r.status_code == 200
    assert r.json()["data"]["body"]["raw_mime_sha256"] == "a" * 64


def test_email_body_preview_and_full_modes(client, repo):
    markdown = "A" * 300_000
    html = f"<section><p>{'B' * 300_000}</p><p>tail</p></section>"
    conn = repo._connect()
    try:
        conn.execute(
            """UPDATE email_body
               SET body_markdown = ?, body_html = ?, body_size_bytes = ?
               WHERE internal_id = ?""",
            (markdown, html, 300_000, EMAIL_ID),
        )
        conn.commit()
    finally:
        conn.close()

    try:
        preview = client.get(
            f"/api/email/{EMAIL_ID}/body",
            params={"format": "markdown", "mode": "preview"},
        ).json()["data"]
        full = client.get(
            f"/api/email/{EMAIL_ID}/body",
            params={"format": "markdown", "mode": "full"},
        ).json()["data"]
        html_preview = client.get(
            f"/api/email/{EMAIL_ID}/body",
            params={"format": "html", "mode": "preview"},
        ).json()["data"]

        assert preview["truncated"] is True
        assert len(preview["content"]) == 64 * 1024
        assert full["truncated"] is False
        assert len(full["content"]) == 300_000
        assert html_preview["truncated"] is True
        assert html_preview["content"].endswith("</p></section>")
        assert len("".join(BeautifulSoup(html_preview["content"], "lxml").stripped_strings)) == 64 * 1024
        assert len(html_preview["content"]) < len(html)
    finally:
        conn = repo._connect()
        try:
            conn.execute(
                """UPDATE email_body
                   SET body_markdown = ?, body_html = ?, body_size_bytes = ?
                   WHERE internal_id = ?""",
                (
                    "Hello **redis** timeout body",
                    "<p>Hello <b>redis</b> timeout body</p>",
                    38,
                    EMAIL_ID,
                ),
            )
            conn.commit()
        finally:
            conn.close()


def test_email_body_invalid_format_400(client):
    r = client.get(f"/api/email/{EMAIL_ID}/body", params={"format": "pdf"})
    assert r.status_code == 400
    _assert_error_envelope(r.json(), code="E_INVALID_ARG")


def test_email_body_invalid_mode_400(client):
    r = client.get(f"/api/email/{EMAIL_ID}/body", params={"mode": "chunked"})
    assert r.status_code == 400
    _assert_error_envelope(r.json(), code="E_INVALID_ARG")


def test_email_body_no_body_row_404(client):
    r = client.get(f"/api/email/{EMAIL_NO_BODY_ID}/body")
    assert r.status_code == 404
    _assert_error_envelope(r.json(), code="E_NOT_FOUND")


# ---------------------------------------------------------------------------
# GET /api/email/search
# ---------------------------------------------------------------------------


def test_email_search_smart_default(client):
    r = client.get("/api/email/search", params={"q": "redis timeout"})
    assert r.status_code == 200
    body = r.json()
    _assert_success_envelope(body)

    data = body["data"]
    # SearchResult shape: items + total_indexed + mode (+ transformed_query?).
    assert "items" in data
    assert data["mode"] == "smart"
    assert data["total_indexed"] >= 1
    # "redis timeout" → smart rewrite to "redis AND timeout" → transformed_query present.
    assert data.get("transformed_query") == "redis AND timeout"

    hits = data["items"]
    assert len(hits) >= 1
    hit = hits[0]
    assert hit["internal_id"] == EMAIL_ID
    assert "<mark>" in hit["snippet"]  # FTS snippet highlight.
    assert isinstance(hit["rank"], float)

    meta = body["meta"]
    assert meta["query"] == "redis timeout"
    assert meta["mode"] == "smart"
    assert meta["total_hits"] == len(hits)
    assert meta["total_indexed"] >= 1


def test_email_search_raw_mode(client):
    r = client.get("/api/email/search", params={"q": "redis", "raw": "true"})
    assert r.status_code == 200
    data = r.json()["data"]
    assert data["mode"] == "raw"
    # raw mode never sets transformed_query.
    assert "transformed_query" not in data
    assert any(h["internal_id"] == EMAIL_ID for h in data["items"])


def test_email_search_no_match_empty(client):
    r = client.get("/api/email/search", params={"q": "zzzznonexistentzzzz"})
    assert r.status_code == 200
    data = r.json()["data"]
    assert data["items"] == []
    assert r.json()["meta"]["total_hits"] == 0


def test_email_search_invalid_fts_syntax_empty_not_500(client):
    # Unbalanced quote → repo swallows the FTS OperationalError → [] (no 500).
    r = client.get("/api/email/search", params={"q": '"unbalanced', "raw": "true"})
    assert r.status_code == 200
    assert r.json()["data"]["items"] == []


def test_email_search_empty_q_footer_only(client):
    # G-B1a P1: q is optional (default "") — empty/missing q is the legal footer-only
    # path (CommandPalette sends {query:'', limit:0} to populate total_indexed).
    # No retrieval runs; shape = {items:[], total_indexed, total_matches:0, has_more:False}.
    r = client.get("/api/email/search")
    assert r.status_code == 200
    body = r.json()
    _assert_success_envelope(body)
    data = body["data"]
    assert data["items"] == []
    assert data["total_matches"] == 0
    assert data["has_more"] is False
    assert data["total_indexed"] >= 1
    assert data["mode"] == "smart"
    # footer-only path never emits transformed_query / parse_warnings.
    assert "transformed_query" not in data
    assert "parse_warnings" not in data
    meta = body["meta"]
    assert meta["total_hits"] == 0
    assert meta["count"] == 0


def test_email_search_limit_zero_footer_only(client):
    # limit==0 (ge=0 allowed) → footer-only even with a non-empty query.
    r = client.get("/api/email/search", params={"q": "redis", "limit": 0})
    assert r.status_code == 200
    data = r.json()["data"]
    assert data["items"] == []
    assert data["total_matches"] == 0
    assert data["has_more"] is False
    assert data["total_indexed"] >= 1


# ---------------------------------------------------------------------------
# GET /api/email/pinned-ids (repo.list_pinned_ids — fully repo-backed)
# ---------------------------------------------------------------------------


def test_email_pinned_ids_empty(client):
    # No seeded email is pinned (is_pinned=0 for both) → empty list, count 0.
    r = client.get("/api/email/pinned-ids")
    assert r.status_code == 200
    body = r.json()
    _assert_success_envelope(body)
    assert body["data"] == {"pinned_ids": [], "count": 0}


def test_email_pinned_ids_not_shadowed_by_dynamic_id(client):
    # The `:int` converter on /{internal_id} must NOT swallow "pinned-ids":
    # a 200 list response (not a 404/422 from the int route) proves the routing.
    r = client.get("/api/email/pinned-ids")
    assert r.status_code == 200
    assert "pinned_ids" in r.json()["data"]


# ---------------------------------------------------------------------------
# Write endpoints — pre-fork input validation (E_INVALID_ARG before any CLI
# subprocess; the happy CLI paths need a real `mailagent` fork and are covered
# by e2e, not these unit tests).
# ---------------------------------------------------------------------------


def test_email_flag_requires_a_field_400(client):
    r = client.post(f"/api/email/{EMAIL_ID}/flag", json={})
    assert r.status_code == 400
    _assert_error_envelope(r.json(), code="E_INVALID_ARG")


def test_email_flag_rejects_noninteger_ids_400(client):
    r = client.post(
        f"/api/email/{EMAIL_ID}/flag",
        json={"isRead": True, "ids": ["nope"]},
    )
    assert r.status_code == 400
    _assert_error_envelope(r.json(), code="E_INVALID_ARG")


def test_email_draft_requires_internal_id_400(client):
    r = client.post("/api/email/draft", json={"mode": "reply"})
    assert r.status_code == 400
    _assert_error_envelope(r.json(), code="E_INVALID_ARG")


def test_email_send_requires_internal_id_400(client):
    r = client.post("/api/email/send", json={"mode": "reply"})
    assert r.status_code == 400
    _assert_error_envelope(r.json(), code="E_INVALID_ARG")


def test_email_draft_plan_invalid_mode_400(client):
    r = client.post(f"/api/email/{EMAIL_ID}/draft-plan", json={"mode": "bogus"})
    assert r.status_code == 400
    _assert_error_envelope(r.json(), code="E_INVALID_ARG")


def test_email_pin_requires_bool_400(client):
    r = client.post(f"/api/email/{EMAIL_ID}/pin", json={"pinned": "yes"})
    assert r.status_code == 400
    _assert_error_envelope(r.json(), code="E_INVALID_ARG")
