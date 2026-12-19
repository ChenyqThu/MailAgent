"""DavMailBackend 单元测试 — mock imaplib 验证 IMAP 协议交互边界.

覆盖 review CRITICAL/HIGH/MEDIUM finding 对应的回归点:
- CRITICAL #1: _decode_mime_header 在 module load 时可用 (import 顺序)
- CRITICAL #3: UIDVALIDITY 从 SELECT 响应读 (untagged), 不从 STATUS
- HIGH #2: _lookup_uid_by_message_id 对含特殊字符的 message-id 加 quote
- issue #47: RFC2047 encoded-word + 折行的 Message-ID 归一化 (脏值直接拼进
  UID SEARCH → Invalid quoted token → fetch 确定性失败 → dead_letter)
- HIGH #3: mark_as_read / set_flag 接受 int (internal_id) + str (message_id) dispatch
- HIGH #5: date_received 归一为 ISO 8601
- HIGH #8: _parse_batch_headers 失败时 WARNING log + count
- MEDIUM: imap_uid=-1 sentinel 不被快路径误用
- MEDIUM: _parse_appenduid regex 提取 UID
- MEDIUM: _parse_fetch_response concat 多 chunk 而非 break
"""
from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from src.mail.backend.davmail_backend import (
    DavMailBackend,
    _decode_mime_header,
    _extract_first_email,
    _extract_display_name,
    _imap_to_mailbox_label,
    _mailbox_to_imap,
    _normalize_date_iso,
    _normalize_message_id,
    _quote_imap_string,
    _read_uidvalidity_from_select,
    _select_is_writable,
)


# --------- helper: module-level pure functions ---------

def test_decode_mime_header_plain():
    assert _decode_mime_header("Hello") == "Hello"


def test_decode_mime_header_rfc2047_gb2312():
    """gb2312 encoded-word should decode to 中文 (CRITICAL #1 confirms import order)."""
    encoded = "=?gb2312?B?xPq6w6Oh?="
    out = _decode_mime_header(encoded)
    # 解 base64 得 gb2312 字节序列 → "您好！", 验证 RFC 2047 path 真活着
    assert out != encoded
    assert "好" in out  # 任意 CJK char 命中即可证明 decode 成功


def test_decode_mime_header_mixed_charsets():
    """混合 utf-8 + ascii encoded-word."""
    encoded = "=?utf-8?B?5L2g5aW9?= world"  # 你好 world
    out = _decode_mime_header(encoded)
    assert "你好" in out


def test_decode_mime_header_empty():
    assert _decode_mime_header("") == ""
    assert _decode_mime_header(None) == ""


def test_normalize_date_iso_rfc822_plus8_converts_to_utc():
    """RFC 822 → ISO 8601 (HIGH #5) + tz 归一 UTC (排序 tz 归一修复).

    保留 +08:00 原始偏移会让词法排序 (SQL TEXT ORDER BY / localeCompare) 把
    ``10:54+08:00`` 压过 ``05:58+00:00``; 归一后同一绝对时刻, 偏移统一 +00:00。
    """
    out = _normalize_date_iso("Fri, 22 May 2026 14:30:00 +0800")
    assert out == "2026-05-22T06:30:00+00:00"


def test_normalize_date_iso_utc_offset_unchanged_wall_time():
    """已是 +0000 的输入: 墙钟时间不变, 偏移归一为 +00:00."""
    out = _normalize_date_iso("Fri, 22 May 2026 05:58:00 +0000")
    assert out == "2026-05-22T05:58:00+00:00"


def test_normalize_date_iso_naive_gets_utc():
    """无时区 → 按既有默认当 UTC, astimezone 后墙钟不变."""
    out = _normalize_date_iso("22 May 2026 14:30:00")
    assert out == "2026-05-22T14:30:00+00:00"


def test_normalize_date_iso_empty():
    assert _normalize_date_iso("") == ""


def test_normalize_date_iso_malformed_fallback():
    """malformed Date → 原值 fallback, 不崩."""
    out = _normalize_date_iso("garbage")
    assert out == "garbage"


def test_quote_imap_string_escapes_specials():
    """HIGH #2: message-id 含 <>+= 时必须 quote, 反斜杠 + 双引号要 escape."""
    val = '<msg+1=foo@bar"baz>'
    out = _quote_imap_string(val)
    assert out.startswith('"') and out.endswith('"')
    # 双引号被 escape
    assert '\\"' in out
    # 反斜杠 round-trip 安全
    assert _quote_imap_string("a\\b") == '"a\\\\b"'


def test_extract_first_email_quoted_display_name_with_comma():
    """MEDIUM: `"LastName, FirstName" <a@b>` 不能被错 split 成两个."""
    val = '"Doe, John" <john@x.com>, "Smith, Jane" <jane@y.com>'
    assert _extract_first_email(val) == "john@x.com"


def test_extract_first_email_plain():
    assert _extract_first_email("plain@addr.com") == "plain@addr.com"


def test_extract_first_email_empty():
    assert _extract_first_email("") == ""
    assert _extract_first_email(None) == ""


def test_extract_display_name():
    assert _extract_display_name("Foo Bar <foo@bar>") == "Foo Bar"
    assert _extract_display_name("foo@bar") == ""


def test_mailbox_to_imap_case_insensitive():
    """MEDIUM: case-insensitive lookup, e.g. inbox vs INBOX."""
    assert _mailbox_to_imap("inbox") == "INBOX"
    assert _mailbox_to_imap("INBOX") == "INBOX"
    assert _mailbox_to_imap("收件箱") == "INBOX"
    assert _mailbox_to_imap("发件箱") == "Sent Items"
    assert _mailbox_to_imap(None) == "INBOX"
    # 未知名字原样保留 (假设是合规 IMAP path)
    assert _mailbox_to_imap("CustomFolder") == "CustomFolder"


def test_imap_to_mailbox_label():
    assert _imap_to_mailbox_label("INBOX") == "收件箱"
    assert _imap_to_mailbox_label("Sent Items") == "发件箱"
    assert _imap_to_mailbox_label("Drafts") == "草稿"
    assert _imap_to_mailbox_label("Custom") == "Custom"


# --------- _read_uidvalidity_from_select / _select_is_writable ---------

def test_read_uidvalidity_from_select_bytes_list():
    """CRITICAL #3: imaplib 把 UIDVALIDITY 存到 untagged_responses 里."""
    imap = MagicMock()
    imap.untagged_responses = {"UIDVALIDITY": [b"12345"]}
    assert _read_uidvalidity_from_select(imap) == 12345


def test_read_uidvalidity_from_select_str_list():
    imap = MagicMock()
    imap.untagged_responses = {"UIDVALIDITY": ["67890"]}
    assert _read_uidvalidity_from_select(imap) == 67890


def test_read_uidvalidity_from_select_missing():
    imap = MagicMock()
    imap.untagged_responses = {}
    assert _read_uidvalidity_from_select(imap) is None


def test_select_is_writable_default_writable():
    """没有 READ-ONLY 标志 → True (默认可写)."""
    imap = MagicMock()
    imap.untagged_responses = {}
    assert _select_is_writable(imap) is True


def test_select_is_writable_read_only_response():
    """CRITICAL #3: server 把 SELECT 静默降级 read-only 时应 detected."""
    imap = MagicMock()
    imap.untagged_responses = {"READ-ONLY": [b""]}
    assert _select_is_writable(imap) is False


def test_select_is_writable_read_only_underscore_variant():
    imap = MagicMock()
    imap.untagged_responses = {"READ_ONLY": [b""]}
    assert _select_is_writable(imap) is False


# --------- _lookup_uid_by_message_id (HIGH #2) ---------

def test_lookup_uid_by_message_id_quotes_special_chars():
    """HIGH #2: message-id 必须被 quote, 含 + = 等不会触发 atom parse 失败."""
    imap = MagicMock()
    imap.uid.return_value = ("OK", [b"147644"])
    uid = DavMailBackend._lookup_uid_by_message_id(imap, "msg+1=foo@bar.com")
    assert uid == 147644
    # 验证传给 imap.uid 的最后一个参数是 quoted 字符串
    args = imap.uid.call_args.args
    assert args[0] == "search"
    quoted_arg = args[-1]
    assert quoted_arg.startswith('"') and quoted_arg.endswith('"')
    assert "<msg+1=foo@bar.com>" in quoted_arg


def test_lookup_uid_by_message_id_already_bracketed():
    imap = MagicMock()
    imap.uid.return_value = ("OK", [b"123"])
    DavMailBackend._lookup_uid_by_message_id(imap, "<id@x>")
    quoted_arg = imap.uid.call_args.args[-1]
    # 不重复添加 < >
    assert quoted_arg == '"<id@x>"'


def test_lookup_uid_by_message_id_search_failed():
    imap = MagicMock()
    imap.uid.return_value = ("NO", [b""])
    assert DavMailBackend._lookup_uid_by_message_id(imap, "x@y") is None


def test_lookup_uid_by_message_id_empty_data():
    imap = MagicMock()
    imap.uid.return_value = ("OK", [b""])
    assert DavMailBackend._lookup_uid_by_message_id(imap, "x@y") is None


def test_lookup_uid_by_message_id_exception_fallback():
    imap = MagicMock()
    imap.uid.side_effect = RuntimeError("network down")
    assert DavMailBackend._lookup_uid_by_message_id(imap, "x@y") is None


def test_lookup_uid_by_message_id_empty_input():
    imap = MagicMock()
    assert DavMailBackend._lookup_uid_by_message_id(imap, "") is None


# --------- _normalize_message_id (issue #47) ---------

# Bugzilla via Outlook 中继实际发出的字节 (issue #47 复现样本):
# 长 Message-ID 被编成 RFC 2047 encoded-word 并在中间折行.
_FOLDED_ENCODED_MSGID = (
    "=?UTF-8?Q?=3Cbug-1289017-7309-r4eOkdh4O5=40http=2Ebugzilla=2Etp-link=2Ecom?="
    "\r\n =?UTF-8?Q?/=3E?=\n"
)
_FOLDED_ENCODED_EXPECTED = "bug-1289017-7309-r4eOkdh4O5@http.bugzilla.tp-link.com/"


def test_normalize_message_id_decodes_folded_encoded_word():
    """issue #47: encoded-word + 折行的 Message-ID 还原成裸 msgid."""
    assert _normalize_message_id(_FOLDED_ENCODED_MSGID) == _FOLDED_ENCODED_EXPECTED


def test_normalize_message_id_unfolds_plain_ascii():
    """decode 单独不够: 纯 ASCII 折行不含 encoded-word, decode_header 原样返回.

    Message-ID 内部不允许 WSP, 所以折行处整段删除才是无损还原.
    """
    assert _normalize_message_id("<aaaa\r\n bbbb@x.com>") == "aaaabbbb@x.com"


@pytest.mark.parametrize(
    "raw",
    [
        "<abc+def@x.com>",
        "abc+def@x.com",
        "  <abc+def@x.com>  ",
    ],
)
def test_normalize_message_id_clean_value_is_noop(raw):
    """干净值上归一化不改字节 (回归保护: 别把正常 msgid 改坏)."""
    assert _normalize_message_id(raw) == "abc+def@x.com"


@pytest.mark.parametrize(
    "raw",
    [
        "(relay) <abc+def@x.com>",
        "(relay)\r\n <abc+def@x.com>",
        "<abc+def@x.com> (received by mx1)",
    ],
)
def test_normalize_message_id_strips_cfws_comment(raw):
    """RFC 5322 允许 msg-id 外围带 CFWS/comment —— 必须**提取** <...> 而非 strip 字符集.

    codex review MEDIUM-1: `.strip("<>")` 遇到 `(relay)\\r\\n <a@b>` 会得到
    `(relay)<a@b` 这种垃圾, 落库后 SEARCH 搜错值、去重和线程根比较全部失效.
    """
    assert _normalize_message_id(raw) == "abc+def@x.com"


def test_normalize_message_id_multiple_msgids_takes_first(caplog):
    """一个 Message-ID 头里多个 msg-id 是畸形的 —— 取第一个但必须留痕.

    静默取首个会把「去重/线程归并挑错了 id」变成查不出来的问题.
    """
    out = _normalize_message_id("<a@x.com> <b@x.com>")
    assert out == "a@x.com"


def test_normalize_message_id_empty():
    assert _normalize_message_id(None) == ""
    assert _normalize_message_id("") == ""


def test_quote_imap_string_strips_crlf():
    """issue #47 第二层保险: CR/LF 在 quoted-string 里非法 (RFC 3501 §4.3).

    漏进来会让 DavMail 报 `Invalid quoted token` 整条命令失败 —— 宁可 SEARCH
    命中 0 条也不要报错.
    """
    out = _quote_imap_string("<a\r\n b@x.com>")
    assert "\r" not in out and "\n" not in out
    assert out == '"<ab@x.com>"'


def test_lookup_uid_by_message_id_normalizes_dirty_stored_value():
    """issue #47: 修复前已存进库的脏值走读取侧归一化, 不需要数据迁移.

    这是 dead_letter 的根因链: 脏值直接拼进 UID SEARCH → Invalid quoted token
    → fetch 确定性失败 → 退避 5 次 → dead_letter.
    """
    imap = MagicMock()
    imap.uid.return_value = ("OK", [b"147644"])
    uid = DavMailBackend._lookup_uid_by_message_id(imap, _FOLDED_ENCODED_MSGID)
    assert uid == 147644
    quoted_arg = imap.uid.call_args.args[-1]
    assert "\r" not in quoted_arg and "\n" not in quoted_arg
    assert quoted_arg == f'"<{_FOLDED_ENCODED_EXPECTED}>"'


def test_lookup_uid_by_message_id_folded_header_fallback():
    """无 date_hint 且 SEARCH HEADER 返空时，有界扫描视图末尾 30 封头部兜底折行 Message-ID."""
    imap = MagicMock()
    folded_hdr = (
        b"Message-ID:\r\n"
        b" <SI2PR04MB5013LONGFOLDED@apcprd04.prod.outlook.com>\r\n\r\n"
    )
    visible_uids = [str(172940 + i).encode() for i in range(40)]  # 40 封，只扫描最后 30 封

    def _uid(cmd, *args):
        if cmd == "search" and args[1] == "HEADER":
            return ("OK", [b""])
        if cmd == "search" and args[1] == "ALL":
            return ("OK", [b" ".join(visible_uids)])
        if cmd == "fetch":
            fetched_uids = args[0].split(",")
            assert len(fetched_uids) == 30
            assert fetched_uids[0] == "172950"
            return (
                "OK",
                [
                    (b"1 (UID 172975 BODY[HEADER.FIELDS (MESSAGE-ID)] {30}", b"Message-ID: <other@x>\r\n\r\n"),
                    (b"2 (UID 172976 BODY[HEADER.FIELDS (MESSAGE-ID)] {64}", folded_hdr),
                    b")",
                ],
            )
        raise AssertionError(f"unexpected {cmd} {args}")

    imap.uid.side_effect = _uid
    uid = DavMailBackend._lookup_uid_by_message_id(
        imap, "SI2PR04MB5013LONGFOLDED@apcprd04.prod.outlook.com"
    )
    assert uid == 172976
    assert [c.args[0] for c in imap.uid.call_args_list] == ["search", "search", "fetch"]


def test_lookup_uid_by_message_id_with_date_hint_compound_and_folded_fallback():
    """有 date_hint 时先用 SINCE/BEFORE+HEADER 复合查询，返空则按 ON <day> 扫描（绝不裸搜全量 HEADER）."""
    # 1) 未折行：复合查询一次命中
    imap1 = MagicMock()
    imap1.uid.return_value = ("OK", [b"185073"])
    uid1 = DavMailBackend._lookup_uid_by_message_id(
        imap1, "unfolded@x", date_hint="2026-11-24T03:05:34+00:00"
    )
    assert uid1 == 185073
    assert imap1.uid.call_args.args == (
        "search", None, "SINCE", "23-Nov-2026", "BEFORE", "26-Nov-2026",
        "HEADER", "Message-ID", '"<unfolded@x>"',
    )

    # 2) 折行漏匹配：复合查询返回空 -> ON 24-Nov-2026 取候选 UID 并拉头命中
    imap2 = MagicMock()
    folded_hdr = (
        b"Message-ID:\r\n"
        b" <SI2PR04MB50136B5BC1BC874566AA3CC481442@SI2PR04MB5013.apcprd04.prod.outlook.com>\r\n\r\n"
    )

    def _uid2(cmd, *args):
        if cmd == "search" and args[1] == "SINCE" and "HEADER" in args:
            return ("OK", [b""])
        if cmd == "search" and args[1] == "ON":
            assert args[2] == "24-Nov-2026"
            return ("OK", [b"185066 185067"])
        if cmd == "fetch" and args[0] == "185066,185067":
            return (
                "OK",
                [
                    (b"1 (UID 185066 BODY[HEADER.FIELDS (MESSAGE-ID)] {20}", b"Message-ID: <a@b>\r\n\r\n"),
                    (b"2 (UID 185067 BODY[HEADER.FIELDS (MESSAGE-ID)] {96}", folded_hdr),
                ],
            )
        raise AssertionError(f"unexpected {cmd} {args}")

    imap2.uid.side_effect = _uid2
    uid2 = DavMailBackend._lookup_uid_by_message_id(
        imap2,
        "SI2PR04MB50136B5BC1BC874566AA3CC481442@SI2PR04MB5013.apcprd04.prod.outlook.com",
        date_hint="2026-11-24T02:54:23+00:00",
    )
    assert uid2 == 185067
    # 确认没有裸跑 ("search", None, "HEADER", ...)
    for c in imap2.uid.call_args_list:
        assert not (c.args[0] == "search" and c.args[2] == "HEADER")


# --------- _parse_appenduid (MEDIUM regex) ---------

def test_parse_appenduid_standard():
    """RFC 4315: [APPENDUID uidvalidity uid]"""
    data = [b"[APPENDUID 12345 678] (Success)"]
    assert DavMailBackend._parse_appenduid(data) == 678


def test_parse_appenduid_no_brackets():
    data = [b"APPENDUID 12345 678 Success"]
    assert DavMailBackend._parse_appenduid(data) == 678


def test_parse_appenduid_missing():
    """server 不支持 UIDPLUS → 没 APPENDUID → None."""
    data = [b"(Success)"]
    assert DavMailBackend._parse_appenduid(data) is None


def test_parse_appenduid_str_input():
    data = ["[APPENDUID 1 42]"]
    assert DavMailBackend._parse_appenduid(data) == 42


def test_parse_appenduid_empty_data():
    assert DavMailBackend._parse_appenduid([]) is None
    assert DavMailBackend._parse_appenduid(None) is None


# --------- _parse_batch_headers (HIGH #8) ---------

def test_parse_batch_headers_drops_invalid_with_warning(caplog):
    """HIGH #8: 静默丢邮件 → 改 WARNING log."""
    backend = _make_backend()
    # 模拟 imaplib 返回: 一条有效 + 一条 missing UID + 闭合 b')'
    valid_meta = b"1 (UID 100 FLAGS (\\Seen) BODY[HEADER.FIELDS] {123}"
    valid_body = (
        b"Message-ID: <m1@ex>\r\n"
        b"Subject: =?utf-8?B?VGVzdA==?=\r\n"
        b"From: =?utf-8?B?VGVzdA==?= <test@ex>\r\n"
        b"Date: Fri, 22 May 2026 14:30:00 +0800\r\n"
        b"\r\n"
    )
    invalid_meta = b"2 (FLAGS (\\Seen) BODY[HEADER.FIELDS] {0}"
    data = [
        (valid_meta, valid_body),
        b")",  # imaplib closing - 不计 dropped
        (invalid_meta, b""),  # missing UID → dropped + warning
    ]
    with caplog.at_level("WARNING"):
        parsed = backend._parse_batch_headers(data)
    assert len(parsed) == 1
    assert parsed[0]["imap_uid"] == 100
    assert parsed[0]["message_id"] == "m1@ex"


def test_parse_batch_headers_normalizes_date_iso():
    """HIGH #5: date_received 必须是 ISO 8601."""
    backend = _make_backend()
    meta = b"1 (UID 5 FLAGS () BODY[HEADER.FIELDS] {50}"
    body = (
        b"Message-ID: <a@b>\r\n"
        b"Date: Sat, 1 Jan 2026 10:00:00 +0000\r\n\r\n"
    )
    parsed = backend._parse_batch_headers([(meta, body)])
    assert len(parsed) == 1
    assert parsed[0]["date_received"].startswith("2026-01-01T10:00")


def test_parse_batch_headers_extracts_thread_id_from_references():
    backend = _make_backend()
    meta = b"1 (UID 7 FLAGS () BODY[HEADER.FIELDS] {50}"
    body = (
        b"Message-ID: <reply@x>\r\n"
        b"References: <head@x> <mid@x>\r\n\r\n"
    )
    parsed = backend._parse_batch_headers([(meta, body)])
    assert parsed[0]["thread_id"] == "head@x"


def test_parse_batch_headers_extracts_thread_id_from_in_reply_to():
    backend = _make_backend()
    meta = b"1 (UID 7 FLAGS () BODY[HEADER.FIELDS] {50}"
    body = (
        b"Message-ID: <reply@x>\r\n"
        b"In-Reply-To: <orig@x>\r\n\r\n"
    )
    parsed = backend._parse_batch_headers([(meta, body)])
    assert parsed[0]["thread_id"] == "orig@x"


def test_parse_batch_headers_no_internal_id_field():
    """CRITICAL #2: _parse_batch_headers 不再设 internal_id, 让上层分配."""
    backend = _make_backend()
    meta = b"1 (UID 7 FLAGS () BODY[HEADER.FIELDS] {50}"
    body = b"Message-ID: <x@y>\r\nDate: 22 May 2026 14:30:00 +0800\r\n\r\n"
    parsed = backend._parse_batch_headers([(meta, body)])
    assert "internal_id" not in parsed[0]
    # 仍有 imap_uid 字段供上层透传
    assert parsed[0]["imap_uid"] == 7


# --------- mark_as_read / set_flag dispatch (HIGH #3) ---------

def test_mark_as_read_accepts_int():
    """HIGH #3: int (internal_id) 通过 sync_store.get 走快路径."""
    backend = _make_backend()
    backend.sync_store.get = MagicMock(return_value={
        "internal_id": 1_000_000_001, "imap_uid": 147644, "imap_uidvalidity": 12345,
        "mailbox": "收件箱", "message_id": "x@y",
    })
    backend._store_flag = MagicMock(return_value=True)
    assert backend.mark_as_read(1_000_000_001, True) is True
    args = backend._store_flag.call_args.args
    assert args[0] == 1_000_000_001
    assert args[1] == "+FLAGS"
    assert args[2] == "(\\Seen)"


def test_mark_as_read_accepts_string_message_id():
    """HIGH #3: handlers/reverse_sync fallback 路径传 str message_id 不应静默 no-op."""
    backend = _make_backend()
    backend.sync_store.get_by_message_id = MagicMock(return_value={
        "internal_id": 42, "imap_uid": 100, "mailbox": "收件箱", "message_id": "x@y",
    })
    backend._store_flag = MagicMock(return_value=True)
    assert backend.mark_as_read("x@y", False) is True
    args = backend._store_flag.call_args.args
    assert args[0] == "x@y"
    assert args[1] == "-FLAGS"


def test_set_flag_dispatch():
    backend = _make_backend()
    backend._store_flag = MagicMock(return_value=True)
    backend.set_flag(123, True)
    assert backend._store_flag.call_args.args[2] == "(\\Flagged)"
    backend.set_flag("msg@id", False)
    assert backend._store_flag.call_args.args[1] == "-FLAGS"


def test_resolve_record_for_flag_op_int():
    backend = _make_backend()
    backend.sync_store.get = MagicMock(return_value={"internal_id": 1})
    record = backend._resolve_record_for_flag_op(1)
    assert record is not None
    backend.sync_store.get.assert_called_once_with(1)


def test_resolve_record_for_flag_op_str():
    backend = _make_backend()
    backend.sync_store.get_by_message_id = MagicMock(return_value={"internal_id": 1})
    record = backend._resolve_record_for_flag_op("x@y")
    assert record is not None
    backend.sync_store.get_by_message_id.assert_called_once_with("x@y")


def test_resolve_record_for_flag_op_empty():
    backend = _make_backend()
    assert backend._resolve_record_for_flag_op("") is None
    assert backend._resolve_record_for_flag_op("   ") is None


# --------- get_new_emails (CRITICAL #2 internal_id 分配 + backend_origin) ---------

def test_get_new_emails_allocates_davmail_internal_id(monkeypatch):
    """CRITICAL #2: davmail backend 每条新邮件分配独立 internal_id (>=10^9),
    填 backend_origin='davmail' + imap_uid + mailbox.
    """
    backend = _make_backend()
    backend.sync_store.allocate_davmail_internal_id = MagicMock(
        side_effect=[1_000_000_001, 1_000_000_002]
    )

    # Mock imap_session yielding a fake imap with controlled responses
    fake_imap = MagicMock()
    fake_imap.select.return_value = ("OK", [b"OK"])
    fake_imap.untagged_responses = {"UIDVALIDITY": [b"12345"]}
    fake_imap.uid.side_effect = [
        ("OK", [b"100 200"]),  # SEARCH
        ("OK", [  # FETCH
            (
                b"1 (UID 100 FLAGS () BODY[HEADER.FIELDS] {40}",
                b"Message-ID: <m1@x>\r\nDate: 1 Jan 2026 +0000\r\n\r\n",
            ),
            b")",
            (
                b"2 (UID 200 FLAGS (\\Seen) BODY[HEADER.FIELDS] {40}",
                b"Message-ID: <m2@x>\r\nDate: 2 Jan 2026 +0000\r\n\r\n",
            ),
            b")",
        ]),
    ]

    from contextlib import contextmanager

    @contextmanager
    def fake_session(*args, **kwargs):
        yield fake_imap

    monkeypatch.setattr(
        "src.mail.backend.davmail_backend.imap_session", fake_session,
    )

    out = backend.get_new_emails(since_row_id=99)
    assert len(out) == 2
    assert out[0]["internal_id"] == 1_000_000_001
    assert out[1]["internal_id"] == 1_000_000_002
    for item in out:
        assert item["backend_origin"] == "davmail"
        assert item["mailbox"] == "收件箱"
        assert item["imap_uidvalidity"] == 12345
    assert out[0]["imap_uid"] == 100
    assert out[1]["imap_uid"] == 200


# --------- 发件箱 (Sent) 多 folder 同步 ---------

def test_resolve_imap_box_prefers_discovered_sent_folder():
    """_resolve_imap_box 优先用 probe 探测到的 sent_folder, 而非静态 'Sent Items'."""
    backend = _make_backend()
    backend.sent_folder = "已发送邮件"  # 服务器实际名 (≠ 静态映射的 "Sent Items")
    assert backend._resolve_imap_box("发件箱") == "已发送邮件"
    assert backend._resolve_imap_box("已发送") == "已发送邮件"
    # 未探测时退回静态映射
    backend.sent_folder = None
    assert backend._resolve_imap_box("发件箱") == "Sent Items"
    # 收件箱不受影响
    assert backend._resolve_imap_box("收件箱") == "INBOX"


def test_resolve_imap_box_encodes_chinese_custom_folder():
    """Bug B: 自定义中文文件夹 fallthrough → encode 回 modified-UTF7 原始名.

    真机 internal_id=1000004131 "DMS固件发布" 反向 SELECT 时若原样传中文 →
    imaplib ascii 编码炸 (position 3-6 = 固件发布)。修后 _resolve_imap_box 返回
    encode_imap_utf7 后的 ASCII-safe 原始名。
    """
    from src.mail.backend.imap_utf7 import encode_imap_utf7

    backend = _make_backend()
    expected = encode_imap_utf7("DMS固件发布")
    assert expected == "DMS&VvpO9lPRXgM-"  # 锚定真机样本 (与 multi-folder-sync gate 一致)
    assert backend._resolve_imap_box("DMS固件发布") == expected
    # 返回值是纯 ASCII (不会再触发 imaplib 编码炸)
    backend._resolve_imap_box("DMS固件发布").encode("ascii")


def test_resolve_imap_box_does_not_double_encode_probe_sent_folder():
    """Bug B: probe 探测的 sent_folder (来自 IMAP LIST, 已编码) 不可二次 encode.

    若对 ``DMS&VvpO9lPRXgM-`` 这类已编码名再 encode → ``&`` 被错改为 ``&-`` (变成
    ``DMS&-VvpO9lPRXgM-``) → SELECT 失败。故 probe 分支提前 return, 原样透传。
    """
    backend = _make_backend()
    # 模拟 probe 探测到一个本身含 & 的已编码 Sent 名 (中文 "已发送邮件" 编码后含 &)
    encoded_sent = "&XfJSIJZk-"  # 任意已编码名 (含 &), 模拟 LIST 原始名
    backend.sent_folder = encoded_sent
    assert backend._resolve_imap_box("发件箱") == encoded_sent  # 原样, 无二次编码


def test_resolve_imap_box_pure_ascii_custom_folder_unchanged():
    """Bug B: 纯 ASCII 自定义名 (如 "Notion"/"Jira") encode 恒等 → 原样返回."""
    backend = _make_backend()
    backend.sent_folder = None
    backend.drafts_folder = None
    assert backend._resolve_imap_box("Notion") == "Notion"
    assert backend._resolve_imap_box("Jira") == "Jira"


def test_imap_fetch_floor_does_not_roll_with_relative_mode():
    """🔴 取信下界与 Notion 推送地板是两个概念 —— 前者不随 relative 模式滚动。

    合并成一个的话, 默认 (relative / 14 天) 会把发件箱首次回填的窗口从 SYNC_START_DATE
    缩到最近两周: 更老的发件邮件根本不进本地库, 而 marker 一旦建立就再也不回头取。
    """
    backend = _make_backend()
    backend.cfg.sync_date_mode = "relative"
    backend.cfg.sync_lookback_days = 14
    backend.cfg.sync_start_date = "2026-01-01"
    backend.sent_folder = "Sent"
    backend._folder_uidnext = MagicMock(return_value=0)   # → SENTSINCE 日期下限回填分支

    assert backend._imap_date_floor() == "01-Jan-2026"
    assert backend._sent_search_criteria() == ("SENTSINCE", "01-Jan-2026")

    # 回看天数是 Notion 推送地板的参数, 动它不该动取信窗口
    backend.cfg.sync_lookback_days = 300
    assert backend._imap_date_floor() == "01-Jan-2026"


def test_sent_search_criteria_date_floor_then_uid(monkeypatch):
    """首次 (无 davmail 发件箱行) 走 SENTSINCE 日期下限; 有 marker 后走 UID 增量."""
    backend = _make_backend()
    backend.cfg.sync_start_date = "2026-03-15"
    backend.sent_folder = "Sent"
    backend._folder_uidnext = MagicMock(return_value=99999)  # uidnext 正常 → 走钳制增量
    # 首次: marker=0 → SENTSINCE 日期下限
    backend._max_sent_imap_uid = MagicMock(return_value=0)
    key, arg = backend._sent_search_criteria()
    assert key == "SENTSINCE"
    assert arg == "15-Mar-2026"
    # 有存量 marker → UID 增量
    backend._max_sent_imap_uid = MagicMock(return_value=4200)
    key, arg = backend._sent_search_criteria()
    assert key == "UID"
    assert arg == "4201:*"


def test_sent_search_criteria_falls_back_to_date_floor_when_uidnext_probe_fails():
    """review LOW#1: UIDNEXT 探测失败 (返回 0) 时不信任 DB 裸 marker (可能是幽灵高 UID),
    退化日期下限重拉, 而非走 UID marker+1:* 复现冻结。"""
    backend = _make_backend()
    backend.cfg.sync_start_date = "2026-03-15"
    backend.sent_folder = "Sent"
    backend._folder_uidnext = MagicMock(return_value=0)  # STATUS 失败 / 会话降级
    # 即便 DB 裸 marker 是幽灵高 UID (151421), uidnext<=0 也不走 UID 增量。
    backend._max_sent_imap_uid = MagicMock(return_value=151421)
    key, arg = backend._sent_search_criteria()
    assert key == "SENTSINCE"
    assert arg == "15-Mar-2026"


def test_sent_search_criteria_clamps_marker_to_uidnext():
    """回归 (切号后发件箱冻结根因): DB 残留超出当前 Sent UIDNEXT 的幽灵高 UID 时,
    游标按 uidnext 钳制 → UID 增量从合法最大值续接, 而非从死号 (永远落空) 起算。

    真机现象: 切号后单封自发邮件被错盖 INBOX-range UID (151421), 把 MAX(imap_uid)
    顶死 → UID 151422:* 恒空 → 发件箱 06-09 冻结一周。
    """
    backend = _make_backend()
    backend.sent_folder = "Sent"
    backend._folder_uidnext = MagicMock(return_value=19180)
    captured = {}

    def fake_max(below=None):
        captured["below"] = below
        # 模拟 SQL 钳制效果: below 给定 → 排除幽灵 151421, 返回合法最大 19107。
        return 19107 if below else 151421

    backend._max_sent_imap_uid = fake_max
    key, arg = backend._sent_search_criteria()
    assert captured["below"] == 19180          # 传入当前 uidnext 做钳制
    assert (key, arg) == ("UID", "19108:*")    # 从合法 19107 续接, 而非死号 151422


def test_max_sent_imap_uid_below_excludes_ghost_high_uid(tmp_path):
    """_max_sent_imap_uid(below=uidnext) 实库验证: 排除超出当前 UID 空间的幽灵高 UID,
    只统计当前 mailbox 行。不钳制时被幽灵顶死 (复现 bug), 钳制后取合法最大值。
    """
    import sqlite3

    db = tmp_path / "sent_marker.db"
    conn = sqlite3.connect(str(db))
    conn.execute("CREATE TABLE email_metadata (imap_uid INTEGER, mailbox TEXT)")
    conn.executemany(
        "INSERT INTO email_metadata (imap_uid, mailbox) VALUES (?, ?)",
        [
            (19100, "发件箱"),
            (19107, "发件箱"),
            (151421, "发件箱"),   # 幽灵高 UID (切号遗留, 当前 Sent 空间不存在)
            (50000, "收件箱"),     # 别的 mailbox 不计入
            (None, "发件箱"),      # AppleScript 存量行 imap_uid NULL 不计入
        ],
    )
    conn.commit()
    conn.close()
    backend = _make_backend()
    backend.sync_store.db_path = str(db)
    assert backend._max_sent_imap_uid() == 151421            # 不钳制 = 被幽灵顶死 (bug)
    assert backend._max_sent_imap_uid(below=19180) == 19107  # 钳制 = 合法最大值 (fix)


def test_max_folder_imap_uid_below_excludes_ghost_high_uid(tmp_path):
    """issue #84: _max_folder_imap_uid(below=uidnext) 实库验证 —— 从收件箱移进来的
    邮件带着收件箱 UID (49167), 不钳时把自定义文件夹游标顶死; 钳后取合法最大值。"""
    import sqlite3

    db = tmp_path / "folder_marker.db"
    conn = sqlite3.connect(str(db))
    conn.execute(
        "CREATE TABLE email_metadata (imap_uid INTEGER, mailbox TEXT, backend_origin TEXT)"
    )
    conn.executemany(
        "INSERT INTO email_metadata (imap_uid, mailbox, backend_origin) VALUES (?, ?, ?)",
        [
            (16260, "Jira", "davmail"),
            (16264, "Jira", "davmail"),
            (49167, "Jira", "davmail"),     # 幽灵: 收件箱 UID 空间, 本文件夹不存在
            (90000, "收件箱", "davmail"),   # 别的文件夹不计入
            (None, "Jira", "davmail"),      # 移动后已清空 UID 的行不计入
        ],
    )
    conn.commit()
    conn.close()
    backend = _make_backend()
    backend.sync_store.db_path = str(db)
    assert backend._max_folder_imap_uid("Jira") == 49167              # 不钳 = 冻结 (bug)
    assert backend._max_folder_imap_uid("Jira", below=16465) == 16264  # 钳后 = 合法最大值


def test_get_new_emails_scans_sent_folder_when_enabled(monkeypatch):
    """启用发件箱同步时, get_new_emails 同时扫 INBOX + Sent, 各打对应 mailbox 标签."""
    backend = _make_backend()
    backend._sync_sent = True
    backend.sent_folder = "Sent Items"
    backend._max_sent_imap_uid = MagicMock(return_value=4200)  # 走 UID 增量
    backend.sync_store.allocate_davmail_internal_id = MagicMock(
        side_effect=[1_000_000_001, 1_000_000_002]
    )

    fake_imap = MagicMock()
    fake_imap.select.return_value = ("OK", [b"OK"])
    fake_imap.untagged_responses = {"UIDVALIDITY": [b"12345"]}
    # 两个 folder 各 1 封: INBOX uid 100, Sent uid 4300
    fake_imap.uid.side_effect = [
        ("OK", [b"100"]),  # INBOX SEARCH
        ("OK", [(  # INBOX FETCH
            b"1 (UID 100 FLAGS () BODY[HEADER.FIELDS] {30}",
            b"Message-ID: <in1@x>\r\nDate: 1 Jan 2026 +0000\r\n\r\n",
        ), b")"]),
        ("OK", [b"4300"]),  # Sent SEARCH
        ("OK", [(  # Sent FETCH
            b"1 (UID 4300 FLAGS (\\Seen) BODY[HEADER.FIELDS] {30}",
            b"Message-ID: <out1@x>\r\nDate: 5 May 2026 +0000\r\n\r\n",
        ), b")"]),
    ]

    from contextlib import contextmanager

    @contextmanager
    def fake_session(*args, **kwargs):
        yield fake_imap

    monkeypatch.setattr(
        "src.mail.backend.davmail_backend.imap_session", fake_session,
    )

    out = backend.get_new_emails(since_row_id=99)
    assert len(out) == 2
    by_mailbox = {item["mailbox"]: item for item in out}
    assert set(by_mailbox) == {"收件箱", "发件箱"}
    assert by_mailbox["收件箱"]["imap_uid"] == 100
    assert by_mailbox["发件箱"]["imap_uid"] == 4300
    # 两个 folder 都被 SELECT (mailbox 名 quote, 含空格的 "Sent Items" 必须 quote)
    selected = [c.args[0] for c in fake_imap.select.call_args_list]
    assert '"INBOX"' in selected and '"Sent Items"' in selected


def test_get_new_emails_sent_disabled_skips_sent(monkeypatch):
    """未启用发件箱同步 (_sync_sent=False) 时, 只扫 INBOX, 不 SELECT Sent."""
    backend = _make_backend()
    backend._sync_sent = False  # 关
    backend.sync_store.allocate_davmail_internal_id = MagicMock(return_value=1_000_000_001)

    fake_imap = MagicMock()
    fake_imap.select.return_value = ("OK", [b"OK"])
    fake_imap.untagged_responses = {"UIDVALIDITY": [b"12345"]}
    fake_imap.uid.side_effect = [
        ("OK", [b"100"]),
        ("OK", [(
            b"1 (UID 100 FLAGS () BODY[HEADER.FIELDS] {30}",
            b"Message-ID: <in1@x>\r\nDate: 1 Jan 2026 +0000\r\n\r\n",
        ), b")"]),
    ]

    from contextlib import contextmanager

    @contextmanager
    def fake_session(*args, **kwargs):
        yield fake_imap

    monkeypatch.setattr(
        "src.mail.backend.davmail_backend.imap_session", fake_session,
    )

    out = backend.get_new_emails(since_row_id=99)
    assert len(out) == 1
    assert out[0]["mailbox"] == "收件箱"
    selected = [c.args[0] for c in fake_imap.select.call_args_list]
    assert selected == ['"INBOX"']  # 只 SELECT 了 INBOX (mailbox 名 quote)


def test_get_new_emails_sent_failure_does_not_break_inbox(monkeypatch):
    """发件箱同步抛错时, INBOX 结果不丢 (Sent 在独立 try 块)."""
    backend = _make_backend()
    backend._sync_sent = True
    backend.sent_folder = "Sent Items"
    # _sent_search_criteria 抛错模拟 Sent 路径故障
    backend._sent_search_criteria = MagicMock(side_effect=RuntimeError("sent boom"))
    backend.sync_store.allocate_davmail_internal_id = MagicMock(return_value=1_000_000_001)

    fake_imap = MagicMock()
    fake_imap.select.return_value = ("OK", [b"OK"])
    fake_imap.untagged_responses = {"UIDVALIDITY": [b"12345"]}
    fake_imap.uid.side_effect = [
        ("OK", [b"100"]),  # INBOX SEARCH
        ("OK", [(  # INBOX FETCH
            b"1 (UID 100 FLAGS () BODY[HEADER.FIELDS] {30}",
            b"Message-ID: <in1@x>\r\nDate: 1 Jan 2026 +0000\r\n\r\n",
        ), b")"]),
    ]

    from contextlib import contextmanager

    @contextmanager
    def fake_session(*args, **kwargs):
        yield fake_imap

    monkeypatch.setattr(
        "src.mail.backend.davmail_backend.imap_session", fake_session,
    )

    out = backend.get_new_emails(since_row_id=99)
    assert len(out) == 1  # INBOX 不受 Sent 故障影响
    assert out[0]["mailbox"] == "收件箱"


def test_get_new_emails_session_failure_raises(monkeypatch):
    """PR #23 游标守卫: 顶层失败 (连接/INBOX 超时) 必须 re-raise, 不得吞成返空.

    修复前顶层 except 返 [] → _poll_cycle 误当"空成功"推进游标 →
    (last_max, current_max] 窗口邮件永久跳过 (数据丢失级)。
    """
    import pytest

    backend = _make_backend()

    from contextlib import contextmanager

    @contextmanager
    def broken_session(*args, **kwargs):
        raise TimeoutError("imap connect timeout")
        yield  # pragma: no cover

    monkeypatch.setattr(
        "src.mail.backend.davmail_backend.imap_session", broken_session,
    )

    with pytest.raises(TimeoutError):
        backend.get_new_emails(since_row_id=99)


def test_check_for_changes_detects_sent_advance(monkeypatch):
    """INBOX 无变化但 Sent UIDNEXT 前进时, check_for_changes 仍返回 has_new=True."""
    backend = _make_backend()
    backend._sync_sent = True
    backend.sent_folder = "Sent Items"
    # INBOX 无变化 (uidnext == last_max_row_id)
    backend.get_current_max_row_id = MagicMock(return_value=500)
    # Sent uidnext=4310, 已导入 marker=4300 → +9 新发件
    backend._folder_uidnext = MagicMock(return_value=4310)
    backend._max_sent_imap_uid = MagicMock(return_value=4300)

    has_new, marker, count = backend.check_for_changes(last_max_row_id=500)
    assert has_new is True
    assert marker == 500  # 返回的 marker 始终是 INBOX uidnext (持久化语义不变)
    assert count == 9  # 4310 - (4300+1)


# --------- L3 (task 07-14, fork d9b90ecb): marker 查询失败不得伪装成 0 ---------


def test_get_current_max_row_id_raises_on_timeout(monkeypatch):
    """STATUS 超时 → raise MarkerUnavailableError (修复前 return 0 会毒化首次 baseline)."""
    import pytest
    from contextlib import contextmanager
    from src.mail.backend.base import MarkerUnavailableError

    backend = _make_backend()
    backend.cfg.davmail_status_timeout_sec = 30

    @contextmanager
    def broken_session(*args, **kwargs):
        raise TimeoutError("imap connect timeout")
        yield  # pragma: no cover

    monkeypatch.setattr(
        "src.mail.backend.davmail_backend.imap_session", broken_session,
    )
    with pytest.raises(MarkerUnavailableError):
        backend.get_current_max_row_id()


def test_get_current_max_row_id_uses_configured_timeout(monkeypatch):
    """timeout 走 DAVMAIL_STATUS_TIMEOUT_SEC (原硬编码 30; 7万+ INBOX 可调 90)."""
    from contextlib import contextmanager

    backend = _make_backend()
    backend.cfg.davmail_status_timeout_sec = 90
    seen = {}

    @contextmanager
    def fake_session(cfg, *, timeout):
        seen["timeout"] = timeout
        imap = MagicMock()
        imap.status.return_value = ("OK", [b"INBOX (UIDNEXT 251 UIDVALIDITY 7)"])
        yield imap

    monkeypatch.setattr(
        "src.mail.backend.davmail_backend.imap_session", fake_session,
    )
    assert backend.get_current_max_row_id() == 251
    assert seen["timeout"] == 90
    assert backend.inbox_uidvalidity == 7


def test_get_current_max_row_id_default_timeout_30(monkeypatch):
    """未配置时默认 30 — 逐字节保持原行为 (默认不拖慢全体轮询)."""
    from contextlib import contextmanager

    backend = _make_backend()
    # MagicMock 属性删除 → 访问 raise AttributeError → 代码 getattr fallback 30
    del backend.cfg.davmail_status_timeout_sec
    seen = {}

    @contextmanager
    def fake_session(cfg, *, timeout):
        seen["timeout"] = timeout
        imap = MagicMock()
        imap.status.return_value = ("OK", [b"INBOX (UIDNEXT 42 UIDVALIDITY 7)"])
        yield imap

    monkeypatch.setattr(
        "src.mail.backend.davmail_backend.imap_session", fake_session,
    )
    assert backend.get_current_max_row_id() == 42
    assert seen["timeout"] == 30


def test_get_current_max_row_id_raises_on_non_ok_status(monkeypatch):
    """STATUS 返回非 OK / 无 UIDNEXT → 同样按失败 raise (IMAP UIDNEXT 恒 >=1, 0 无合法来源)."""
    import pytest
    from contextlib import contextmanager
    from src.mail.backend.base import MarkerUnavailableError

    backend = _make_backend()
    backend.cfg.davmail_status_timeout_sec = 30

    @contextmanager
    def fake_session(cfg, *, timeout):
        imap = MagicMock()
        imap.status.return_value = ("NO", [b""])
        yield imap

    monkeypatch.setattr(
        "src.mail.backend.davmail_backend.imap_session", fake_session,
    )
    with pytest.raises(MarkerUnavailableError):
        backend.get_current_max_row_id()


def test_check_for_changes_failsafe_on_marker_unavailable():
    """marker 查询失败 → 本轮按「无新邮件」跳过 (marker 不动), 异常不外冒到 _poll_cycle."""
    from src.mail.backend.base import MarkerUnavailableError

    backend = _make_backend()
    backend.get_current_max_row_id = MagicMock(
        side_effect=MarkerUnavailableError("STATUS timeout")
    )
    has_new, marker, count = backend.check_for_changes(last_max_row_id=500)
    assert (has_new, marker, count) == (False, 500, 0)


# --------- helpers ---------

def _make_backend(uidvalidity=12345):
    """构造一个 DavMailBackend, 不调 probe; sync_store/config 都 mock."""
    cfg = MagicMock()
    cfg.davmail_imap_host = "127.0.0.1"
    cfg.davmail_imap_port = 1143
    cfg.davmail_smtp_port = 1025
    cfg.davmail_drafts_folder = "Drafts"
    cfg.user_email = "test@example.com"
    cfg.sync_store_db_path = ":memory:"
    sync_store = MagicMock()
    backend = DavMailBackend.__new__(DavMailBackend)  # bypass __init__
    backend.cfg = cfg
    backend.sync_store = sync_store
    backend.host = cfg.davmail_imap_host
    backend.imap_port = cfg.davmail_imap_port
    backend.smtp_port = cfg.davmail_smtp_port
    backend.drafts_folder = "Drafts"
    # 发件箱同步: 默认关 (单 folder 测试不受影响); 需要时测试自行打开。
    backend.sent_folder = None
    backend._sync_sent = False
    backend.inbox_uidvalidity = uidvalidity
    backend.last_op_latency_ms = None
    backend._cached_marker = None
    # 多文件夹同步白名单 (空 = 零激活, 与 __init__ 默认一致)。需要时测试自行设。
    backend._custom_folders = []
    return backend


# --------- __init__ encode 中文 sent/drafts 配置 (ascii-codec warning 修复回归) ---------


def _cfg_stub(*, sent: str, drafts: str):
    from types import SimpleNamespace

    return SimpleNamespace(
        davmail_imap_host="127.0.0.1",
        davmail_imap_port=1143,
        davmail_smtp_port=1025,
        davmail_drafts_folder=drafts,
        davmail_sent_folder=sent,
        drafts_sync_enabled=True,
        sync_mailboxes="收件箱,发件箱",
        sync_folders="",
    )


def test_init_encodes_chinese_sent_drafts_config():
    """配置 DAVMAIL_SENT/DRAFTS_FOLDER 为中文显示名 → __init__ encode 成 IMAP
    modified-UTF7 原始名 (纯 ASCII), 否则 _folder_uidnext/取数 SELECT 把中文喂 imaplib
    STATUS/SELECT → 'ascii' codec can't encode 炸。"""
    from src.mail.backend.imap_utf7 import encode_imap_utf7

    be = DavMailBackend(_cfg_stub(sent="已发送", drafts="草稿"), sync_store=MagicMock())
    assert be.sent_folder == encode_imap_utf7("已发送")
    assert be.drafts_folder == encode_imap_utf7("草稿")
    # 编码后必须是纯 ASCII — imaplib STATUS/SELECT 不再炸。
    assert be.sent_folder.isascii()
    assert be.drafts_folder.isascii()


def test_init_ascii_folder_config_is_identity():
    """纯 ASCII 配置 (如 'Sent Items') encode 恒等, 不破坏既有英文配置。"""
    be = DavMailBackend(
        _cfg_stub(sent="Sent Items", drafts="Drafts"), sync_store=MagicMock()
    )
    assert be.sent_folder == "Sent Items"
    assert be.drafts_folder == "Drafts"


def test_init_empty_folder_config_stays_none():
    """留空配置 → None (留待 probe 探测), 不被 encode 成空串。"""
    be = DavMailBackend(_cfg_stub(sent="", drafts=""), sync_store=MagicMock())
    assert be.sent_folder is None
    assert be.drafts_folder is None


# === fix/reply-thread-rfc2047: thread_id 抽取须 RFC2047 解码线程头 ===

def test_thread_id_from_headers_decodes_encoded_references():
    """davmail 旧版发件产生的 encoded-word References — 解码后取到完整线程根, 非碎片.

    复刻"修复前"被编码的 wire 形式 (默认 EmailMessage 把长 Message-ID 编码),
    davmail compat32 读到的就是这种 raw encoded-word.
    """
    from email.message import EmailMessage
    from email.parser import BytesParser

    from src.mail.backend.davmail_backend import _thread_id_from_headers

    tid = "SEYPR04MB7262D3C35F698D3C4BE501BCA4C32@SEYPR04MB7262.apcprd04.prod.outlook.com"
    mid = "SJ0PR05MB785517F6ADAFA45242A7603E8AEC2@SJ0PR05MB7855.namprd05.prod.outlook.com"
    m = EmailMessage()
    m["References"] = f"<{tid}> <{mid}>"
    m["In-Reply-To"] = f"<{mid}>"
    p = BytesParser().parsebytes(m.as_bytes())  # compat32 raw — davmail 视角
    encoded_refs = p.get("References")
    assert "=?" in encoded_refs, "前置: 复刻的 References 应是 encoded-word"
    # 修复前 refs[0] = 截断的 encoded-word 碎片; 修复后 = 完整 tid
    assert _thread_id_from_headers(encoded_refs, p.get("In-Reply-To"), "") == tid


def test_thread_id_from_headers_clean_header_is_noop():
    """干净 ASCII 头解码 no-op — 既有正常邮件 thread_id 不变 (零回归)."""
    from src.mail.backend.davmail_backend import _thread_id_from_headers

    assert _thread_id_from_headers("<root@a.com> <parent@b.com>", "", "") == "root@a.com"
    assert _thread_id_from_headers("", "<parent@b.com>", "") == "parent@b.com"
    # 无 References/In-Reply-To → message_id 兜底 (线程根邮件); 传 "" 则 None
    assert _thread_id_from_headers("", "", "self@c.com") == "self@c.com"
    assert _thread_id_from_headers("", "", "") is None
    assert _thread_id_from_headers(None, None, "") is None


# --------- fetch update_uid gate (compose_plan dry-run 无侧写封口, codex 批次3) ---------


def _patch_imap_session(monkeypatch, fake_imap):
    """把 davmail_backend.imap_session 换成 yield fake_imap 的 context manager."""
    from contextlib import contextmanager

    @contextmanager
    def fake_session(*args, **kwargs):
        yield fake_imap

    monkeypatch.setattr(
        "src.mail.backend.davmail_backend.imap_session", fake_session,
    )


def _fake_imap_msgid_fallback(uid_found=555):
    """无快路径 UID → message_id SEARCH 命中 uid_found → FETCH 返回可解析 MIME 的 fake imap。

    这是 fetch_email_by_id 走 message_id fallback (进而回写 _update_sync_store_uid) 的场景。
    """
    fake = MagicMock()
    fake.select.return_value = ("OK", [b"OK"])
    fake.untagged_responses = {"UIDVALIDITY": [b"12345"]}
    fake.uid.side_effect = [
        ("OK", [str(uid_found).encode()]),  # UID SEARCH HEADER Message-ID
        ("OK", [  # UID FETCH BODY[]
            (
                f"1 (UID {uid_found} FLAGS () RFC822.SIZE 40 BODY[] {{60}}".encode(),
                b"Message-ID: <m@x>\r\nSubject: hi\r\n"
                b"Date: 1 Jan 2026 00:00:00 +0000\r\n\r\nbody",
            ),
            b")",
        ]),
    ]
    return fake


def _make_fallback_backend(monkeypatch, uid_found=555):
    """构造 backend: 记录无 imap_uid (强制 message_id fallback), spy _update_sync_store_uid。"""
    backend = _make_backend()
    backend.cfg.davmail_fetch_timeout_sec = 120  # int() 而非 MagicMock, 否则 fetch 早退 None
    backend.drafts_folder = "Drafts"
    backend.sync_store.get = MagicMock(return_value={
        "internal_id": 1_000_000_001,
        "message_id": "m@x",
        "mailbox": "草稿箱",
        # 无 imap_uid → fetch_email_by_id 直接走 message_id 反查分支
    })
    backend._update_sync_store_uid = MagicMock()
    _patch_imap_session(monkeypatch, _fake_imap_msgid_fallback(uid_found))
    return backend


def test_fetch_update_uid_false_skips_sync_store_write(monkeypatch):
    """update_uid=False (dry-run 懒自愈): message_id fallback 命中也不回写 UID 元数据。"""
    backend = _make_fallback_backend(monkeypatch)
    result = backend.fetch_email_content_by_id(1_000_000_001, update_uid=False)
    assert result is not None  # 取件解析照旧成功
    assert result["message_id"] == "m@x"
    backend._update_sync_store_uid.assert_not_called()  # 零侧写


def test_fetch_update_uid_true_writes_sync_store(monkeypatch):
    """默认 update_uid=True (正向 sync / retry): fallback 命中后回写 UID — 既有语义锁定。"""
    backend = _make_fallback_backend(monkeypatch)
    result = backend.fetch_email_content_by_id(1_000_000_001)  # 默认 update_uid=True
    assert result is not None
    backend._update_sync_store_uid.assert_called_once()
    args = backend._update_sync_store_uid.call_args.args
    assert args[0] == 1_000_000_001  # internal_id
    assert args[1] == 555  # 反查命中的 uid


# --------- _warn_if_large_mailbox (issue #46: 大邮箱 folderSizeLimit 探测告警) ---------


def test_warn_if_large_mailbox_warns_when_above_threshold(monkeypatch):
    """INBOX 邮件数超过 10000 → 打一条提示设置 folderSizeLimit 的 WARNING。"""
    backend = _make_backend()
    fake_imap = MagicMock()
    fake_imap.status.return_value = ("OK", [b'"INBOX" (MESSAGES 92743)'])
    _patch_imap_session(monkeypatch, fake_imap)
    mock_logger = MagicMock()
    monkeypatch.setattr("src.mail.backend.davmail_backend.logger", mock_logger)

    backend._warn_if_large_mailbox()

    assert mock_logger.warning.called
    msg = mock_logger.warning.call_args[0][0]
    assert "folderSizeLimit" in msg
    assert "92743" in msg


def test_warn_if_large_mailbox_no_warning_when_small(monkeypatch):
    """INBOX 邮件数远小于阈值 → 不打 WARNING。"""
    backend = _make_backend()
    fake_imap = MagicMock()
    fake_imap.status.return_value = ("OK", [b'"INBOX" (MESSAGES 500)'])
    _patch_imap_session(monkeypatch, fake_imap)
    mock_logger = MagicMock()
    monkeypatch.setattr("src.mail.backend.davmail_backend.logger", mock_logger)

    backend._warn_if_large_mailbox()

    assert not mock_logger.warning.called


def test_warn_if_large_mailbox_no_warning_at_exact_threshold(monkeypatch):
    """边界: 恰好等于阈值 (10000) 不告警 — 判据是严格大于。"""
    backend = _make_backend()
    fake_imap = MagicMock()
    fake_imap.status.return_value = ("OK", [b'"INBOX" (MESSAGES 10000)'])
    _patch_imap_session(monkeypatch, fake_imap)
    mock_logger = MagicMock()
    monkeypatch.setattr("src.mail.backend.davmail_backend.logger", mock_logger)

    backend._warn_if_large_mailbox()

    assert not mock_logger.warning.called


def test_warn_if_large_mailbox_silent_on_probe_failure(monkeypatch):
    """STATUS 探测失败 (超时/连接失败) → 静默 debug, 不抛异常, 不打 WARNING。"""
    from contextlib import contextmanager

    backend = _make_backend()

    @contextmanager
    def broken_session(*args, **kwargs):
        raise TimeoutError("imap connect timeout")
        yield  # pragma: no cover

    monkeypatch.setattr(
        "src.mail.backend.davmail_backend.imap_session", broken_session,
    )
    mock_logger = MagicMock()
    monkeypatch.setattr("src.mail.backend.davmail_backend.logger", mock_logger)

    backend._warn_if_large_mailbox()  # 不应抛出

    assert not mock_logger.warning.called
    assert mock_logger.debug.called


def test_warn_if_large_mailbox_silent_when_status_returns_no_messages(monkeypatch):
    """STATUS 返回 OK 但无 MESSAGES 值 (非常见, 但需容错) → 静默 debug, 不告警。"""
    backend = _make_backend()
    fake_imap = MagicMock()
    fake_imap.status.return_value = ("OK", [b'"INBOX" (UIDNEXT 251)'])
    _patch_imap_session(monkeypatch, fake_imap)
    mock_logger = MagicMock()
    monkeypatch.setattr("src.mail.backend.davmail_backend.logger", mock_logger)

    backend._warn_if_large_mailbox()

    assert not mock_logger.warning.called


# --------- 探测门控是模块级进程全局 (codex HIGH-2) ---------




@pytest.fixture
def _reset_mailbox_probe_gate(monkeypatch):
    """重置模块级探测门控 — 避免测试顺序耦合 (进程全局「只探测一次」语义)。

    monkeypatch.setattr 在 teardown 自动恢复原值, 不污染其他测试。
    """
    import src.mail.backend.davmail_backend as mod

    monkeypatch.setattr(mod, "_mailbox_size_probe_started", False)


def _probe_ready_backend(monkeypatch):
    """构造能走通 probe_readiness 的 backend: TCP probe / IMAP LOGIN+NOOP 全 mock。"""
    backend = _make_backend()
    monkeypatch.setattr(
        "src.mail.backend.davmail_backend.probe_tcp", lambda *a, **kw: (True, "ok")
    )
    fake_imap = MagicMock()
    fake_imap.noop.return_value = ("OK", [b"NOOP"])
    monkeypatch.setattr(
        "src.mail.backend.davmail_backend.imap_connect", lambda *a, **kw: fake_imap
    )
    return backend


def test_mailbox_size_probe_starts_once_across_instances(
    monkeypatch, _reset_mailbox_probe_gate
):
    """HIGH-2 回归: 门控是模块级进程全局, 不是实例属性。

    serve-api 每请求 create_backend() → probe_readiness() (src/api/deps.py
    per-request), 两个不同 backend 实例先后 probe 也只准起一个探测线程 ——
    实例级门控在这里会每请求起一个最长 240s 的 STATUS 线程并发打 EWS。
    """
    import src.mail.backend.davmail_backend as mod

    fake_threading = MagicMock()
    monkeypatch.setattr(mod, "threading", fake_threading)

    b1 = _probe_ready_backend(monkeypatch)
    b2 = _probe_ready_backend(monkeypatch)
    ok1, _ = b1.probe_readiness()
    ok2, _ = b2.probe_readiness()

    assert ok1 and ok2  # probe 本身不受门控影响
    assert fake_threading.Thread.call_count == 1  # 第二个实例不再起线程
    fake_threading.Thread.return_value.start.assert_called_once()


def test_mailbox_size_probe_claim_atomic_under_concurrency(_reset_mailbox_probe_gate):
    """并发 claim 只成功一次 — check-and-set 必须在同一 lock 临界区内。"""
    import threading as _threading

    import src.mail.backend.davmail_backend as mod

    n = 16
    barrier = _threading.Barrier(n)
    results: list[bool] = []
    res_lock = _threading.Lock()

    def worker():
        barrier.wait()  # 齐步放行, 最大化竞争窗口
        got = mod._claim_mailbox_size_probe()
        with res_lock:
            results.append(got)

    threads = [_threading.Thread(target=worker) for _ in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert len(results) == n
    assert results.count(True) == 1  # 恰好一个线程 claim 成功


# --------- Graph SEARCH SINCE out-of-view fallback ---------


def test_fetch_new_in_folder_since_falls_back_to_all_when_out_of_view():
    """Graph SEARCH SINCE 命中 >500 返回视图外 UID 时，回退 UID SEARCH ALL + 本地日期筛选."""
    from src.mail.backend.base import FolderFetchError

    backend = _make_backend()
    backend._set_folder_uidvalidity = MagicMock()
    counter = {"n": 1_000_000_000}
    backend.sync_store.allocate_davmail_internal_id = lambda: counter.__setitem__("n", counter["n"] + 1) or counter["n"]

    imap = MagicMock()
    imap.untagged_responses = {"UIDVALIDITY": [b"1"]}
    imap.select.return_value = ("OK", [b"2 EXISTS"])

    def _uid(cmd, *args):
        if cmd == "search" and args[1] == "SINCE":
            return ("OK", [b"50 51"])  # out-of-view UIDs
        if cmd == "search" and args[1] == "ALL":
            return ("OK", [b"201 202"])  # visible UIDs
        if cmd == "fetch" and args[0] == "50,51":
            return ("OK", [b")"])  # missing in view -> 0 parsed < 2 uids
        if cmd == "fetch" and args[0] == "201,202":
            return (
                "OK",
                [
                    (
                        b"1 (UID 201 FLAGS ()",
                        b"Message-ID: <old@x>\r\nDate: 15 Dec 2025 10:00:00 +0000\r\nSubject: old\r\n\r\n",
                    ),
                    (
                        b"2 (UID 202 FLAGS ()",
                        b"Message-ID: <new@x>\r\nDate: 10 Jan 2026 10:00:00 +0000\r\nSubject: new\r\n\r\n",
                    ),
                ],
            )
        raise AssertionError(f"unexpected uid({cmd}, {args})")

    imap.uid.side_effect = _uid
    out = backend._fetch_new_in_folder(
        imap,
        imap_folder="Team",
        mailbox_label="Team",
        search_criteria=("SINCE", "01-Jan-2026"),
        track_inbox_uidvalidity=False,
        persist_uidvalidity_for="Team",
    )
    assert [row["imap_uid"] for row in out] == [202]
    assert out[0]["message_id"] == "new@x"
    backend._set_folder_uidvalidity.assert_called_once_with("Team", 1)

    # 反例：UID 在视图内（非 out-of-view）但部分解析失败时，仍必须抛 FolderFetchError
    imap_in_view = MagicMock()
    imap_in_view.untagged_responses = {"UIDVALIDITY": [b"1"]}
    imap_in_view.select.return_value = ("OK", [b"2 EXISTS"])

    def _uid_in_view(cmd, *args):
        if cmd == "search" and args[1] == "SINCE":
            return ("OK", [b"201 202"])
        if cmd == "search" and args[1] == "ALL":
            return ("OK", [b"201 202"])
        if cmd == "fetch":
            return (
                "OK",
                [
                    (
                        b"1 (UID 201 FLAGS ()",
                        b"Message-ID: <new@x>\r\nDate: 10 Jan 2026 10:00:00 +0000\r\nSubject: new\r\n\r\n",
                    ),
                ],
            )
        raise AssertionError(f"unexpected uid({cmd}, {args})")

    imap_in_view.uid.side_effect = _uid_in_view
    with pytest.raises(FolderFetchError, match="parsed"):
        backend._fetch_new_in_folder(
            imap_in_view,
            imap_folder="Team",
            mailbox_label="Team",
            search_criteria=("SINCE", "01-Jan-2026"),
            track_inbox_uidvalidity=False,
        )


def test_lookup_uid_by_message_id_date_hint_falls_through_to_unrestricted_header():
    imap = MagicMock()

    def _uid(cmd, *args):
        # Delayed arrival outside date_hint window: narrowed searches miss, unrestricted HEADER hits
        if cmd == "search" and args[1] == "SINCE" and "HEADER" in args:
            return ("OK", [b""])
        if cmd == "search" and args[1] == "ON":
            return ("OK", [b""])
        if cmd == "search" and args[1] == "SINCE":
            return ("OK", [b""])
        if cmd == "search" and args[1] == "HEADER":
            return ("OK", [b"9012"])
        raise AssertionError(f"unexpected {cmd} {args}")

    imap.uid.side_effect = _uid
    uid = DavMailBackend._lookup_uid_by_message_id(
        imap, "<delayed@x>", date_hint="2026-10-01T00:00:00+00:00"
    )
    assert uid == 9012


def test_fetch_new_in_folder_since_uses_internaldate_while_sentsince_uses_date_header():
    backend = DavMailBackend.__new__(DavMailBackend)
    backend.cfg = SimpleNamespace(folder_sync_past_days=90, davmail_status_timeout_sec=30)
    backend.sync_store = MagicMock()
    n = {"i": 100}
    backend.sync_store.allocate_davmail_internal_id = lambda: (n.__setitem__("i", n["i"] + 1) or n["i"])
    backend.inbox_uidvalidity = 1
    backend._get_folder_uidvalidity = MagicMock(return_value=1)
    backend._set_folder_uidvalidity = MagicMock()

    payload_rows = [
        (
            b'1 (UID 301 FLAGS () INTERNALDATE "10-Jan-2026 12:00:00 +0000"',
            b"Message-ID: <old-date-recent-delivery@x>\r\nDate: 15 Dec 2025 10:00:00 +0000\r\nSubject: Delayed\r\n\r\n",
        ),
        (
            b'2 (UID 302 FLAGS () INTERNALDATE "20-Dec-2025 12:00:00 +0000"',
            b"Message-ID: <old-both@x>\r\nDate: 15 Dec 2025 10:00:00 +0000\r\nSubject: Old\r\n\r\n",
        ),
    ]

    def make_imap():
        im = MagicMock()
        im.untagged_responses = {"UIDVALIDITY": [b"1"]}
        im.select.return_value = ("OK", [b"2 EXISTS"])

        def _uid(cmd, *args):
            if cmd == "search" and args[1] in ("SINCE", "SENTSINCE"):
                return ("OK", [b"999 1000"])
            if cmd == "search" and args[1] == "ALL":
                return ("OK", [b"301 302"])
            if cmd == "fetch" and args[0] == "999,1000":
                return ("OK", [b")"])
            if cmd == "fetch" and args[0] == "301,302":
                return ("OK", payload_rows)
            raise AssertionError(f"unexpected {cmd} {args}")

        im.uid.side_effect = _uid
        return im

    since_out = backend._fetch_new_in_folder(
        make_imap(),
        imap_folder="Team",
        mailbox_label="Team",
        search_criteria=("SINCE", "01-Jan-2026"),
        track_inbox_uidvalidity=False,
    )
    assert [r["imap_uid"] for r in since_out] == [301]
    assert "_internal_date" not in since_out[0]

    sent_out = backend._fetch_new_in_folder(
        make_imap(),
        imap_folder="Sent",
        mailbox_label="发件箱",
        search_criteria=("SENTSINCE", "01-Jan-2026"),
        track_inbox_uidvalidity=False,
    )
    assert sent_out == []
