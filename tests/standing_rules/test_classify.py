"""工具和参数到动作类别（契约 4.2），内部域的算法（Q22）。"""

from __future__ import annotations

import pytest

from src.standing_rules.classify import (
    derive_action_class,
    internal_domains,
    normalize_recipient,
)
from src.standing_rules.models import STANDING_RULE_TOOLS

DOMAINS = frozenset({"corp.example.test"})


def _mail(*to: str, cc=(), bcc=()):
    return {"to": list(to), "cc": list(cc), "bcc": list(bcc), "internalId": None}


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("Ann@Corp.Example.Test", "ann@corp.example.test"),
        ("  ann@corp.example.test  ", "ann@corp.example.test"),
        ("Ann Lee <Ann@Corp.Example.Test>", "ann@corp.example.test"),
        ('"Lee, Ann" <ann@corp.example.test>', "ann@corp.example.test"),
        ("ann", None),
        ("ann@corp", None),
        ("<a>@corp.example.test", None),
        ("ann@corp.example.test, bob@corp.example.test", None),
        ("an n@corp.example.test", None),
        ("**ann**@corp.example.test<script>", None),
        ("", None),
        (None, None),
        (42, None),
    ],
)
def test_normalize_recipient_is_strict(raw, expected):
    assert normalize_recipient(raw) == expected


def test_internal_domains_drop_public_mail_domains_and_bad_addresses():
    got = internal_domains({"me@corp.example.test", "me@gmail.com", "Me <me@QQ.com>", "bad"})
    assert got == frozenset({"corp.example.test"})
    assert internal_domains(set()) == frozenset()


def test_email_all_internal_is_internal():
    payload = _mail("ann@corp.example.test", cc=["Bob <BOB@corp.example.test>"])
    assert derive_action_class("email_prepare_send", payload, DOMAINS) == "email.send.internal"


@pytest.mark.parametrize(
    "payload",
    [
        _mail("ann@corp.example.test", bcc=["carol@partner.example.test"]),
        _mail("ann@corp.example.test", cc=["not an address"]),
        _mail(),
        None,
        {"to": "ann@corp.example.test"},
    ],
)
def test_email_anything_else_is_external(payload):
    assert derive_action_class("email_prepare_send", payload, DOMAINS) == "email.send.external"


def test_email_with_no_self_addresses_is_always_external():
    payload = _mail("ann@corp.example.test")
    assert derive_action_class("email_prepare_send", payload, frozenset()) == "email.send.external"


def test_subdomain_is_not_the_internal_domain():
    payload = _mail("ann@evil-corp.example.test", "bob@x.corp.example.test")
    assert derive_action_class("email_prepare_send", payload, DOMAINS) == "email.send.external"


@pytest.mark.parametrize(
    ("payload", "expected"),
    [
        ({"stopBeforeSubmit": False}, "browser.submit"),
        ({"stopBeforeSubmit": True}, None),
        ({}, None),
        ({"stopBeforeSubmit": 0}, None),
        (None, None),
    ],
)
def test_computer_use_maps_only_when_it_will_submit(payload, expected):
    assert derive_action_class("computer_use_run", payload, DOMAINS) == expected


@pytest.mark.parametrize(
    ("tool", "expected"),
    [
        ("teams_prepare_send", "teams.send"),
        ("calendar_event_rsvp", "calendar.rsvp"),
        ("calendar_event_reschedule", "calendar.reschedule"),
        ("calendar_event_delete", "calendar.delete"),
        ("notion_agent_chat", "notion.agent"),
    ],
)
def test_constant_tools(tool, expected):
    assert derive_action_class(tool, None, DOMAINS) == expected


def test_unmapped_tool_has_no_class():
    assert derive_action_class("email_draft_reply", _mail("ann@corp.example.test"), DOMAINS) is None


def test_every_derived_class_is_one_the_tool_declares():
    samples = [None, {}, {"stopBeforeSubmit": False}, _mail("ann@corp.example.test"), _mail("x@y.test")]
    for tool, classes in STANDING_RULE_TOOLS.items():
        for payload in samples:
            got = derive_action_class(tool, payload, DOMAINS)
            assert got is None or got in classes, (tool, payload, got)
