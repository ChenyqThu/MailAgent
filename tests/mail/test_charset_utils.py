"""charset_utils — 声明 charset 与实际字节不符的超集解码（gb2312/GBK 乱码修复）.

复现场景: 简中版 Outlook/Exchange 声明 ``charset=gb2312``, 实际字节是 GBK/GB18030
(繁体字、智能标点 – 落在 GBK 扩展区). 旧逻辑 strict-subset decode +
``errors="replace"`` → U+FFFD + ASCII 残留 (``�f``=協 / ``�x``=謝 / ``�C``=–).
"""
import base64
import email
from email import policy

from src.mail.backend.davmail_backend import _decode_mime_header
from src.mail.charset_utils import (
    decode_mime_bytes,
    decode_text_part,
    normalize_charset,
)
from src.mail.reader import EmailReader

# 用户反馈截图的指纹文本（繁体在 GBK 扩展区, trail byte 落 ASCII 区）
TRAD = "昨日已完成618 APP 推播任務檢查，再麻煩協助審核，希望6/12下班前協助完成，謝謝。"


def _mime_bytes(body: str, charset_decl: str, encode_as: str, subtype: str = "html") -> bytes:
    return (
        f"Subject: t\r\nMIME-Version: 1.0\r\n"
        f"Content-Type: text/{subtype}; charset={charset_decl}\r\n"
        f"Content-Transfer-Encoding: base64\r\n\r\n"
    ).encode("ascii") + base64.encodebytes(body.encode(encode_as))


class TestNormalizeCharset:
    def test_missing_falls_back_utf8(self):
        assert normalize_charset(None) == "utf-8"
        assert normalize_charset("") == "utf-8"

    def test_gb_family_to_gb18030(self):
        for cs in ("gb2312", "GB2312", '"gb2312"', "gbk", "csgb2312", "euc-cn"):
            assert normalize_charset(cs) == "gb18030", cs

    def test_big5_to_hkscs(self):
        assert normalize_charset("big5") == "big5hkscs"
        assert normalize_charset("Big5") == "big5hkscs"

    def test_passthrough_unmapped(self):
        assert normalize_charset("utf-8") == "utf-8"
        assert normalize_charset("ISO-8859-1") == "iso-8859-1"


class TestDecodeMimeBytes:
    def test_gbk_bytes_declared_gb2312(self):
        """指纹 case: 旧逻辑乱码（回归基线），新逻辑还原."""
        raw = TRAD.encode("gb18030")
        old = raw.decode("gb2312", errors="replace")
        assert "�" in old  # 旧行为确实产出 U+FFFD
        assert decode_mime_bytes(raw, "gb2312") == TRAD

    def test_real_gb2312_bytes_unchanged(self):
        """超集解码对合法 gb2312 字节逐字节一致 — 零回归."""
        s = "纯简体内容，回复：测试。"
        raw = s.encode("gb2312")
        assert decode_mime_bytes(raw, "gb2312") == raw.decode("gb2312")

    def test_smart_dash_gbk(self):
        """纯英文 + Word 智能破折号 – 同样中招（本机库 Sales Lead �C 案例）."""
        s = "Sales Lead – ACT Project"
        raw = s.encode("gb18030")
        assert decode_mime_bytes(raw, "gb2312") == s

    def test_big5_bytes_declared_big5(self):
        s = "請協助審核，謝謝"
        raw = s.encode("big5")
        assert decode_mime_bytes(raw, "big5") == s

    def test_missing_charset_utf8(self):
        assert decode_mime_bytes(TRAD.encode("utf-8"), None) == TRAD

    def test_unknown_charset_falls_back_utf8(self):
        assert decode_mime_bytes(TRAD.encode("utf-8"), "x-no-such-charset") == TRAD

    def test_garbage_bytes_never_raise(self):
        out = decode_mime_bytes(b"\xff\xfe\x81", "gb2312")
        assert isinstance(out, str)


class TestDecodeTextPart:
    def test_gbk_declared_gb2312(self):
        msg = email.message_from_bytes(
            _mime_bytes(f"<html><body>{TRAD}</body></html>", "gb2312", "gb18030"),
            policy=policy.default,
        )
        assert "�" in msg.get_content()  # 旧路径（get_content）基线乱码
        assert TRAD in decode_text_part(msg)

    def test_utf8_same_as_get_content(self):
        msg = email.message_from_bytes(
            _mime_bytes("<p>hello 中文</p>", "utf-8", "utf-8"),
            policy=policy.default,
        )
        assert decode_text_part(msg) == msg.get_content()


class TestDecodeMimeHeader:
    def test_gbk_encoded_word_declared_gb2312(self):
        """本机库 1000004545 案例: 主题存成 raw =?gb2312?B?...?= 的根因."""
        original = "回复: 協助審核 – 測試"
        token = base64.b64encode(original.encode("gb18030")).decode("ascii")
        assert _decode_mime_header(f"=?gb2312?B?{token}?=") == original

    def test_plain_ascii_passthrough(self):
        assert _decode_mime_header("Re: hello") == "Re: hello"

    def test_valid_gb2312_encoded_word(self):
        original = "回复: 测试"
        token = base64.b64encode(original.encode("gb2312")).decode("ascii")
        assert _decode_mime_header(f"=?gb2312?B?{token}?=") == original

    def test_empty(self):
        assert _decode_mime_header(None) == ""
        assert _decode_mime_header("") == ""


class TestReaderEndToEnd:
    def test_parse_email_source_gbk_declared_gb2312(self):
        """davmail 主路径: source(str) → parse_email_source → Email.content 无乱码."""
        source = _mime_bytes(f"<html><body>{TRAD}</body></html>", "gb2312", "gb18030").decode("ascii")
        email_obj = EmailReader().parse_email_source(source=source, message_id="<t@charset>")
        assert email_obj is not None
        assert email_obj.content_type == "text/html"
        assert TRAD in email_obj.content
        assert "�" not in email_obj.content

    def test_parse_email_source_plaintext_gbk(self):
        source = _mime_bytes(TRAD, "gb2312", "gb18030", subtype="plain").decode("ascii")
        email_obj = EmailReader().parse_email_source(source=source, message_id="<t2@charset>")
        assert email_obj is not None
        assert TRAD in email_obj.content
        assert "�" not in email_obj.content


class TestEightBitMimeStringParsing:
    """1000031857 乱码回归: message_from_string + CTE=8bit 非 ASCII 不得退化为 raw-unicode-escape."""

    FINGERPRINT = (
        "OMADA INTEL · 竞品重大发布\n"
        "MikroTik全线涨价，Omada迎替代窗口\n"
        "ID: 1ykrj3t · r/mikrotik · Trigger at 2026-12-15 · 🟡 P2 级\n"
        "📢 核心舆情概要 EXECUTIVE BRIEF\n"
        "hAP ax³ 涨 57.58%"
    )

    @staticmethod
    def _raw_8bit_html_bytes(body_html: str) -> bytes:
        return (
            "Subject: [Omada Pulse P2 Alert] 1ykrj3t\r\n"
            "MIME-Version: 1.0\r\n"
            'Content-Type: text/html; charset="utf-8"\r\n'
            "Content-Transfer-Encoding: 8bit\r\n\r\n"
            f"{body_html}"
        ).encode("utf-8")

    def test_decode_text_part_8bit_utf8_from_string_and_bytes(self):
        raw = self._raw_8bit_html_bytes(f"<p>{self.FINGERPRINT}</p>")
        msg_str = email.message_from_string(raw.decode("utf-8"), policy=policy.default)
        msg_bytes = email.message_from_bytes(raw, policy=policy.default)

        for decoded in (decode_text_part(msg_str), decode_text_part(msg_bytes)):
            assert "竞品重大发布" in decoded
            assert "OMADA INTEL · 竞品重大发布" in decoded
            assert "📢 核心舆情概要 EXECUTIVE BRIEF" in decoded
            assert "🟡 P2 级" in decoded
            assert "hAP ax³ 涨 57.58%" in decoded
            assert "\\u7ade" not in decoded
            assert "\\U0001f4e2" not in decoded
            assert "\ufffd" not in decoded

    def test_decode_text_part_8bit_gb2312_declared_from_bytes_uses_gb18030(self):
        raw = (
            b'Content-Type: text/html; charset="gb2312"\r\n'
            b"Content-Transfer-Encoding: 8bit\r\n\r\n"
            + TRAD.encode("gb18030")
        )
        msg = email.message_from_bytes(raw, policy=policy.default)
        out = decode_text_part(msg)
        assert out == TRAD
        assert "\ufffd" not in out

    def test_decode_text_part_8bit_gb2312_declared_from_unicode_string_no_mojibake(self):
        """AppleScript source 等已解码 Unicode str 即使头声明 charset=gb2312 也不得二次误解码."""
        source = (
            'Content-Type: text/html; charset="gb2312"\r\n'
            "Content-Transfer-Encoding: 8bit\r\n\r\n"
            "<p>你好世界</p>"
        )
        msg = email.message_from_string(source, policy=policy.default)
        out = decode_text_part(msg)
        assert out == "<p>你好世界</p>"
        assert "浣犲ソ" not in out

    def test_decode_text_part_quoted_printable_with_raw_unicode_in_string(self):
        """QP 含未转义非 ASCII (’ / ►) 时保留字符且正确解 =3D."""
        source = (
            'Content-Type: text/html; charset="utf-8"\r\n'
            "Content-Transfer-Encoding: quoted-printable\r\n\r\n"
            '<a href="https://example.com?a=3D1">Enroll Now\xa0► Plan’s</a>'
        )
        msg = email.message_from_string(source, policy=policy.default)
        out = decode_text_part(msg)
        assert 'href="https://example.com?a=1"' in out
        assert "Enroll Now\xa0► Plan’s" in out
        assert "\\u25ba" not in out
        assert "\\u2019" not in out

    def test_decode_text_part_compat32_message_from_string(self):
        """compat32 (events/handlers.py 形态) 下 8bit UTF-8 同样不退化."""
        raw = self._raw_8bit_html_bytes(f"<p>{self.FINGERPRINT}</p>")
        msg = email.message_from_string(raw.decode("utf-8"))
        out = decode_text_part(msg)
        assert "📢 核心舆情概要 EXECUTIVE BRIEF" in out
        assert "hAP ax³ 涨 57.58%" in out
        assert "\\u7ade" not in out
        assert "\ufffd" not in out

    def test_parse_email_source_8bit_multipart_and_single_part(self):
        multipart_source = (
            "MIME-Version: 1.0\r\n"
            "Message-ID: <1000031857@example.com>\r\n"
            "Subject: [Omada Pulse P2 Alert] 1ykrj3t\r\n"
            "From: community_review.erd@tp-link.com.hk\r\n"
            "To: lucien.chen@omadanetworks.com\r\n"
            "Date: Tue, 15 Dec 2026 00:07:47 +0000\r\n"
            'Content-Type: multipart/alternative; boundary="ALT"\r\n\r\n'
            "--ALT\r\n"
            'Content-Type: text/plain; charset="utf-8"\r\n'
            "Content-Transfer-Encoding: 8bit\r\n\r\n"
            "请使用支持 HTML 的邮件客户端查看此邮件。\r\n"
            "--ALT\r\n"
            'Content-Type: text/html; charset="utf-8"\r\n'
            "Content-Transfer-Encoding: 8bit\r\n\r\n"
            f"<html><body><p>{self.FINGERPRINT}</p></body></html>\r\n"
            "--ALT--\r\n"
        )
        email_obj = EmailReader().parse_email_source(
            source=multipart_source, message_id="<1000031857@example.com>"
        )
        assert email_obj is not None
        assert email_obj.content_type == "text/html"
        assert "OMADA INTEL · 竞品重大发布" in email_obj.content
        assert "📢 核心舆情概要 EXECUTIVE BRIEF" in email_obj.content
        assert "🟡 P2 级" in email_obj.content
        assert "hAP ax³ 涨 57.58%" in email_obj.content
        assert "\\u7ade" not in email_obj.content
        assert "\\U0001f4e2" not in email_obj.content
        assert "\ufffd" not in email_obj.content

        single_plain_source = (
            "MIME-Version: 1.0\r\n"
            "Message-ID: <1000031857-plain@example.com>\r\n"
            "Subject: Plain 8bit\r\n"
            "From: sender@example.com\r\n"
            "To: me@example.com\r\n"
            'Content-Type: text/plain; charset="utf-8"\r\n'
            "Content-Transfer-Encoding: 8bit\r\n\r\n"
            f"{self.FINGERPRINT}\r\n"
        )
        plain_obj = EmailReader().parse_email_source(
            source=single_plain_source, message_id="<1000031857-plain@example.com>"
        )
        assert plain_obj is not None
        assert plain_obj.content_type == "text/plain"
        assert "OMADA INTEL · 竞品重大发布" in plain_obj.content
        assert "📢 核心舆情概要 EXECUTIVE BRIEF" in plain_obj.content
        assert "hAP ax³ 涨 57.58%" in plain_obj.content
        assert "\\u7ade" not in plain_obj.content
        assert "\ufffd" not in plain_obj.content
