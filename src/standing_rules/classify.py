"""工具名和参数到动作类别（阶段 4 契约 4.1、4.2）。

映射的权威在这里；Gateway 只持有工具名集合，决定一次调用要不要去问，不自己算类别。
只看结构化参数（收件人、开关），不看主题和正文。
"""

from __future__ import annotations

import re
from typing import Any, FrozenSet, Iterable, Optional

from src.standing_rules.models import PERSONAL_EMAIL_DOMAINS, STANDING_RULE_TOOLS

_EMAIL_TOOL = "email_prepare_send"
_COMPUTER_USE_TOOL = "computer_use_run"

# 「Name <a@b.c>」取尖括号里的部分，同 Gateway 的 bareAddress（tools/send.ts）。
_ANGLE_RE = re.compile(r"<([^<>]+)>\s*$")
# 规则和命中记录里的地址按这个严格形状校验：只收 RFC 5322 的 atext 和普通域名，
# 引号、尖括号、空白、逗号一律不收，免得工具参数里的花样字符进规则。
_STRICT_ADDRESS_RE = re.compile(
    r"^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+"
    r"@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$"
)
_MAX_ADDRESS_LEN = 254


def normalize_recipient(raw: Any) -> Optional[str]:
    """去空白、取尖括号里的裸地址、转小写，再按严格形状校验；不合格返回 None。"""
    if not isinstance(raw, str):
        return None
    text = raw.strip()
    match = _ANGLE_RE.search(text)
    if match:
        text = match.group(1)
    address = text.strip().lower()
    if len(address) > _MAX_ADDRESS_LEN or not _STRICT_ADDRESS_RE.match(address):
        return None
    return address


def internal_domains(self_addresses: Iterable[str]) -> FrozenSet[str]:
    """内部域 = 本人地址的域去掉公共邮箱域（契约 4.2、Q22）。本人地址为空时为空集。"""
    domains = set()
    for address in self_addresses:
        normalized = normalize_recipient(address)
        if normalized is None:
            continue
        domains.add(normalized.rsplit("@", 1)[1])
    return frozenset(domains - set(PERSONAL_EMAIL_DOMAINS))


def payload_recipient_strings(payload: Any) -> list[str]:
    """邮件 payload 的 ``to ∪ cc ∪ bcc`` 原文（去空白、去空项，不去重）。"""
    if not isinstance(payload, dict):
        return []
    out: list[str] = []
    for field in ("to", "cc", "bcc"):
        values = payload.get(field)
        if not isinstance(values, list):
            continue
        for value in values:
            if isinstance(value, str) and value.strip():
                out.append(value.strip())
    return out


def derive_action_class(
    tool_name: str, payload: Any, self_domains: FrozenSet[str]
) -> Optional[str]:
    """一次调用的动作类别；算不出时返回 None（判定回答 ``none``）。

    ``self_domains`` 是 :func:`internal_domains` 算出的内部域。邮件只有全部收件人都能解析、
    都在内部域里才是 internal；没有收件人、有解析不出的地址、内部域为空，一律 external。
    """
    classes = STANDING_RULE_TOOLS.get(tool_name)
    if not classes:
        return None
    if tool_name == _EMAIL_TOOL:
        raw = payload_recipient_strings(payload)
        if not raw or not self_domains:
            return "email.send.external"
        for value in raw:
            address = normalize_recipient(value)
            if address is None or address.rsplit("@", 1)[1] not in self_domains:
                return "email.send.external"
        return "email.send.internal"
    if tool_name == _COMPUTER_USE_TOOL:
        # 只有显式传 false 才会提交；缺省、非布尔都按停在提交前，不映射。
        if isinstance(payload, dict) and payload.get("stopBeforeSubmit") is False:
            return "browser.submit"
        return None
    return classes[0]
