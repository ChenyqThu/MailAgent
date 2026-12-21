"""命中片段：把纯文本切成「普通 / 命中」分段，邮件、附件、聊天、事项和文件共用。"""

from __future__ import annotations

import re
from typing import Any, Iterable, Optional

_LEAD_CHARS = 24
_SNIPPET_CHARS = 120
#: 清理 markdown 会缩短文本，所以从命中处多取一些原文。
_RAW_BEFORE = 160
_RAW_AFTER = 480
#: 命中全落在链接地址里时，最多往后试这么多处。
_MAX_TRIES = 20

_IMAGE_RE = re.compile(r"!\[([^\]\n]*)\]\([^)\n]*\)?")
_LINK_RE = re.compile(r"\[([^\]\n]*)\]\([^)\n]*\)?")
_URL_RE = re.compile(r"<?(?:https?://|cid:|mailto:)[^\s>)\]]*>?")
_TAG_RE = re.compile(r"</?[A-Za-z][^<>\n]{0,200}>")
_NOISE_RE = re.compile(r"[*`#|>~\\]+|_{2,}|-{3,}|={3,}")

Segment = dict[str, Any]


def clean_text(text: str) -> str:
    """去掉 markdown 标记、链接地址和多余空白。"""
    text = _IMAGE_RE.sub(r"\1", text)
    text = _LINK_RE.sub(r"\1", text)
    text = _URL_RE.sub(" ", text)
    text = _TAG_RE.sub(" ", text)
    return " ".join(_NOISE_RE.sub(" ", text).split())


class Highlighter:
    """按搜索词在文本里找命中。"""

    def __init__(self, words: Iterable[str]) -> None:
        cleaned = sorted({w.strip() for w in words if w.strip()}, key=len, reverse=True)
        self.words = cleaned
        self._literal = self._compile(
            r"\s+".join(re.escape(part) for part in word.split()) for word in cleaned
        )
        # 全文索引按词干匹配英文（release 能命中 releasing），字面找不到时退到词头。
        self._stem = self._compile(
            rf"\b{re.escape(word[: max(4, len(word) - 3)])}\w*"
            for word in cleaned
            if len(word) > 4 and word.isascii() and word.isalpha()
        )

    @staticmethod
    def _compile(parts: Iterable[str]) -> Optional[re.Pattern[str]]:
        joined = "|".join(parts)
        return re.compile(joined, re.IGNORECASE) if joined else None

    def pattern_for(self, text: str) -> Optional[re.Pattern[str]]:
        for pattern in (self._literal, self._stem):
            if pattern is not None and pattern.search(text):
                return pattern
        return None

    def hits_all(self, text: str) -> bool:
        """每个搜索词都在文本里出现。"""
        return bool(self.words) and all(
            Highlighter([word]).pattern_for(text) is not None for word in self.words
        )


def split_segments(text: str, pattern: Optional[re.Pattern[str]]) -> list[Segment]:
    """整段文本切成分段，不截断。"""
    if not text:
        return []
    segments: list[Segment] = []
    pos = 0
    for match in pattern.finditer(text) if pattern is not None else ():
        if match.start() > pos:
            segments.append({"t": text[pos : match.start()]})
        segments.append({"t": match.group(0), "hit": True})
        pos = match.end()
    if pos < len(text):
        segments.append({"t": text[pos:]})
    return _merge_adjacent(segments)


def highlight(text: str, highlighter: Highlighter) -> list[Segment]:
    return split_segments(text, highlighter.pattern_for(text))


def opening(text: Optional[str]) -> list[Segment]:
    """没有命中可展示时，取文本开头。"""
    cleaned = clean_text((text or "")[: _SNIPPET_CHARS * 6])
    if not cleaned:
        return []
    tail = "…" if len(cleaned) > _SNIPPET_CHARS else ""
    return [{"t": cleaned[:_SNIPPET_CHARS] + tail}]


def build_snippet(text: Optional[str], highlighter: Highlighter) -> list[Segment]:
    """第一处可读命中附近的一小段；没有命中时返回文本开头。"""
    if not text:
        return []
    pattern = highlighter.pattern_for(text)
    if pattern is None:
        return opening(text)
    for tries, match in enumerate(pattern.finditer(text)):
        if tries >= _MAX_TRIES:
            break
        start = max(0, match.start() - _RAW_BEFORE)
        head = clean_text(text[start : match.start()])
        tail = clean_text(text[start : match.end() + _RAW_AFTER])
        hit = pattern.search(tail, max(0, len(head) - 2))
        if hit is None:
            continue
        begin = max(0, hit.start() - _LEAD_CHARS)
        end = begin + _SNIPPET_CHARS
        segments = split_segments(tail[begin:max(end, hit.end())], pattern)
        if begin > 0 or start > 0:
            segments.insert(0, {"t": "…"})
        if end < len(tail) or match.end() + _RAW_AFTER < len(text):
            segments.append({"t": "…"})
        return _merge_adjacent(segments)
    return opening(text)


def _merge_adjacent(segments: list[Segment]) -> list[Segment]:
    merged: list[Segment] = []
    for segment in segments:
        if merged and segment.get("hit") == merged[-1].get("hit"):
            merged[-1] = {**segment, "t": merged[-1]["t"] + segment["t"]}
        else:
            merged.append(segment)
    return merged


def to_marked(segments: list[Segment]) -> str:
    """分段 → 带 ``<mark>`` 的字符串，给只认字符串片段的接口用。"""
    return "".join(
        f"<mark>{s['t']}</mark>" if s.get("hit") else s["t"] for s in segments
    )
