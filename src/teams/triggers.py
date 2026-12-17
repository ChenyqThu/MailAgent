"""Incoming Teams message trigger evaluator with hard-pinned ``untrusted_trigger`` floor (M5).

Security invariant:
  Incoming Teams messages are untrusted external input. Triggered agent evaluations MUST
  run strictly in ``context_mode = 'untrusted_trigger'`` (NEVER ``'manual_chat'``), can ONLY
  read local ``teams_store.db`` and create ``teams_reply_propose`` drafts, and MUST NEVER
  access ``teams_prepare_send`` or outbound attachments.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Optional

from src.teams.constants import NON_FTS_KINDS
from src.teams.normalizer import canonical_conversation_id
from src.teams.repository import TeamsRepository

UNTRUSTED_TRIGGER_CONTEXT_MODE: str = "untrusted_trigger"

UNTRUSTED_TRIGGER_ALLOWED_TOOLS: tuple[str, ...] = (
    "teams_search",
    "teams_thread_read",
    "teams_digest_read",
    "teams_reply_propose",
)

ALLOWED_TRIGGER_TOOLS: tuple[str, ...] = UNTRUSTED_TRIGGER_ALLOWED_TOOLS

UNTRUSTED_TRIGGER_FORBIDDEN_TOOLS: tuple[str, ...] = (
    "teams_prepare_send",
    "teams_send",
    "teams_send_message",
    "teams_upload_attachment",
)


class TeamsUntrustedTriggerError(ValueError):
    """Raised when a caller attempts to override ``context_mode`` or bypass trigger safety."""


def assert_untrusted_trigger_mode(context_mode: Optional[str]) -> str:
    """Hard-pin ``context_mode == 'untrusted_trigger'`` and refuse any non-untrusted override."""
    if context_mode is not None and str(context_mode).strip() != UNTRUSTED_TRIGGER_CONTEXT_MODE:
        raise TeamsUntrustedTriggerError(
            f"Teams incoming triggers hard-pin context_mode={UNTRUSTED_TRIGGER_CONTEXT_MODE!r}; "
            f"refusing {context_mode!r}"
        )
    return UNTRUSTED_TRIGGER_CONTEXT_MODE


@dataclass(frozen=True)
class TeamsTriggerDecision:
    should_trigger: bool
    reason: str
    account_id: str
    conversation_id: str
    message_id: int
    context_mode: str = UNTRUSTED_TRIGGER_CONTEXT_MODE
    allowed_tools: tuple[str, ...] = UNTRUSTED_TRIGGER_ALLOWED_TOOLS
    forbidden_tools: tuple[str, ...] = UNTRUSTED_TRIGGER_FORBIDDEN_TOOLS
    allow_attachments: bool = False


class TeamsTriggerEvaluator:
    """Evaluates whether an incoming local Teams message should wake an untrusted draft run."""

    def evaluate_incoming_message(
        self,
        repo: TeamsRepository,
        *,
        account_id: str,
        conversation_id: str,
        message_id: int,
        context_mode: Optional[str] = None,
    ) -> TeamsTriggerDecision:
        pinned_mode = assert_untrusted_trigger_mode(context_mode)
        conv_id = canonical_conversation_id(conversation_id)
        if not account_id or not conv_id:
            raise TeamsUntrustedTriggerError("account_id and conversation_id are required")

        conv = repo.get_conversation(conv_id, account_id)
        msg = repo.get_message(conv_id, int(message_id), account_id)
        if conv is None or msg is None:
            return TeamsTriggerDecision(
                should_trigger=False,
                reason="not_found",
                account_id=account_id,
                conversation_id=conv_id,
                message_id=int(message_id),
                context_mode=pinned_mode,
            )

        if msg.get("deleted_at_ms") is not None:
            return TeamsTriggerDecision(
                should_trigger=False,
                reason="deleted",
                account_id=account_id,
                conversation_id=conv_id,
                message_id=int(message_id),
                context_mode=pinned_mode,
            )
        if msg.get("kind") in NON_FTS_KINDS or msg.get("is_from_me"):
            return TeamsTriggerDecision(
                should_trigger=False,
                reason="non_triggerable_message",
                account_id=account_id,
                conversation_id=conv_id,
                message_id=int(message_id),
                context_mode=pinned_mode,
            )
        if conv.get("ai_policy") == "disabled" or conv.get("sync_policy_effective") == "ignored":
            return TeamsTriggerDecision(
                should_trigger=False,
                reason="policy_disabled",
                account_id=account_id,
                conversation_id=conv_id,
                message_id=int(message_id),
                context_mode=pinned_mode,
            )

        is_watched = repo.get_conversation_watch(conv_id, account_id)
        is_mention = bool(msg.get("mentions_me"))
        is_direct = conv.get("chat_type") in ("oneOnOne", "notes")

        if is_watched:
            reason = "watched_conversation"
            should_trigger = True
        elif is_mention:
            reason = "mention"
            should_trigger = True
        elif is_direct and conv.get("sync_policy_effective") == "full":
            reason = "direct_message"
            should_trigger = True
        else:
            reason = "no_trigger_rule"
            should_trigger = False

        return TeamsTriggerDecision(
            should_trigger=should_trigger,
            reason=reason,
            account_id=account_id,
            conversation_id=conv_id,
            message_id=int(message_id),
            context_mode=pinned_mode,
            allowed_tools=UNTRUSTED_TRIGGER_ALLOWED_TOOLS,
            forbidden_tools=UNTRUSTED_TRIGGER_FORBIDDEN_TOOLS,
            allow_attachments=False,
        )

    @staticmethod
    def build_triggered_run_spec(
        decision: TeamsTriggerDecision,
        *,
        requested_tools: Optional[list[str]] = None,
        attachments: Optional[list[Any]] = None,
    ) -> dict[str, Any]:
        """Build a run specification while enforcing all ``untrusted_trigger`` hard floors."""
        assert_untrusted_trigger_mode(decision.context_mode)
        if decision.allow_attachments or attachments:
            raise TeamsUntrustedTriggerError(
                "untrusted_trigger runs cannot include attachments"
            )
        if requested_tools:
            bad = sorted(
                t for t in requested_tools if t in UNTRUSTED_TRIGGER_FORBIDDEN_TOOLS or t not in UNTRUSTED_TRIGGER_ALLOWED_TOOLS
            )
            if bad:
                raise TeamsUntrustedTriggerError(
                    f"forbidden tools in untrusted_trigger run: {bad}"
                )
        return {
            "context_mode": UNTRUSTED_TRIGGER_CONTEXT_MODE,
            "execution_origin": UNTRUSTED_TRIGGER_CONTEXT_MODE,
            "account_id": decision.account_id,
            "conversation_id": decision.conversation_id,
            "message_id": decision.message_id,
            "reason": decision.reason,
            "allowed_tools": list(UNTRUSTED_TRIGGER_ALLOWED_TOOLS),
            "forbidden_tools": list(UNTRUSTED_TRIGGER_FORBIDDEN_TOOLS),
            "toolPolicy": {
                "allowedTools": list(UNTRUSTED_TRIGGER_ALLOWED_TOOLS),
                "forbiddenTools": list(UNTRUSTED_TRIGGER_FORBIDDEN_TOOLS),
            },
            "allow_attachments": False,
            "local_only": True,
        }
