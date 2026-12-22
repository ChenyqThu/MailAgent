"""命中片段：把纯文本切成「普通 / 命中」分段，邮件、附件、聊天、事项和文件共用。"""

from __future__ import annotations

import re
from typing import Any, Iterable, Optional

_LEAD_CHARS = 24
_SNIPPET_CHARS = 120
#: 每次清理命中处前后这么长的一段原文；命中全落在链接地址里时换下一段，最多试几段。
_RAW_BEFORE = 160
_RAW_AFTER = 600
_MAX_WINDOWS = 5

_IMAGE_RE = re.compile(r"!\[([^\]\n]*)\]\([^)\n]*\)?")
_LINK_RE = re.compile(r"\[([^\]\n]*)\]\([^)\n]*\)?")
_URL_RE = re.compile(r"<?(?:https?://|cid:|mailto:)[^\s>)\]]*>?")
_TAG_RE = re.compile(r"</?[A-Za-z][^<>\n]{0,200}>")
_SPACE_RE = re.compile(r"\s")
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
        self._first_parts = [word.split()[0].lower() for word in cleaned]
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
        match = self.first_match(text)
        return match.re if match is not None else None

    def first_match(self, text: str) -> Optional[re.Match[str]]:
        # 长正文上忽略大小写的正则很慢，先用子串查找跳到可能的位置。
        lowered = text.lower()
        starts = [p for first in self._first_parts if (p := lowered.find(first)) >= 0]
        if starts and self._literal is not None:
            # 个别字符转小写后长度会变，位置就对不上了。
            match = self._literal.search(text, min(starts) if len(lowered) == len(text) else 0)
            if match is not None:
                return match
        return self._stem.search(text) if self._stem is not None else None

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
    match = highlighter.first_match(text)
    for _ in range(_MAX_WINDOWS):
        if match is None:
            break
        pattern = match.re
        start = max(0, match.start() - _RAW_BEFORE)
        if start > 0:
            # 从空白处切开，避免把链接截成认不出来的半截。
            space = _SPACE_RE.search(text, start, match.start())
            start = space.end() if space else start
        begin_at = match.end() + _RAW_AFTER
        cleaned = clean_text(text[start:begin_at])
        hit = pattern.search(cleaned)
        if hit is None:
            match = pattern.search(text, begin_at)
            continue
        begin = max(0, hit.start() - _LEAD_CHARS)
        end = max(begin + _SNIPPET_CHARS, hit.end())
        segments = split_segments(cleaned[begin:end], pattern)
        if begin > 0 or start > 0:
            segments.insert(0, {"t": "…"})
        if end < len(cleaned) or begin_at < len(text):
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
