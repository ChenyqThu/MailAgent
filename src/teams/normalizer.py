"""Python raw-payload normalizer for Microsoft Teams (Contract 3, P1 #11-#16).

Consumes raw ``chatsvc`` message dicts passed verbatim from the Node bridge and
produces structured records for ``teams_store.db`` plus raw HTML/properties for
local replay.
"""

from __future__ import annotations

import html as html_lib
import json
import re
import urllib.parse
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from datetime import datetime, timezone
from html.parser import HTMLParser
from typing import Any, Mapping, Optional

from src.repository.attachment_store import AttachmentStore
from src.teams.constants import NON_FTS_KINDS, NORMALIZER_VERSION

_BLOCK_TAGS = frozenset(
    ("p", "div", "br", "li", "tr", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6", "td", "th")
)

_BLOCKQUOTE_RE = re.compile(
    r"<blockquote\b([^>]*)>(.*?)</blockquote>",
    re.IGNORECASE | re.DOTALL,
)
_ITEMTYPE_REPLY_RE = re.compile(r'itemtype\s*=\s*["\']http://schema\.skype\.com/Reply["\']', re.IGNORECASE)
_ITEMID_NUM_RE = re.compile(r'itemid\s*=\s*["\'](\d+)["\']', re.IGNORECASE)
_AMS_OBJECT_ID_RE = re.compile(r"/v1/objects/([^/?#]+)", re.IGNORECASE)
_AMS_HOST_SUFFIXES = (".asyncgw.teams.microsoft.com", ".asm.skype.com")
_TEAMS_STATIC_CDN_HOSTS = frozenset(("statics.teams.cdn.office.net",))
_CALL_TYPE_RE = re.compile(r'<partlist\b[^>]*\btype\s*=\s*["\']([^"\']+)["\']', re.IGNORECASE)
_CALL_DURATION_RE = re.compile(r"<duration>(\d+)</duration>", re.IGNORECASE)
_TIMESPAN_RE = re.compile(
    r"^(?:(\d+)\.)?(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d+))?$"
)


def normalize_mri(raw: Optional[str]) -> Optional[str]:
    """Normalize a Teams MRI (URL-form or bare) to bare lowercase MRI.

    Examples:
        ``"https://amer.ng.msg.teams.microsoft.com/v1/users/ME/contacts/8%3Aorgid%3AABC?client=web"``
        -> ``"8:orgid:abc"``
    """
    if not raw or not isinstance(raw, str):
        return None
    s = raw.strip()
    if not s:
        return None
    lower = s.lower()
    if lower.startswith("http://") or lower.startswith("https://"):
        parsed = urllib.parse.urlsplit(s)
        path = urllib.parse.unquote(parsed.path or "")
        marker = "/contacts/"
        idx = path.lower().find(marker)
        if idx >= 0:
            tail = path[idx + len(marker) :].strip("/")
            seg = tail.split("/", 1)[0] if tail else ""
        else:
            parts = [p for p in path.split("/") if p]
            seg = parts[-1] if parts else ""
        s = seg.strip()
    else:
        s = urllib.parse.unquote(s).strip()
    result = s.lower()
    return result or None


def canonical_conversation_id(raw_conv_id: Optional[str]) -> str:
    """Strip ``;messageid=...`` channel reply suffix from conversation IDs."""
    if not raw_conv_id:
        return ""
    s = str(raw_conv_id).strip()
    parts = re.split(r";messageid=", s, maxsplit=1, flags=re.IGNORECASE)
    return parts[0].strip()


def is_teams_virtual_stream(conversation_id: Optional[str]) -> bool:
    """Return True for Teams internal 48:* virtual aggregation streams (all 48:* except 48:notes)."""
    cid = canonical_conversation_id(conversation_id).lower()
    return cid.startswith("48:") and cid != "48:notes"


def parse_timestamp_ms(val: Any) -> Optional[int]:
    """Parse epoch ms (int/float/numeric str) or ISO 8601 timestamp into integer epoch ms."""
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        return int(val)
    s = str(val).strip()
    if not s:
        return None
    if re.fullmatch(r"-?\d+(?:\.\d+)?", s):
        return int(float(s))
    try:
        iso = s[:-1] + "+00:00" if s.endswith(("Z", "z")) else s
        dt = datetime.fromisoformat(iso)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(dt.timestamp() * 1000)
    except ValueError:
        return None


def parse_transcript_offset_ms(offset: str) -> int:
    """Parse .NET TimeSpan ``[d.]HH:MM:SS[.fffffff]`` into integer milliseconds (M0 S4)."""
    if not offset or not isinstance(offset, str):
        raise ValueError(f"Invalid transcript offset: {offset!r}")
    m = _TIMESPAN_RE.match(offset.strip())
    if not m:
        raise ValueError(f"Invalid transcript TimeSpan format: {offset!r}")
    days = int(m.group(1) or 0)
    hours = int(m.group(2))
    minutes = int(m.group(3))
    seconds = int(m.group(4))
    frac = m.group(5) or ""
    ms_frac = round(float("0." + frac) * 1000) if frac else 0
    return ((days * 24 + hours) * 3600 + minutes * 60 + seconds) * 1000 + ms_frac


def _parse_json_prop(val: Any) -> Any:
    if val is None:
        return None
    if isinstance(val, (list, dict)):
        return val
    if isinstance(val, str):
        s = val.strip()
        if not s:
            return None
        try:
            return json.loads(s)
        except (ValueError, TypeError):
            return None
    return None


@dataclass(frozen=True)
class NormalizedMention:
    ordinal: int
    mention_type: str
    target_mri: Optional[str]
    display_text: str


@dataclass(frozen=True)
class NormalizedAttachment:
    ordinal: int
    kind: str
    name: Optional[str]
    mime: Optional[str]
    size_bytes: Optional[int]
    remote_ref_json: str
    cache_state: str = "remote"


@dataclass(frozen=True)
class ActivityPointer:
    activity_type: Optional[str]
    activity_subtype: Optional[str]
    source_conversation_id: str
    source_message_id: int
    source_reply_chain_id: Optional[int]
    source_user_mri: Optional[str]
    message_preview: Optional[str]


@dataclass(frozen=True)
class NormalizedMessage:
    account_id: str
    conversation_id: str
    message_id: int
    version: int
    client_message_id: Optional[str]
    thread_root_id: Optional[int]
    kind: str
    message_type: str
    sender_mri: Optional[str]
    sender_name: Optional[str]
    is_from_me: int
    sent_at_ms: int
    edited_at_ms: Optional[int]
    deleted_at_ms: Optional[int]
    subject: Optional[str]
    importance: Optional[str]
    content_text: str
    quoted_message_id: Optional[int]
    quoted_preview: Optional[str]
    mentions_me: int
    has_attachments: int
    reactions_json: Optional[str]
    normalizer_version: int = NORMALIZER_VERSION


@dataclass(frozen=True)
class NormalizeResult:
    action: str  # "upsert" | "tombstone" | "activity_pointer"
    index_in_fts: bool
    message: Optional[NormalizedMessage] = None
    mentions: list[NormalizedMention] = field(default_factory=list)
    attachments: list[NormalizedAttachment] = field(default_factory=list)
    raw_record: Optional[tuple[Optional[str], Optional[str]]] = None
    pointer: Optional[ActivityPointer] = None
    referenced_mris: tuple[str, ...] = ()
    avatar_source_url: Optional[str] = None


def _parsed_https_hostname(raw_url: str) -> Optional[str]:
    s = (raw_url or "").strip()
    if not s:
        return None
    try:
        parsed = urllib.parse.urlparse(s)
    except ValueError:
        return None
    if parsed.scheme.lower() != "https" or parsed.username or parsed.password:
        return None
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    return host or None


def _is_allowed_ams_url(raw_url: str) -> bool:
    host = _parsed_https_hostname(raw_url)
    if not host:
        return False
    return any(
        host.endswith(suffix) and len(host) > len(suffix)
        for suffix in _AMS_HOST_SUFFIXES
    )


def _is_allowed_teams_static_cdn_url(raw_url: str) -> bool:
    host = _parsed_https_hostname(raw_url)
    return bool(host and host in _TEAMS_STATIC_CDN_HOSTS)


class _TeamsHtmlParser(HTMLParser):
    """Extract clean text, inline emojis, AMS images, and recording items from Teams HTML."""

    def __init__(self, *, collect_attachments: bool = True) -> None:
        super().__init__(convert_charrefs=True)
        self.collect_attachments = collect_attachments
        self._parts: list[str] = []
        self._just_closed_inline = False
        self.attachments: list[NormalizedAttachment] = []
        self._in_style_or_script = False

    def _append_space(self) -> None:
        if self._parts and not self._parts[-1].endswith((" ", "\n", "\t")):
            self._parts.append(" ")

    def handle_starttag(self, tag: str, attrs: list[tuple[str, Optional[str]]]) -> None:
        t = tag.lower()
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        if t in ("style", "script"):
            self._in_style_or_script = True
            return

        if t in _BLOCK_TAGS:
            self._append_space()
            self._just_closed_inline = False
        elif self._just_closed_inline:
            self._append_space()
            self._just_closed_inline = False

        itemtype = attr_map.get("itemtype", "").lower()

        if t in ("img", "emoji"):
            if "schema.skype.com/emoji" in itemtype or t == "emoji":
                alt = attr_map.get("alt") or attr_map.get("title") or ""
                if alt:
                    self._parts.append(alt)
                return
            src = attr_map.get("src", "").strip()
            if src and self.collect_attachments:
                if _is_allowed_teams_static_cdn_url(src):
                    alt = attr_map.get("alt") or attr_map.get("title") or ""
                    if alt:
                        self._parts.append(alt)
                    return
                if _is_allowed_ams_url(src):
                    m = _AMS_OBJECT_ID_RE.search(src)
                    ref: dict[str, Any] = {"authMode": "skypetoken", "url": src}
                    if m:
                        ref["objectId"] = m.group(1)
                    self.attachments.append(
                        NormalizedAttachment(
                            ordinal=len(self.attachments),
                            kind="image",
                            name=(attr_map.get("alt") or "").strip() or None,
                            mime=None,
                            size_bytes=None,
                            remote_ref_json=json.dumps(
                                ref, sort_keys=True, separators=(",", ":")
                            ),
                        )
                    )
                    self._append_space()
                    self._parts.append("[图片]")
                    self._append_space()
                    return
        elif t == "span" and "schema.skype.com/emoji" in itemtype:
            alt = attr_map.get("alt") or ""
            if alt:
                self._parts.append(alt)
        elif t == "item" and attr_map.get("type", "").lower() == "amstranscript":
            uri = attr_map.get("uri", "").strip()
            if uri and self.collect_attachments and _is_allowed_ams_url(uri):
                ref = {"authMode": "skypetoken", "url": uri}
                m = _AMS_OBJECT_ID_RE.search(uri)
                if m:
                    ref["objectId"] = m.group(1)
                self.attachments.append(
                    NormalizedAttachment(
                        ordinal=len(self.attachments),
                        kind="recording",
                        name="transcript",
                        mime="text/vtt",
                        size_bytes=None,
                        remote_ref_json=json.dumps(
                            ref, sort_keys=True, separators=(",", ":")
                        ),
                    )
                )

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, Optional[str]]]) -> None:
        self.handle_starttag(tag, attrs)

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in ("style", "script"):
            self._in_style_or_script = False
            return
        if t in _BLOCK_TAGS:
            self._append_space()
            self._just_closed_inline = False
        elif t not in ("img", "emoji", "item"):
            self._just_closed_inline = True

    def handle_data(self, data: str) -> None:
        if self._in_style_or_script or not data:
            return
        self._just_closed_inline = False
        self._parts.append(data)

    def get_text(self) -> str:
        raw = "".join(self._parts)
        return re.sub(r"\s+", " ", raw).strip()


def _html_to_text(raw_html: str) -> str:
    parser = _TeamsHtmlParser(collect_attachments=False)
    parser.feed(raw_html)
    parser.close()
    return parser.get_text()


def _extract_quoted_blockquote(content_html: str) -> tuple[Optional[int], Optional[str], str]:
    """Extract leading Reply blockquote -> (quoted_message_id, quoted_preview, remaining_html)."""
    for match in _BLOCKQUOTE_RE.finditer(content_html):
        attrs_str = match.group(1) or ""
        inner_html = match.group(2) or ""
        if _ITEMTYPE_REPLY_RE.search(attrs_str) or _ITEMID_NUM_RE.search(attrs_str):
            id_match = _ITEMID_NUM_RE.search(attrs_str)
            quoted_id = int(id_match.group(1)) if id_match else None
            preview = _html_to_text(inner_html)
            if len(preview) > 200:
                preview = preview[:197] + "..."
            remaining = content_html[: match.start()] + content_html[match.end() :]
            return quoted_id, (preview or None), remaining
    return None, None, content_html


def _parse_mentions(properties: dict[str, Any], self_mri: Optional[str]) -> tuple[list[NormalizedMention], int]:
    raw_mentions = _parse_json_prop(properties.get("mentions"))
    if not isinstance(raw_mentions, list):
        return [], 0

    mentions: list[NormalizedMention] = []
    mentions_me = 0
    for idx, entry in enumerate(raw_mentions):
        if not isinstance(entry, dict):
            continue
        mri_raw = str(entry.get("mri") or entry.get("targetMri") or "").strip()
        mtype_raw = str(entry.get("mentionType") or "").strip().lower()
        if mri_raw.lower().startswith("28:"):
            mention_type = "bot"
        elif mtype_raw == "tag":
            mention_type = "tag"
        elif mtype_raw == "everyone" or mri_raw.lower() == "everyone":
            mention_type = "everyone"
        elif mtype_raw == "team":
            mention_type = "team"
        elif mtype_raw == "channel":
            mention_type = "channel"
        else:
            mention_type = "person"

        if mention_type == "tag":
            target_mri: Optional[str] = mri_raw or None
        elif mention_type in ("everyone", "team", "channel"):
            target_mri = normalize_mri(mri_raw) or mention_type
        else:
            target_mri = normalize_mri(mri_raw)

        display_text = str(
            entry.get("displayName") or entry.get("displayText") or target_mri or ""
        ).strip()
        mentions.append(
            NormalizedMention(
                ordinal=len(mentions),
                mention_type=mention_type,
                target_mri=target_mri,
                display_text=display_text,
            )
        )
        if (target_mri and self_mri and target_mri == self_mri) or mention_type in (
            "everyone",
            "team",
            "channel",
        ):
            mentions_me = 1

    return mentions, mentions_me


def _parse_files_and_cards(
    properties: dict[str, Any], start_ordinal: int
) -> tuple[list[NormalizedAttachment], Optional[str]]:
    attachments: list[NormalizedAttachment] = []
    card_summary: Optional[str] = None

    raw_files = _parse_json_prop(properties.get("files"))
    if isinstance(raw_files, list):
        for f in raw_files:
            if not isinstance(f, dict):
                continue
            raw_name = str(f.get("fileName") or f.get("title") or f.get("name") or "")
            safe_name = AttachmentStore.sanitize_filename(raw_name)
            mime = str(f.get("fileType") or f.get("mimeType") or "").strip() or None
            size_val = f.get("size")
            size_bytes = int(size_val) if isinstance(size_val, (int, float)) and not isinstance(size_val, bool) else None
            ref = {
                k: f[k]
                for k in ("id", "itemid", "fileName", "fileType", "objectUrl", "sharepointIds", "siteUrl", "driveId", "fileUrl")
                if k in f
            }
            if not ref:
                ref = dict(f)
            attachments.append(
                NormalizedAttachment(
                    ordinal=start_ordinal + len(attachments),
                    kind="file",
                    name=safe_name,
                    mime=mime,
                    size_bytes=size_bytes,
                    remote_ref_json=json.dumps(ref, sort_keys=True, separators=(",", ":")),
                )
            )

    raw_cards = _parse_json_prop(properties.get("cards"))
    if isinstance(raw_cards, list):
        for c in raw_cards:
            if not isinstance(c, dict):
                continue
            content_obj = c.get("content") if isinstance(c.get("content"), dict) else c
            title = (
                content_obj.get("title")
                or content_obj.get("subtitle")
                or content_obj.get("text")
                or c.get("summary")
            )
            title_str = str(title).strip() if title else None
            if not card_summary and title_str:
                card_summary = title_str
            attachments.append(
                NormalizedAttachment(
                    ordinal=start_ordinal + len(attachments),
                    kind="card",
                    name=title_str,
                    mime="application/vnd.microsoft.card.adaptive",
                    size_bytes=None,
                    remote_ref_json=json.dumps(c, sort_keys=True, separators=(",", ":")),
                )
            )

    return attachments, card_summary


_CALL_MEDIA_TYPES = frozenset(
    ("Event/Call", "RichText/Media_CallRecording", "RichText/Media_CallTranscript")
)


def _xml_parse_lenient(raw: str) -> Optional[ET.Element]:
    s = (raw or "").strip()
    if not s.startswith("<"):
        return None
    try:
        return ET.fromstring(s)
    except ET.ParseError:
        try:
            return ET.fromstring(f"<root>{s}</root>")
        except ET.ParseError:
            return None


def _format_duration_suffix(duration_sec: Optional[int]) -> str:
    if duration_sec is None:
        return ""
    if duration_sec >= 60:
        mins = duration_sec // 60 if duration_sec % 60 == 0 else round(duration_sec / 60)
        return f" ({mins}分钟)"
    return f" ({duration_sec}秒)"


def parse_call_or_media_event(
    message_type: str,
    content_html: str,
    name_lookup: Optional[Mapping[str, str]] = None,
) -> tuple[str, list[str]]:
    """Format call, recording, and transcript events into clean text without raw MRIs."""
    raw = (content_html or "").strip()
    if message_type == "RichText/Media_CallTranscript":
        return "会议逐字稿已生成", []

    if message_type == "RichText/Media_CallRecording":
        root = _xml_parse_lenient(raw)
        title: Optional[str] = None
        base = "会议录制已生成"
        if root is not None:
            for elem in root.iter():
                tag_l = elem.tag.lower()
                if tag_l == "title" and not title:
                    txt = html_lib.unescape("".join(elem.itertext())).strip()
                    title = _clean_human_name(re.sub(r"\s+", " ", txt))
                elif tag_l == "recordingstatus":
                    status_val = str(elem.attrib.get("status") or "").strip().lower()
                    if status_val == "initial":
                        base = "会议录制已开始"
                elif tag_l == "sessionendreason":
                    reason_val = str(elem.attrib.get("value") or "").strip().lower()
                    if reason_val == "sessionstillongoing":
                        base = "会议录制已开始"
        return (f"{base} · {title}" if title else base), []

    referenced_mris: list[str] = []
    seen_ref: set[str] = set()
    root = _xml_parse_lenient(raw)
    if root is not None:
        has_ended = False
        has_started = False
        has_missed = False
        has_meeting_details = False
        partlist_type = ""
        partlist_count = 0
        part_names: list[str] = []
        part_total = 0
        max_duration_sec: Optional[int] = None

        for elem in root.iter():
            tag_l = elem.tag.lower()
            if tag_l == "ended":
                has_ended = True
            elif tag_l == "started":
                has_started = True
            elif tag_l == "missed":
                has_missed = True
            elif tag_l == "meetingdetails":
                has_meeting_details = True
            elif tag_l == "partlist":
                partlist_type = str(elem.attrib.get("type") or "").strip().lower()
                cnt_raw = str(elem.attrib.get("count") or "").strip()
                if cnt_raw.isdigit():
                    partlist_count = int(cnt_raw)
            elif tag_l == "part":
                part_total += 1
                mri_raw = elem.attrib.get("identity") or _xml_child_text(elem, "name")
                norm_mri = normalize_mri(mri_raw)
                if norm_mri and not norm_mri.startswith(("19:", "48:")) and norm_mri not in seen_ref:
                    seen_ref.add(norm_mri)
                    referenced_mris.append(norm_mri)
                friendly = _xml_child_text(elem, "displayName") or _xml_child_text(elem, "friendlyName")
                label, _ = _label_for_mri(norm_mri or mri_raw, friendly, name_lookup)
                if label and label not in part_names:
                    part_names.append(label)
                dur_txt = _xml_child_text(elem, "duration")
                if dur_txt and dur_txt.isdigit():
                    dur_val = int(dur_txt)
                    if max_duration_sec is None or dur_val > max_duration_sec:
                        max_duration_sec = dur_val

        call_state = ""
        if has_ended or partlist_type == "ended":
            call_state = "ended"
        elif has_missed or partlist_type == "missed":
            call_state = "missed"
        elif has_started or partlist_type == "started":
            call_state = "started"
        elif has_meeting_details:
            call_state = "meeting_started"

        if call_state == "ended":
            base = f"通话已结束{_format_duration_suffix(max_duration_sec)}"
            total_parts = max(partlist_count, part_total, len(part_names))
            names_str = _format_name_list(part_names, total_parts)
            return (f"{base} · {names_str}" if names_str else base), referenced_mris
        if call_state == "meeting_started":
            return "会议已开始", referenced_mris
        if call_state == "started":
            return "通话已开始", referenced_mris
        if call_state == "missed":
            return "未接来电", referenced_mris

    scrubbed = re.sub(
        r"<(?:name|iCalUid|callId|originator|originatorParticipant|threadId)>.*?</(?:name|iCalUid|callId|originator|originatorParticipant|threadId)>",
        "",
        raw,
        flags=re.IGNORECASE | re.DOTALL,
    )
    plain = _html_to_text(scrubbed)
    plain = _RAW_MRI_RE.sub("", plain)
    plain = _EPOCH_13_RE.sub("", plain)
    plain = re.sub(r"\s+", " ", plain).strip()
    return (plain or "通话事件"), referenced_mris


def _format_call_event(content_html: str) -> str:
    text, _ = parse_call_or_media_event("Event/Call", content_html, None)
    return text


_RAW_MRI_RE = re.compile(r"(?:^|\b)(?:8:orgid:|8:teamsvisitor:|28:|19:)[^\s<>\"]+", re.IGNORECASE)
_EPOCH_13_RE = re.compile(r"\b1[6-9]\d{11,12}\b")


def _clean_human_name(candidate: Optional[str]) -> Optional[str]:
    if not candidate or not isinstance(candidate, str):
        return None
    s = html_lib.unescape(candidate).strip()
    if not s:
        return None
    lower = s.lower()
    if lower.startswith(("8:orgid:", "8:teamsvisitor:", "8:live:", "28:", "19:", "48:")):
        return None
    if re.fullmatch(r"[0-9a-f-]{32,36}", lower):
        return None
    return s


def _label_for_mri(
    raw_mri: Optional[str],
    fallback_friendly: Optional[str],
    name_lookup: Optional[Mapping[str, str]],
) -> tuple[Optional[str], Optional[str]]:
    norm = normalize_mri(raw_mri)
    if norm and name_lookup:
        hit = _clean_human_name(name_lookup.get(norm))
        if hit:
            return hit, norm
    friendly = _clean_human_name(fallback_friendly)
    if friendly:
        return friendly, norm
    return None, norm


def _format_name_list(names: list[str], total_count: int) -> Optional[str]:
    if not names:
        return None
    if len(names) <= 3:
        extra = total_count - len(names)
        if extra > 0:
            return f"{'、'.join(names)} 等 {total_count} 人"
        return "、".join(names)
    return f"{'、'.join(names[:3])} 等 {max(total_count, len(names))} 人"


def _strip_picture_value(raw_val: str) -> Optional[str]:
    val = html_lib.unescape(raw_val or "").strip()
    if val.upper().startswith("URL@"):
        val = val[4:].strip()
    if val.lower().startswith("https://"):
        return val
    return None


def _xml_child_text(root: ET.Element, tag_name: str) -> Optional[str]:
    target_lower = tag_name.lower()
    for child in root:
        if child.tag.lower() == target_lower:
            txt = "".join(child.itertext()).strip()
            return html_lib.unescape(txt) if txt else None
    return None


def parse_system_event(
    message_type: str,
    content_html: str,
    name_lookup: Optional[Mapping[str, str]] = None,
) -> tuple[str, list[str], Optional[str]]:
    """Parse structured Teams ThreadActivity XML/JSON into clean Chinese text.

    Returns ``(formatted_text, referenced_mris, picture_url)`` and never leaks raw
    ``eventtime`` integers, ``rosterVersion`` tokens, or ``8:orgid:...`` GUIDs.
    """
    raw = (content_html or "").strip()
    referenced_mris: list[str] = []
    seen_ref: set[str] = set()

    def _track_mri(raw_mri: Optional[str]) -> Optional[str]:
        norm = normalize_mri(raw_mri)
        if norm and not norm.startswith(("19:", "48:")):
            if norm not in seen_ref:
                seen_ref.add(norm)
                referenced_mris.append(norm)
            return norm
        return None

    # JSON-encoded system events (MemberJoined, MemberLeft, PinnedItemsUpdate)
    if raw.startswith("{"):
        try:
            data = json.loads(raw)
        except (ValueError, TypeError):
            data = None
        if isinstance(data, dict):
            initiator_name, _ = _label_for_mri(data.get("initiator"), None, name_lookup)
            _track_mri(data.get("initiator"))

            if message_type in ("ThreadActivity/MemberJoined", "ThreadActivity/MemberLeft"):
                is_join = message_type == "ThreadActivity/MemberJoined"
                verb = "加入会议" if is_join else "离开会议"
                raw_members = data.get("members") if isinstance(data.get("members"), list) else []
                resolved_names: list[str] = []
                total_members = 0
                for entry in raw_members:
                    if not isinstance(entry, dict):
                        continue
                    total_members += 1
                    m_id = entry.get("id") or entry.get("mri")
                    _track_mri(m_id)
                    label, _ = _label_for_mri(m_id, entry.get("friendlyname") or entry.get("friendlyName"), name_lookup)
                    if label and label not in resolved_names:
                        resolved_names.append(label)
                names_str = _format_name_list(resolved_names, total_members)
                if names_str:
                    return f"{names_str} {verb}", referenced_mris, None
                if total_members > 0:
                    return f"{total_members} 位成员{verb}", referenced_mris, None
                return ("成员加入会议" if is_join else "成员离开会议"), referenced_mris, None

            if message_type == "ThreadActivity/PinnedItemsUpdate":
                _track_mri(data.get("userId"))
                actor, _ = _label_for_mri(data.get("userId"), None, name_lookup)
                op = str(data.get("operation") or "").strip().lower()
                action_phrase = "取消置顶了一条消息" if op == "unpinned" else "置顶了一条消息"
                text = f"{actor} {action_phrase}" if actor else f"已{action_phrase}"
                return text, referenced_mris, None

            return (f"{initiator_name} 更新了会话状态" if initiator_name else message_type), referenced_mris, None

    # XML-encoded system events
    root: Optional[ET.Element] = None
    if raw.startswith("<"):
        try:
            root = ET.fromstring(raw)
        except ET.ParseError:
            try:
                root = ET.fromstring(f"<root>{raw}</root>")
            except ET.ParseError:
                root = None

    if root is not None:
        initiator_raw = _xml_child_text(root, "initiator")
        _track_mri(initiator_raw)
        actor, actor_norm = _label_for_mri(initiator_raw, None, name_lookup)

        if message_type == "ThreadActivity/TopicUpdate":
            topic_val = _xml_child_text(root, "value")
            if topic_val:
                text = (
                    f"{actor} 将会话主题更新为「{topic_val}」"
                    if actor
                    else f"会话主题已更新为「{topic_val}」"
                )
            else:
                text = f"{actor} 清除了会话主题" if actor else "会话主题已清除"
            return text, referenced_mris, None

        if message_type in ("ThreadActivity/AddMember", "ThreadActivity/DeleteMember"):
            is_add = message_type == "ThreadActivity/AddMember"
            target_mris: list[str] = []
            seen_targets: set[str] = set()
            friendly_by_mri: dict[str, str] = {}
            for child in root:
                tag_l = child.tag.lower()
                if tag_l == "target":
                    txt = "".join(child.itertext()).strip()
                    norm_t = _track_mri(txt)
                    if norm_t and norm_t not in seen_targets:
                        seen_targets.add(norm_t)
                        target_mris.append(norm_t)
                elif tag_l == "detailedtargetinfo":
                    t_id = _xml_child_text(child, "id")
                    t_name = _xml_child_text(child, "friendlyname") or _xml_child_text(child, "displayname")
                    norm_t = _track_mri(t_id)
                    if norm_t:
                        if norm_t not in seen_targets:
                            seen_targets.add(norm_t)
                            target_mris.append(norm_t)
                        if t_name:
                            friendly_by_mri[norm_t] = t_name

            non_actor_targets = [m for m in target_mris if not actor_norm or m != actor_norm]
            effective_targets = non_actor_targets if (is_add and non_actor_targets) else target_mris
            target_names: list[str] = []
            for m in effective_targets:
                lbl, _ = _label_for_mri(m, friendly_by_mri.get(m), name_lookup)
                if lbl and lbl not in target_names:
                    target_names.append(lbl)
            targets_str = _format_name_list(target_names, len(effective_targets))

            if is_add:
                if actor and targets_str:
                    return f"{actor} 邀请 {targets_str} 加入会话", referenced_mris, None
                if targets_str:
                    return f"{targets_str} 加入会话", referenced_mris, None
                if len(effective_targets) > 0:
                    return f"{len(effective_targets)} 位成员加入会话", referenced_mris, None
                return "成员加入会话", referenced_mris, None

            # DeleteMember
            if actor and actor_norm and target_mris == [actor_norm]:
                return f"{actor} 离开会话", referenced_mris, None
            if actor and targets_str and non_actor_targets:
                return f"{actor} 将 {targets_str} 移出会话", referenced_mris, None
            if targets_str:
                return f"{targets_str} 离开会话", referenced_mris, None
            if len(target_mris) > 0:
                return f"{len(target_mris)} 位成员离开会话", referenced_mris, None
            return "成员离开会话", referenced_mris, None

        if message_type == "ThreadActivity/PictureUpdate":
            val_raw = _xml_child_text(root, "value") or ""
            pic_url = _strip_picture_value(val_raw)
            text = f"{actor} 更新了会话头像" if actor else "会话头像已更新"
            return text, referenced_mris, pic_url

        if message_type == "ThreadActivity/MeetingPolicyUpdated":
            policy_val = (_xml_child_text(root, "value") or "").strip()
            if policy_val == "ChatEnabled":
                return "会议聊天已开启", referenced_mris, None
            if policy_val == "ChatDisabled":
                return "会议聊天已关闭", referenced_mris, None
            return "会议聊天设置已更新", referenced_mris, None

        if message_type == "ThreadActivity/AddCustomApp":
            app_name = (
                _xml_child_text(root, "targetName")
                or _xml_child_text(root, "DeprecatedTargetName")
                or ""
            ).strip()
            if actor and app_name:
                return f"{actor} 添加了应用「{app_name}」", referenced_mris, None
            if app_name:
                return f"已添加应用「{app_name}」", referenced_mris, None
            return (f"{actor} 添加了应用" if actor else "已添加应用"), referenced_mris, None

        if message_type == "ThreadActivity/FileAdd":
            return (f"{actor} 共享了协作文档" if actor else "已共享协作文档"), referenced_mris, None

    # Safe fallback: strip raw XML noise / MRIs / 13-digit epochs
    scrubbed = re.sub(r"<(?:eventtime|initiator|rosterVersion)>.*?</(?:eventtime|initiator|rosterVersion)>", "", raw, flags=re.IGNORECASE | re.DOTALL)
    plain = _html_to_text(scrubbed)
    plain = _RAW_MRI_RE.sub("", plain)
    plain = _EPOCH_13_RE.sub("", plain)
    plain = re.sub(r"\s+", " ", plain).strip()
    if message_type == "ThreadActivity/TopicUpdate":
        return (f"会话主题已更新为「{plain}」" if plain else "会话主题已更新"), referenced_mris, None
    if message_type == "ThreadActivity/AddMember":
        return "成员加入会话", referenced_mris, None
    if message_type == "ThreadActivity/DeleteMember":
        return "成员离开会话", referenced_mris, None
    return (plain or message_type), referenced_mris, None


def _format_system_event(message_type: str, content_html: str) -> str:
    text, _, _ = parse_system_event(message_type, content_html, None)
    return text


def _classify_kind(
    message_type: str,
    sender_mri: Optional[str],
    *,
    has_cards: bool,
    has_text: bool,
) -> str:
    if message_type in _CALL_MEDIA_TYPES:
        return "call"
    if (
        message_type.startswith("ThreadActivity/")
        or message_type.startswith("Control/")
        or message_type.startswith("Event/")
        or message_type == "RichText/Contacts"
    ):
        return "system"
    if message_type == "RichText/Media_Card" or (has_cards and not has_text):
        return "card"
    if sender_mri and sender_mri.startswith("28:"):
        return "bot"
    return "user"


def _parse_reactions_json(properties: dict[str, Any]) -> Optional[str]:
    emotions = _parse_json_prop(properties.get("emotions"))
    if not emotions:
        return None
    if isinstance(emotions, list) and len(emotions) == 0:
        return None
    return json.dumps(emotions, ensure_ascii=False, separators=(",", ":"))


def normalize_message(
    raw_msg: dict[str, Any],
    *,
    conversation_id: Optional[str] = None,
    account_id: str,
    self_mri: str,
    name_lookup: Optional[Mapping[str, str]] = None,
) -> NormalizeResult:
    """Normalize a raw ``chatsvc`` message payload per Contract 3."""
    conv_id = canonical_conversation_id(
        conversation_id or raw_msg.get("conversationid") or raw_msg.get("conversationId")
    )
    properties = raw_msg.get("properties")
    if not isinstance(properties, dict):
        properties = _parse_json_prop(properties) or {}

    # 1. Activity Feed pointer resolution (48:notifications / 48:mentions / etc., M0 S2)
    if is_teams_virtual_stream(conv_id) and isinstance(properties.get("activity"), dict):
        act = properties["activity"]
        src_conv = canonical_conversation_id(act.get("sourceThreadId"))
        src_msg_raw = act.get("sourceMessageId")
        src_reply_raw = act.get("sourceReplyChainId")
        src_msg_id = int(src_msg_raw) if str(src_msg_raw or "").strip().isdigit() else 0
        src_reply_id = (
            int(src_reply_raw) if str(src_reply_raw or "").strip().isdigit() else None
        )
        pointer = ActivityPointer(
            activity_type=act.get("activityType"),
            activity_subtype=act.get("activitySubtype"),
            source_conversation_id=src_conv,
            source_message_id=src_msg_id,
            source_reply_chain_id=src_reply_id,
            source_user_mri=normalize_mri(act.get("sourceUserId")),
            message_preview=act.get("messagePreview"),
        )
        return NormalizeResult(
            action="activity_pointer",
            index_in_fts=False,
            pointer=pointer,
        )

    # 2. IDs, timestamps & version
    raw_id = raw_msg.get("id")
    message_id = int(raw_id)
    version_raw = raw_msg.get("version")
    version = int(version_raw) if version_raw is not None and str(version_raw).strip() else message_id

    sent_at_ms = (
        parse_timestamp_ms(raw_msg.get("originalarrivaltime"))
        or parse_timestamp_ms(raw_msg.get("composetime"))
        or message_id
    )
    edited_at_ms = parse_timestamp_ms(properties.get("edittime"))

    deleted_at_ms = parse_timestamp_ms(properties.get("deletetime"))
    if deleted_at_ms is None and str(properties.get("systemdelete", "")).lower() in ("true", "1"):
        deleted_at_ms = sent_at_ms

    root_raw = raw_msg.get("rootMessageId")
    thread_root_id: Optional[int] = None
    if root_raw is not None and str(root_raw).strip().isdigit():
        parsed_root = int(root_raw)
        if parsed_root != message_id:
            thread_root_id = parsed_root

    # 3. MRI & is_from_me recomputation at ingestion boundary
    sender_mri = normalize_mri(raw_msg.get("from"))
    normalized_self = normalize_mri(self_mri)
    is_from_me = 1 if (sender_mri and normalized_self and sender_mri == normalized_self) else 0
    sender_name_raw = raw_msg.get("imdisplayname")
    sender_name = _clean_human_name(str(sender_name_raw)) if sender_name_raw else None
    if sender_name is None and sender_mri and name_lookup:
        sender_name = _clean_human_name(name_lookup.get(sender_mri))
    client_msg_raw = raw_msg.get("clientmessageid")
    client_message_id = str(client_msg_raw).strip() if client_msg_raw else None
    message_type = str(raw_msg.get("messagetype") or "Text")

    # 4. Tombstone short-circuit (Owner Decision D4, M0 S2)
    if deleted_at_ms is not None:
        tombstone_msg = NormalizedMessage(
            account_id=account_id,
            conversation_id=conv_id,
            message_id=message_id,
            version=version,
            client_message_id=client_message_id,
            thread_root_id=thread_root_id,
            kind="user",
            message_type=message_type,
            sender_mri=sender_mri,
            sender_name=sender_name,
            is_from_me=is_from_me,
            sent_at_ms=sent_at_ms,
            edited_at_ms=edited_at_ms,
            deleted_at_ms=deleted_at_ms,
            subject=None,
            importance=None,
            content_text="",
            quoted_message_id=None,
            quoted_preview=None,
            mentions_me=0,
            has_attachments=0,
            reactions_json=None,
        )
        return NormalizeResult(
            action="tombstone",
            index_in_fts=False,
            message=tombstone_msg,
            mentions=[],
            attachments=[],
            raw_record=None,
        )

    content_raw = raw_msg.get("content")
    content_html = str(content_raw) if content_raw is not None else ""
    subject_raw = properties.get("subject") or raw_msg.get("subject")
    subject = str(subject_raw).strip() if subject_raw else None
    importance_raw = properties.get("importance") or raw_msg.get("importance")
    importance = str(importance_raw).strip() if importance_raw else None
    reactions_json = _parse_reactions_json(properties)

    # 5. System / call messages (Non-FTS)
    if message_type in _CALL_MEDIA_TYPES or (
        message_type.startswith(("ThreadActivity/", "Control/", "Event/"))
        or message_type == "RichText/Contacts"
    ):
        kind = _classify_kind(message_type, sender_mri, has_cards=False, has_text=False)
        if kind == "call":
            summary, ref_mris = parse_call_or_media_event(
                message_type, content_html, name_lookup=name_lookup
            )
            pic_url: Optional[str] = None
        else:
            summary, ref_mris, pic_url = parse_system_event(
                message_type, content_html, name_lookup=name_lookup
            )
        sys_msg = NormalizedMessage(
            account_id=account_id,
            conversation_id=conv_id,
            message_id=message_id,
            version=version,
            client_message_id=client_message_id,
            thread_root_id=thread_root_id,
            kind=kind,
            message_type=message_type,
            sender_mri=sender_mri,
            sender_name=sender_name,
            is_from_me=is_from_me,
            sent_at_ms=sent_at_ms,
            edited_at_ms=edited_at_ms,
            deleted_at_ms=None,
            subject=subject,
            importance=importance,
            content_text=summary,
            quoted_message_id=None,
            quoted_preview=None,
            mentions_me=0,
            has_attachments=0,
            reactions_json=reactions_json,
        )
        raw_props_json = json.dumps(properties, ensure_ascii=False, separators=(",", ":"))
        return NormalizeResult(
            action="upsert",
            index_in_fts=kind not in NON_FTS_KINDS,
            message=sys_msg,
            mentions=[],
            attachments=[],
            raw_record=(content_html, raw_props_json),
            referenced_mris=tuple(ref_mris),
            avatar_source_url=pic_url,
        )

    # 6. Quoted blockquote extraction (P1 #13)
    quoted_message_id, quoted_preview, working_html = _extract_quoted_blockquote(content_html)

    # 7. Mentions extraction (P1 #11)
    mentions, mentions_me = _parse_mentions(properties, normalized_self)

    # 8. HTML text + inline images/emoji extraction (P1 #12)
    if message_type == "Text" and "<" not in working_html:
        extracted_text = re.sub(r"\s+", " ", html_lib.unescape(working_html)).strip()
        inline_attachments: list[NormalizedAttachment] = []
    else:
        parser = _TeamsHtmlParser(collect_attachments=True)
        parser.feed(working_html)
        parser.close()
        extracted_text = parser.get_text()
        inline_attachments = parser.attachments

    # 9. SharePoint files & Adaptive Cards
    prop_attachments, card_summary = _parse_files_and_cards(
        properties, start_ordinal=len(inline_attachments)
    )
    attachments = [*inline_attachments, *prop_attachments]
    has_cards = any(a.kind == "card" for a in attachments)

    kind = _classify_kind(
        message_type,
        sender_mri,
        has_cards=has_cards,
        has_text=bool(extracted_text),
    )

    content_text = extracted_text
    if not content_text:
        if any(a.kind == "image" for a in attachments):
            content_text = "[图片]"
        else:
            file_atts = [a for a in attachments if a.kind == "file"]
            if file_atts:
                content_text = f"[文件: {file_atts[0].name or 'unnamed'}]"
            elif card_summary:
                content_text = card_summary

    msg = NormalizedMessage(
        account_id=account_id,
        conversation_id=conv_id,
        message_id=message_id,
        version=version,
        client_message_id=client_message_id,
        thread_root_id=thread_root_id,
        kind=kind,
        message_type=message_type,
        sender_mri=sender_mri,
        sender_name=sender_name,
        is_from_me=is_from_me,
        sent_at_ms=sent_at_ms,
        edited_at_ms=edited_at_ms,
        deleted_at_ms=None,
        subject=subject,
        importance=importance,
        content_text=content_text,
        quoted_message_id=quoted_message_id,
        quoted_preview=quoted_preview,
        mentions_me=mentions_me,
        has_attachments=1 if attachments else 0,
        reactions_json=reactions_json,
    )
    raw_props_json = json.dumps(properties, ensure_ascii=False, separators=(",", ":"))
    return NormalizeResult(
        action="upsert",
        index_in_fts=kind not in NON_FTS_KINDS,
        message=msg,
        mentions=mentions,
        attachments=attachments,
        raw_record=(content_html, raw_props_json),
    )
