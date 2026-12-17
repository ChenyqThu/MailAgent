"""Shared public-output and untrusted-context sanitizer for Microsoft Teams surfaces.

Prevents SharePoint / AsyncGW / AMS URLs, token-bearing query strings, and raw
Teams MRI / thread identifiers (``8:orgid:...``, ``19:...``, ``28:...``, ``48:...``)
from leaking into public API responses, search hits, reports, digests, or UI labels.
"""

from __future__ import annotations

import re
from typing import Any, Optional
from urllib.parse import urlparse

from src.agents.fence import sanitize_untrusted

DEFAULT_SENSITIVE_URL_PLACEHOLDER = "[Teams 链接]"

_RAW_ID_PREFIXES = (
    "8:orgid:",
    "8:teamsvisitor:",
    "8:live:",
    "8:spool:",
    "8:acs:",
    "19:",
    "28:",
    "48:",
)
_RAW_ID_EMBED_RE = re.compile(
    r"(?:8:orgid:|8:teamsvisitor:|8:live:|8:spool:|8:acs:|19:|28:|48:)\S+",
    re.IGNORECASE,
)

_URL_RE = re.compile(r"https?://[^\s<>\"'\)\]]+", re.IGNORECASE)
_SCHEMELESS_SENSITIVE_URL_RE = re.compile(
    r"(?<!@)(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*\.)?"
    r"(?:sharepoint(?:-df)?\.com|asyncgw\.teams\.microsoft\.com|asm\.skype\.com|ng\.msg\.teams\.microsoft\.com|svc\.skype\.com)"
    r"(?:[/\?#][^\s<>\"'\)\]]*)?",
    re.IGNORECASE,
)
_SENSITIVE_TOKEN_FRAG_RE = re.compile(
    r"(?:[^\s<>\"'\)\]]*[?&#])?(?:skypetoken|access_token|tempauth|graphtoken)=[^\s<>\"'\)\]]*",
    re.IGNORECASE,
)
_SENSITIVE_PARAM_RE = re.compile(
    r"(?:[?&#]|^)(?:skypetoken|access_token|tempauth|graphtoken)=",
    re.IGNORECASE,
)
_SENSITIVE_HOST_EXACT = frozenset(
    {
        "sharepoint.com",
        "sharepoint-df.com",
        "asyncgw.teams.microsoft.com",
        "asm.skype.com",
        "ng.msg.teams.microsoft.com",
        "svc.skype.com",
    }
)
_SENSITIVE_HOST_SUFFIXES = (
    ".sharepoint.com",
    ".sharepoint-df.com",
    ".asyncgw.teams.microsoft.com",
    ".asm.skype.com",
    ".ng.msg.teams.microsoft.com",
    ".svc.skype.com",
)


def is_sensitive_teams_url(url: str) -> bool:
    """Return True if ``url`` points to a sensitive Teams/SharePoint/AMS host or carries tokens."""
    if not url:
        return False
    if _SENSITIVE_PARAM_RE.search(url):
        return True
    try:
        parsed = urlparse(url)
        host = (parsed.hostname or "").strip().lower().rstrip(".")
    except ValueError:
        return True
    if not host:
        return False
    return host in _SENSITIVE_HOST_EXACT or host.endswith(_SENSITIVE_HOST_SUFFIXES)


def redact_teams_sensitive_urls(
    text: Optional[str],
    placeholder: str = DEFAULT_SENSITIVE_URL_PLACEHOLDER,
) -> str:
    """Redact SharePoint, AsyncGW, AMS, and token-bearing Teams URLs from text."""
    if not text:
        return ""
    raw = str(text)

    def _replace(match: re.Match[str]) -> str:
        matched = match.group(0)
        stripped = matched.rstrip(".,;:!?")
        suffix = matched[len(stripped) :]
        if not stripped:
            return matched
        if is_sensitive_teams_url(stripped):
            return f"{placeholder}{suffix}"
        return matched

    def _replace_match(match: re.Match[str]) -> str:
        matched = match.group(0)
        stripped = matched.rstrip(".,;:!?")
        suffix = matched[len(stripped) :]
        if not stripped:
            return matched
        return f"{placeholder}{suffix}"

    redacted = _URL_RE.sub(_replace, raw)
    redacted = _SCHEMELESS_SENSITIVE_URL_RE.sub(_replace_match, redacted)
    return _SENSITIVE_TOKEN_FRAG_RE.sub(_replace_match, redacted)


def is_raw_teams_identifier(value: Optional[str]) -> bool:
    """Return True if ``value`` is or embeds a raw Teams MRI or thread identifier."""
    text = str(value or "").strip()
    if not text:
        return False
    lower = text.lower()
    if lower.startswith(_RAW_ID_PREFIXES):
        return True
    return bool(_RAW_ID_EMBED_RE.search(text))


def clean_teams_public_label(
    value: Optional[str],
    fallback: str = "",
    *,
    url_placeholder: str = DEFAULT_SENSITIVE_URL_PLACEHOLDER,
) -> str:
    """Trim, redact sensitive URLs, and reject raw MRI / thread IDs returning ``fallback``."""
    trimmed = str(value or "").strip()
    if not trimmed:
        return fallback
    if is_raw_teams_identifier(trimmed):
        return fallback
    redacted = redact_teams_sensitive_urls(trimmed, placeholder=url_placeholder).strip()
    if not redacted:
        return fallback
    return redacted


def fence_teams_untrusted(
    text: Optional[str],
    *,
    url_placeholder: str = DEFAULT_SENSITIVE_URL_PLACEHOLDER,
    **attrs: Any,
) -> str:
    """Redact sensitive URLs, neutralize fence markers, and wrap in ``<UNTRUSTED_TEAMS_MESSAGE>``."""
    cleaned = redact_teams_sensitive_urls(text or "", placeholder=url_placeholder)
    safe_body = sanitize_untrusted(cleaned)
    attr_parts: list[str] = []
    for k, v in attrs.items():
        if v is None:
            continue
        safe_val = (
            sanitize_untrusted(redact_teams_sensitive_urls(str(v), placeholder=url_placeholder))
            .replace('"', "'")
            .replace("\n", " ")
            .replace("\r", " ")
        )
        attr_parts.append(f'{k}="{safe_val}"')
    attr_str = (" " + " ".join(attr_parts)) if attr_parts else ""
    return f"<UNTRUSTED_TEAMS_MESSAGE{attr_str}>\n{safe_body}\n</UNTRUSTED_TEAMS_MESSAGE>"
