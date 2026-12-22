"""助手建议的服务层（`matter_suggestion`，阶段 2 契约 3.7、4.1、4.3、4.5、6.6）。

`matter_suggestion` 的**唯一**写者是本文件的 `MatterSuggestionService`：分诊和快速添加
在这里新建或合并建议，牌堆的三个出口（开始 / 稍后 / 不需要）在这里迁移状态，每日清理
在这里过期和删旧行。分诊判为「归入」的信号也经这里落成未确认的资料关联。

🔴 建议本身的写入不追加 `matter_event`，也就不发 `matter.changed`；提交后发
`assistant.changed`（`scope='suggestions'`）。「开始」建出的事项、行动项、派发各自经
`MatterService` 的写方法落库，照常发它们自己的事件。
🔴 建议的任何写入都不触发对外动作。从分诊建议「交给助手」的第一次派发，在谨慎档固定
`propose_only`；主动档和别的派发一样按行动项自己的档位（契约 4.3 第 5 步）。
🔴 主动档替用户点「开始」走的是同一条路径（`auto_start_suggestion`），执行权限和用户自己点
一样；挑哪些、一天多少由 `src/proactive/auto_start.py` 定。
🔴 建议里的文字来自模型或用户粘贴的原文，一律按不可信纯文本存（契约 S7）。
"""

from __future__ import annotations

import sqlite3
from typing import Any, Mapping, Sequence

from src.agents.fence import sanitize_untrusted
from src.events.publisher import safe_publish
from src.proactive.settings import AUTONOMY_CAREFUL, load_autonomy

from .event_changes import truncated_text
from .events import RESOURCE_LINKED
from .inbox import ensure_inbox
from .intake import (
    CALENDAR_INVITE,
    CALENDAR_RULE_CODES,
    INTAKE_MAX_AGE_MS,
    intake_resource,
)
from .item_move import MAX_ITEMS_PER_MOVE, move_items, require_movable
from .models import (
    MATTER_OWNER_CHOICES,
    MATTER_SUGGESTION_FOUND_BY_VALUES,
    MATTER_SUGGESTION_KINDS,
    MATTER_SUGGESTION_SOURCE_KINDS,
    MATTER_URGENCY_HINTS,
    MatterIntakeCorrection,
    MatterIntakeSourceKind,
    MatterItemDispatchState,
    MatterItemExecProfile,
    MatterOwnerChoice,
    MatterSuggestionFoundBy,
    MatterSuggestionKind,
    MatterSuggestionState,
)
from .organize import topic_items
from .proposal_scope import scope_from_resources
from .resource_identity import (
    EMAIL_PROVIDER,
    evidence_fingerprint,
    normalize_resource_key,
    rejection_resource_key,
)
from .service import CANCELABLE_DISPATCH_STATES, Actor, MatterError, MatterService
from .service_resources import RESOURCE_SUGGESTION_BACKLOG_CAP

DAY_MS = 24 * 60 * 60 * 1000
#: 同一个键被「不需要」之后多久内不再建议（Q17）。
SUGGESTION_DECLINE_SUPPRESS_MS = 14 * DAY_MS
#: `pending` 建了这么久、`later` 到期这么久还没处理，每日清理转 `expired`（Q17）。
SUGGESTION_STALE_MS = 14 * DAY_MS
#: 终态建议、终态信号的保留期（契约 2.10）。
SUGGESTION_RETENTION_MS = 90 * DAY_MS
INTAKE_RETENTION_MS = 30 * DAY_MS
#: 建议开始时写进行动项标题的长度（契约 S7）。
SUGGESTION_ITEM_TITLE_MAX_CHARS = 80
#: 四个文字列的长度上限 = 表上 CHECK 的上限。调用方（分诊、快速添加）各自先截到更短，
#: 这里截的是清洗后 `sanitize_untrusted` 插入零宽空格可能多出来的那一点。
SUGGESTION_TEXT_MAX_CHARS = {"title": 200, "why": 400, "next_step": 240, "new_matter_title": 200}

_OPEN_STATES = (MatterSuggestionState.PENDING.value, MatterSuggestionState.LATER.value)
_URGENCY_RANK = {"later": 0, "today": 1, "now": 2}
#: 双向文字控制符：U+202A..U+202E、U+2066..U+2069。
_BIDI_CONTROLS = frozenset((*range(0x202A, 0x202F), *range(0x2066, 0x206A)))
_CLOSED_MATTER_STATUSES = ("done", "canceled")


def clean_model_text(value: Any, max_chars: int) -> str | None:
    """不可信文字的存库清洗（契约 S7、3.6 第 4 步）：去掉 C0、C1 控制字符和双向文字控制符，
    空白折叠成一个空格，再过 `sanitize_untrusted`，截到上限。空串返回 None。

    `sanitize_untrusted` 不能省：这些文字以后会进简报、纠正示例之类的提示词，里面的
    `UNTRUSTED_*_END` 能提前闭合围栏。
    """
    if value is None:
        return None
    kept = "".join(
        ch
        for ch in str(value)
        if ch.isspace()
        or not (ord(ch) < 0x20 or 0x7F <= ord(ch) <= 0x9F or ord(ch) in _BIDI_CONTROLS)
    )
    text = sanitize_untrusted(" ".join(kept.split()))[:max_chars].rstrip()
    return text or None


def _publish_suggestions_changed() -> None:
    """提交后发；载荷只有 scope，不带 id 和内容（契约 9.2）。"""
    safe_publish("assistant.changed", data={"scope": "suggestions"})


def _is_open_matter(matter: Mapping[str, Any] | None) -> bool:
    return (
        matter is not None
        and matter.get("deleted_at") is None
        and matter.get("archived_at") is None
        and matter.get("status") not in _CLOSED_MATTER_STATUSES
    )


class MatterSuggestionService(MatterService):
    """助手建议的写面（子类化 `MatterService` 复用事务、事件和校验，同 `MatterRunService`）。"""

    # ── 新建与合并（契约 3.7）────────────────────────────────────────────────

    def create_or_merge_suggestion(
        self,
        *,
        kind: str,
        found_by: str,
        source_kind: str,
        dedupe_key: str,
        title: str,
        matter_public_id: str | None = None,
        new_matter_title: str | None = None,
        why: str | None = None,
        next_step: str | None = None,
        urgency: str = "later",
        proposed_owner: str = "me",
        confidence: float | None = None,
        closes_on_reply: bool = False,
        source_resource: Mapping[str, Any] | None = None,
        intake_ids: Sequence[int] = (),
    ) -> dict[str, Any]:
        """新建一条建议，或并进同一个 `dedupe_key` 上还开着的那条。

        返回 ``{"status", "suggestion"}``，``status`` 取值：

        - ``created``：新建；``merged``：并进已有的 `pending` / `later`，标题、理由、下一步
          不改（牌面稳定），`urgency` 取两者中更急的，`closes_on_reply` 两者都是才算，
          `later` 不提前叫回；
        - ``declined_recently``：同一个键最近一条在 14 天内被「不需要」过，不建；
        - ``matter_closed``：`kind='task'` 的所属事项不存在或已不是进行中，不建。

        `kind='task'` 不给 ``matter_public_id`` 就落在收集箱（没有就建），``new_matter_title``
        是它的主题名：以后按主题整理收集箱、分诊给同主题的消息沿用同一个名字都靠它。

        后两种 ``suggestion`` 为 None，分诊把它们记成信号的 `downgrade_code`。
        ``intake_ids`` 是合进来的信号：还没挂到任何建议上的那些挂到这一条上，
        `intake_count` 只加真正挂上的条数，所以同一组信号重放不会重复计数。
        """
        self._require_value("kind", kind, MATTER_SUGGESTION_KINDS)
        self._require_value("found_by", found_by, MATTER_SUGGESTION_FOUND_BY_VALUES)
        self._require_value("source_kind", source_kind, MATTER_SUGGESTION_SOURCE_KINDS)
        self._require_value("urgency", urgency, MATTER_URGENCY_HINTS)
        self._require_value("proposed_owner", proposed_owner, MATTER_OWNER_CHOICES)
        key = str(dedupe_key or "").strip()
        if not key:
            raise MatterError("E_INVALID_ARG", "dedupe_key is required")
        texts = {
            "title": clean_model_text(title, SUGGESTION_TEXT_MAX_CHARS["title"]),
            "why": clean_model_text(why, SUGGESTION_TEXT_MAX_CHARS["why"]),
            "next_step": clean_model_text(next_step, SUGGESTION_TEXT_MAX_CHARS["next_step"]),
            "new_matter_title": clean_model_text(
                new_matter_title, SUGGESTION_TEXT_MAX_CHARS["new_matter_title"]
            ),
        }
        if texts["title"] is None:
            raise MatterError("E_INVALID_ARG", "suggestion title is required")
        on_matter = kind != MatterSuggestionKind.MATTER.value
        if not on_matter and matter_public_id:
            raise MatterError("E_INVALID_ARG", "matter suggestions have no matter_public_id")
        if kind != MatterSuggestionKind.TASK.value and texts["new_matter_title"] is None:
            raise MatterError("E_INVALID_ARG", f"{kind} suggestions require new_matter_title")
        if confidence is not None and (
            isinstance(confidence, bool)
            or not isinstance(confidence, (int, float))
            or not 0 <= confidence <= 1
        ):
            raise MatterError("E_INVALID_ARG", "confidence must be a number between 0 and 1")
        resource_json = (
            self._dump(self._normalized_source_resource(source_resource))
            if source_resource is not None
            else None
        )
        ids = sorted({int(value) for value in intake_ids})
        now = self.clock_ms()
        with self._transaction() as conn:
            matter_id = None
            if matter_public_id:
                matter = self.repository.get_matter(conn, str(matter_public_id))
                if not _is_open_matter(matter):
                    return {"status": "matter_closed", "suggestion": None}
                matter_id = int(matter["id"])
            open_row = conn.execute(
                "SELECT id, urgency FROM matter_suggestion "
                "WHERE dedupe_key=? AND state IN ('pending','later')",
                (key,),
            ).fetchone()
            if open_row is not None:
                suggestion_id = int(open_row["id"])
                linked = self._link_intakes(conn, suggestion_id, ids, now)
                merged_urgency = max(
                    (str(open_row["urgency"]), urgency), key=_URGENCY_RANK.__getitem__
                )
                conn.execute(
                    "UPDATE matter_suggestion SET intake_count=intake_count+?, urgency=?, "
                    "closes_on_reply=(closes_on_reply AND ?), updated_at=? WHERE id=?",
                    (linked, merged_urgency, closes_on_reply, now, suggestion_id),
                )
                status = "merged"
            else:
                latest = conn.execute(
                    "SELECT state, resolved_at FROM matter_suggestion "
                    "WHERE dedupe_key=? AND resolved_at IS NOT NULL "
                    "ORDER BY resolved_at DESC, id DESC LIMIT 1",
                    (key,),
                ).fetchone()
                if (
                    latest is not None
                    and latest["state"] == MatterSuggestionState.DECLINED.value
                    and int(latest["resolved_at"]) >= now - SUGGESTION_DECLINE_SUPPRESS_MS
                ):
                    return {"status": "declined_recently", "suggestion": None}
                if on_matter and matter_id is None:
                    matter_id = int(ensure_inbox(self, conn, source="assistant_suggestion")["id"])
                cursor = conn.execute(
                    "INSERT INTO matter_suggestion (kind, found_by, matter_id, title, why, "
                    "next_step, new_matter_title, urgency, proposed_owner, confidence, "
                    "closes_on_reply, source_kind, source_resource_json, dedupe_key, created_at, "
                    "updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (
                        kind,
                        found_by,
                        matter_id,
                        texts["title"],
                        texts["why"],
                        texts["next_step"],
                        texts["new_matter_title"] if not matter_public_id else None,
                        urgency,
                        proposed_owner,
                        confidence,
                        closes_on_reply,
                        source_kind,
                        resource_json,
                        key,
                        now,
                        now,
                    ),
                )
                suggestion_id = int(cursor.lastrowid)
                linked = self._link_intakes(conn, suggestion_id, ids, now)
                conn.execute(
                    "UPDATE matter_suggestion SET intake_count=? WHERE id=?",
                    (linked, suggestion_id),
                )
                status = "created"
            suggestion = self.repository.get_suggestion(conn, suggestion_id)
        _publish_suggestions_changed()
        return {"status": status, "suggestion": suggestion}

    # ── 分诊「归入」：未确认的资料关联（契约 3.7）────────────────────────────────

    def propose_intake_resource(
        self, public_id: str, intake: Mapping[str, Any]
    ) -> dict[str, Any]:
        """把一条信号对应的邮件、Teams 消息或会议作为**未确认**资料挂到事项上（资料建议）。

        写法照 `propose_calendar_event_resource`：`confirmed_at IS NULL`、
        `added_by_kind='agent'`，不出卡、不发通知。``intake`` 是信号行，用到 ``id``、
        ``source_kind``、``source_ref``、``thread_key``。返回 ``{"status", ...}``：

        - ``proposed``（带 ``link_id``、``resource_id``）、``already_linked``；
        - ``matter_closed``：事项已不是进行中；``backlog_capped``：这个事项的资料建议积压
          已到上限；``rejected_same_evidence``：同一份资料带着同样的证据被拒过。会议不看
          证据，拒过就不再提：会议结束时已经按与会者提过一次（`propose_calendar_event_resource`）。
          这三种都没有关联，分诊记成信号的 `downgrade_code`。
        """
        intake_id = int(intake["id"])
        source_kind = str(intake["source_kind"])
        source_ref = str(intake["source_ref"])
        thread_key = intake.get("thread_key")
        spec = intake_resource(source_kind, source_ref)
        evidence = (
            [f"thread:{thread_key}"] if thread_key else [f"intake:{source_kind}:{source_ref}"]
        )
        now = self.clock_ms()
        with self._transaction() as conn:
            matter = self.repository.get_matter(conn, public_id)
            if not _is_open_matter(matter):
                return {"status": "matter_closed"}
            backlog = int(
                conn.execute(
                    "SELECT COUNT(*) FROM matter_resource WHERE matter_id=? "
                    "AND deleted_at IS NULL AND confirmed_at IS NULL AND added_by_kind='agent'",
                    (matter["id"],),
                ).fetchone()[0]
            )
            if backlog >= RESOURCE_SUGGESTION_BACKLOG_CAP:
                return {"status": "backlog_capped"}
            canonical_key = rejection_resource_key(
                spec["provider"], spec["kind"], spec["external_key"]
            )
            fingerprint = evidence_fingerprint(canonical_key, evidence)
            rejection = self.repository.get_resource_rejection(conn, matter["id"], canonical_key)
            if rejection and (
                source_kind == MatterIntakeSourceKind.CALENDAR.value
                or rejection["evidence_fingerprint"] == fingerprint
            ):
                return {"status": "rejected_same_evidence"}
            provenance = {
                "reason": "triage",
                "intake_id": intake_id,
                "evidence": evidence,
                "evidence_fingerprint": fingerprint,
            }
            resource, _ = self._upsert_resource(conn, self._resource_spec(conn, spec), now)
            resource_id = int(resource["id"])
            if self.repository.get_resource_link(conn, matter["id"], resource_id, live_only=True):
                return {"status": "already_linked", "resource_id": resource_id}
            deleted = self.repository.get_resource_link(conn, matter["id"], resource_id)
            if deleted:
                conn.execute(
                    "UPDATE matter_resource SET added_by_kind='agent',added_by_id=NULL,"
                    "confidence=NULL,provenance_json=?,confirmed_at=NULL,deleted_at=NULL,"
                    "updated_at=? WHERE id=?",
                    (self._dump(provenance), now, deleted["id"]),
                )
                link_id = int(deleted["id"])
            else:
                link_id = self.repository.insert_resource_link(
                    conn,
                    {
                        "matter_id": matter["id"], "resource_id": resource_id,
                        "relation_type": None, "pinned": 0,
                        "added_by_kind": "agent", "added_by_id": None,
                        "confidence": None,
                        "provenance_json": self._dump(provenance),
                        "confirmed_at": None, "sub_state": "none",
                        "created_at": now, "updated_at": now,
                    },
                )
            event_key = f"matter:{matter['id']}:resource_linked:{resource_id}:{fingerprint}"
            if not self.repository.find_event(conn, event_key):
                self._append_event(
                    conn, matter_id=matter["id"], kind=RESOURCE_LINKED,
                    actor=Actor(kind="agent"), source="assistant_triage",
                    dedupe_key=event_key, reason="triage", resource_id=resource_id,
                    payload={
                        "link_id": link_id, "suggested": True,
                        "evidence_fingerprint": fingerprint,
                        "title": truncated_text(resource.get("title")),
                        "resource_kind": resource.get("kind"),
                    },
                    happened_at=now,
                )
            else:
                self._mark_changed(str(matter["public_id"]))
            if not self._cas_update(
                conn, matter["id"], int(matter["version"]),
                {"updated_at": now, "last_activity_at": now},
                scope=scope_from_resources([resource_id]),
            ):
                raise self._version_conflict()
            return {"status": "proposed", "link_id": link_id, "resource_id": resource_id}

    # ── 三个出口（契约 4.3）──────────────────────────────────────────────────

    def start_suggestion(
        self, suggestion_id: int, *, owner: str, actor: Actor
    ) -> dict[str, Any]:
        """「开始」：建出行动项（`kind='matter'` 先建事项），`owner='agent'` 时立即派发一次。

        每一步的幂等键都由建议 id 推出（`suggestion:{id}:matter|item|dispatch`），所以连点
        两次、超时重试、中途失败后重试都只建出一个事项、一条行动项、一次派发。任何一步
        失败整个调用报错，已完成的步骤留着，重试经幂等键拿回结果接着做。派发失败是例外：
        建议照样记为 `started`，返回体带 ``dispatch_error_code``，用户可以在行动项上重新
        交给助手。做到最后一步时建议已被别处「不需要」或过期：撤掉这次建出的派发、行动项和
        新事项（`_undo_start`）再报 `E_INVALID_STATE`，建议和行动项要么都成、要么都不成。

        返回 ``{"suggestion", "matter", "item", "dispatch", "dispatch_error_code"}``。
        已经 `started` 的建议原样返回上一次的结果；`declined`、`expired` 报 `E_INVALID_STATE`。
        """
        return self._start(suggestion_id, owner=owner, actor=actor, source="assistant_suggestion")

    def auto_start_suggestion(self, suggestion_id: int, *, owner: str) -> dict[str, Any]:
        """主动档替用户「开始」。只有记下的操作者和来源不同：`system`、`assistant_auto`。"""
        return self._start(
            suggestion_id, owner=owner, actor=Actor(kind="system"), source="assistant_auto"
        )

    def _start(
        self, suggestion_id: int, *, owner: str, actor: Actor, source: str
    ) -> dict[str, Any]:
        self._validate_actor(actor)
        self._require_value("owner", owner, MATTER_OWNER_CHOICES)
        with self.repository.connect() as conn:
            suggestion = self._require_suggestion(conn, suggestion_id)
            if suggestion["state"] == MatterSuggestionState.STARTED.value:
                return self._start_result(conn, suggestion, None)
            self._require_open_suggestion(suggestion)
            if suggestion["kind"] == MatterSuggestionKind.ORGANIZE.value:
                raise MatterError(
                    "E_INVALID_STATE", "organize suggestions cannot be started as a task"
                )
            if suggestion["kind"] == MatterSuggestionKind.TASK.value:
                matter = self.repository.get_matter_by_id(conn, int(suggestion["matter_id"]))
                if not _is_open_matter(matter):
                    raise MatterError(
                        "E_INVALID_STATE", "the suggestion's matter is no longer active"
                    )

        if suggestion["kind"] == MatterSuggestionKind.MATTER.value:
            matter = self.create_matter(
                {"title": suggestion["new_matter_title"], "status": "active"},
                idempotency_key=f"suggestion:{suggestion_id}:matter",
                source=source,
                actor=actor,
            )["matter"]
        public_id = str(matter["public_id"])

        resource_id = None
        if suggestion["source_resource"]:
            now = self.clock_ms()
            with self._transaction() as conn:
                resource, _ = self._upsert_resource(
                    conn, self._resource_spec(conn, suggestion["source_resource"]), now
                )
                resource_id = int(resource["id"])

        found_by = str(suggestion["found_by"])
        item = self.create_item(
            public_id,
            {
                "kind": "action",
                "title": str(suggestion["title"])[:SUGGESTION_ITEM_TITLE_MAX_CHARS],
                "owner_kind": "agent" if owner == MatterOwnerChoice.AGENT.value else "user",
                "found_by": found_by,
                "source_resource_id": resource_id,
            },
            expected_version=int(matter["version"]),
            idempotency_key=f"suggestion:{suggestion_id}:item",
            source=source,
            actor=actor,
        )["item"]
        item_id = int(item["id"])

        dispatch_id = None
        dispatch_error_code = None
        if owner == MatterOwnerChoice.AGENT.value:
            dispatch_key = f"suggestion:{suggestion_id}:dispatch"
            try:
                dispatch = self.dispatch_item(
                    public_id,
                    item_id,
                    # 谨慎档：外部内容催生的任务，第一次派发只许提议（契约 S5）。
                    profile=(
                        MatterItemExecProfile.PROPOSE_ONLY.value
                        if found_by == MatterSuggestionFoundBy.TRIAGE.value
                        and load_autonomy(self.repository.db_path) == AUTONOMY_CAREFUL
                        else None
                    ),
                    idempotency_key=dispatch_key,
                    source=source,
                    actor=actor,
                )["dispatch"]
                dispatch_id = int(dispatch["id"]) if dispatch else None
            except MatterError as exc:
                dispatch_error_code = exc.code
                with self.repository.connect() as conn:
                    row = conn.execute(
                        "SELECT id FROM matter_item_dispatch WHERE item_id=? AND idempotency_key=?",
                        (item_id, dispatch_key),
                    ).fetchone()
                dispatch_id = int(row["id"]) if row else None

        now = self.clock_ms()
        with self._transaction() as conn:
            updated = conn.execute(
                "UPDATE matter_suggestion SET state='started', started_owner=?, "
                "started_item_id=?, started_matter_id=?, started_dispatch_id=?, "
                "resolved_at=?, updated_at=? WHERE id=? AND state IN ('pending','later')",
                (owner, item_id, int(matter["id"]), dispatch_id, now, now, suggestion_id),
            ).rowcount
            suggestion = self._require_suggestion(conn, suggestion_id)
            lost = not updated and suggestion["state"] != MatterSuggestionState.STARTED.value
            if not lost:
                result = self._start_result(conn, suggestion, dispatch_error_code)
        if lost:
            # 撤销各自开事务，不能套在上面那个已拿到写锁的事务里。
            self._undo_start(
                suggestion_id,
                public_id,
                item_id,
                dispatch_id,
                new_matter=suggestion["kind"] == MatterSuggestionKind.MATTER.value,
                actor=actor,
            )
            raise MatterError("E_INVALID_STATE", f"suggestion is already {suggestion['state']}")
        if updated:
            _publish_suggestions_changed()
        return result

    def _undo_start(
        self,
        suggestion_id: int,
        public_id: str,
        item_id: int,
        dispatch_id: int | None,
        *,
        new_matter: bool,
        actor: Actor,
    ) -> None:
        """撤掉一次「开始」（用户撤销，或者输给了别处的「不需要」和过期）：取消派发，删掉
        行动项；事项是这条建议新建的、删完已没有别的行动项时移进废纸篓。幂等键同样由建议 id
        推出，两个同时输掉的「开始」撤的是同一份。已经交出提案的派发不在可取消的状态里，
        留给评审面驳回。"""
        key = f"suggestion:{suggestion_id}:undo"
        if dispatch_id is not None:
            with self.repository.connect() as conn:
                dispatch = self.repository.get_dispatch(conn, dispatch_id)
            if dispatch and dispatch["state"] in CANCELABLE_DISPATCH_STATES:
                self.cancel_dispatch(
                    public_id,
                    dispatch_id,
                    idempotency_key=f"{key}:dispatch:{dispatch_id}",
                    source="assistant_suggestion",
                    actor=actor,
                )
        self.delete_item(
            public_id,
            item_id,
            expected_version=self._current_version(public_id),
            idempotency_key=f"{key}:item",
            source="assistant_suggestion",
            actor=actor,
        )
        if new_matter and not self.list_items(public_id):
            self.trash(
                public_id,
                expected_version=self._current_version(public_id),
                idempotency_key=f"{key}:matter",
                source="assistant_suggestion",
                actor=actor,
            )

    # ── 整理收集箱、撤销 ──────────────────────────────────────────────────────

    def organize_suggestion(self, suggestion_id: int, *, actor: Actor) -> dict[str, Any]:
        """接受整理提议：用主题名新建一个事项，把收集箱里这个主题没做完的任务都移过去。

        移哪些按此刻重新取，不用提议时的那几条。有一条正在做、等回答或等审就整个不做，
        报 `E_ITEM_MOVE_BLOCKED`。和「开始」一样，每一步的幂等键由建议 id 推出，重试接着做。
        返回体同「开始」，`matter` 是新事项。
        """
        self._validate_actor(actor)
        key = f"suggestion:{suggestion_id}"
        with self.repository.connect() as conn:
            suggestion = self._require_suggestion(conn, suggestion_id)
            if suggestion["kind"] != MatterSuggestionKind.ORGANIZE.value:
                raise MatterError("E_INVALID_STATE", "only organize suggestions can be organized")
            if suggestion["state"] == MatterSuggestionState.STARTED.value:
                return self._start_result(conn, suggestion, None)
            self._require_open_suggestion(suggestion)
            topic = str(suggestion["new_matter_title"])
            moved = self.repository.find_event(conn, self._dedupe(f"{key}:move"))
            if moved is not None:
                item_ids = list(moved["payload"]["item_ids"])
            else:
                rows = topic_items(conn, topic)[:MAX_ITEMS_PER_MOVE]
                item_ids = [int(row["item_id"]) for row in rows]
                if not item_ids:
                    raise MatterError(
                        "E_INVALID_STATE", "the inbox has no open tasks on this topic any more"
                    )
                require_movable(conn, int(suggestion["matter_id"]), item_ids)

        matter = self.create_matter(
            {"title": topic, "status": "active"},
            idempotency_key=f"{key}:matter",
            source="assistant_suggestion",
            actor=actor,
        )["matter"]
        public_id = str(matter["public_id"])
        if matter["deleted_at"] is not None:
            # 上一次没移成，空事项已经移进废纸篓：接着用它，不另建一个。
            version = int(matter["version"])
            self.restore(
                public_id,
                expected_version=version,
                idempotency_key=f"{key}:matter:restore:{version}",
                source="assistant_suggestion",
                actor=actor,
            )
        try:
            move_items(
                self,
                str(suggestion["matter_public_id"]),
                item_ids,
                public_id,
                expected_version=None,
                idempotency_key=f"{key}:move",
                source="assistant_suggestion",
                actor=actor,
            )
        except MatterError:
            self._trash_if_empty(public_id, key=key, actor=actor)
            raise

        now = self.clock_ms()
        with self._transaction() as conn:
            updated = conn.execute(
                "UPDATE matter_suggestion SET state='started', started_matter_id=?, "
                "resolved_at=?, updated_at=? WHERE id=? AND state IN ('pending','later')",
                (int(matter["id"]), now, now, suggestion_id),
            ).rowcount
            suggestion = self._require_suggestion(conn, suggestion_id)
            lost = not updated and suggestion["state"] != MatterSuggestionState.STARTED.value
            if not lost:
                result = self._start_result(conn, suggestion, None)
        if lost:
            self._undo_organize(suggestion_id, public_id, actor=actor)
            raise MatterError("E_INVALID_STATE", f"suggestion is already {suggestion['state']}")
        if updated:
            _publish_suggestions_changed()
        return result

    def undo_suggestion(self, suggestion_id: int, *, actor: Actor) -> dict[str, Any]:
        """撤销已经开始的建议，助手自己开始的也一样：取消派发、删掉任务；整理提议是把任务移回
        收集箱、空了的新事项移进废纸篓。

        建议停在 `started`，不回到牌堆：同一个会话的消息不再自动开始，同一个主题 30 天内
        不再提议整理。重复调用不出错。
        """
        self._validate_actor(actor)
        with self.repository.connect() as conn:
            suggestion = self._require_suggestion(conn, suggestion_id)
            if suggestion["state"] != MatterSuggestionState.STARTED.value:
                raise MatterError("E_INVALID_STATE", f"suggestion is {suggestion['state']}")
            organize = suggestion["kind"] == MatterSuggestionKind.ORGANIZE.value
            before = self._start_result(conn, suggestion, None)
            item = before["item"]
            active = (
                self.repository.get_active_dispatch(conn, int(item["id"])) if item else None
            )
        if organize:
            if before["matter"] is not None:
                self._undo_organize(
                    suggestion_id, str(before["matter"]["public_id"]), actor=actor
                )
        elif item is not None and item["deleted_at"] is None:
            self._undo_start(
                suggestion_id,
                str(before["matter"]["public_id"]),
                int(item["id"]),
                int(active["id"]) if active else None,
                new_matter=suggestion["kind"] == MatterSuggestionKind.MATTER.value,
                actor=actor,
            )
        with self.repository.connect() as conn:
            result = self._start_result(conn, suggestion, None)
        _publish_suggestions_changed()
        return result

    def _undo_organize(self, suggestion_id: int, public_id: str, *, actor: Actor) -> None:
        key = f"suggestion:{suggestion_id}"
        with self.repository.connect() as conn:
            inbox = self.repository.get_inbox(conn)
            moved = self.repository.find_event(conn, self._dedupe(f"{key}:move"))
            matter = self._require_matter(conn, public_id)
            kept = {
                int(item["id"]) for item in self.repository.list_items(conn, int(matter["id"]))
            }
        item_ids = [i for i in (moved or {}).get("payload", {}).get("item_ids", []) if i in kept]
        if moved is not None and inbox is not None and item_ids:
            move_items(
                self,
                public_id,
                item_ids,
                str(inbox["public_id"]),
                expected_version=None,
                idempotency_key=f"{key}:undo:move",
                source="assistant_suggestion",
                actor=actor,
                reverses_event_id=int(moved["id"]),
            )
        self._trash_if_empty(public_id, key=f"{key}:undo", actor=actor)

    def _trash_if_empty(self, public_id: str, *, key: str, actor: Actor) -> None:
        with self.repository.connect() as conn:
            matter = self._require_matter(conn, public_id)
        if matter["deleted_at"] is not None or self.list_items(public_id):
            return
        version = int(matter["version"])
        self.trash(
            public_id,
            expected_version=version,
            idempotency_key=f"{key}:matter:trash:{version}",
            source="assistant_suggestion",
            actor=actor,
        )

    def withdraw_suggestion(self, suggestion_id: int) -> None:
        """前提不成立了的提议收回，记成 `expired`。用户没有表态，所以不挡以后再提。"""
        now = self.clock_ms()
        with self._transaction() as conn:
            self._transition(
                conn, suggestion_id, "state='expired', resolved_at=?, updated_at=?", (now, now)
            )
        _publish_suggestions_changed()

    def _current_version(self, public_id: str) -> int:
        with self.repository.connect() as conn:
            return int(self._require_matter(conn, public_id)["version"])

    def later_suggestion(
        self, suggestion_id: int, *, later_until_ms: int, actor: Actor
    ) -> dict[str, Any]:
        """「稍后」：`pending` / `later` → `later`，推到 ``later_until_ms``（绝对时刻，须晚于
        现在）。不算纠正。到期后不改状态，由读模型在读的时候重新列出。"""
        self._validate_actor(actor)
        later_until = self._require_epoch_ms("later_until_ms", later_until_ms)
        now = self.clock_ms()
        if later_until is None or later_until <= now:
            raise MatterError("E_INVALID_ARG", "later_until_ms must be in the future")
        with self._transaction() as conn:
            self._transition(
                conn,
                suggestion_id,
                "state='later', later_until=?, updated_at=?",
                (later_until, now),
            )
            suggestion = self.repository.get_suggestion(conn, suggestion_id)
        _publish_suggestions_changed()
        return self._exit_result(suggestion)

    def decline_suggestion(self, suggestion_id: int, *, actor: Actor) -> dict[str, Any]:
        """「不需要」：`pending` / `later` → `declined`（终态，没有服务端撤销）。挂在它上面的
        信号记一条 `declined` 纠正，进下一次分诊的纠正示例。"""
        self._validate_actor(actor)
        now = self.clock_ms()
        with self._transaction() as conn:
            self._transition(
                conn,
                suggestion_id,
                "state='declined', resolved_at=?, updated_at=?",
                (now, now),
            )
            conn.execute(
                "UPDATE matter_intake SET corrected_to=?, corrected_at=?, updated_at=? "
                "WHERE suggestion_id=?",
                (MatterIntakeCorrection.DECLINED.value, now, now, suggestion_id),
            )
            suggestion = self.repository.get_suggestion(conn, suggestion_id)
        _publish_suggestions_changed()
        return self._exit_result(suggestion)

    # ── 主动通知的记号（契约 6.3、6.4）───────────────────────────────────────

    def mark_suggestions_notified(self, suggestion_ids: Sequence[int]) -> int:
        """主动层就这些建议做过一次投递决定（发出或延后都算）后写 `notified_at`，
        日间查看不再把它们挑出来。只写还没写过的；不动 `updated_at`，也不发 `assistant.changed`：
        这一笔不是建议内容的变化，界面上不显示，不该让日间查看的水位、牌面的
        `source_updated_at_ms` 跟着变，也不该让前端白刷新一次决策队列。返回写到的条数。"""
        ids = sorted({int(value) for value in suggestion_ids})
        if not ids:
            return 0
        marks = ",".join("?" for _ in ids)
        with self._transaction() as conn:
            updated = conn.execute(
                f"UPDATE matter_suggestion SET notified_at=? "
                f"WHERE id IN ({marks}) AND notified_at IS NULL",
                (self.clock_ms(), *ids),
            ).rowcount
        return updated

    # ── 每日清理（契约 4.1、6.6）─────────────────────────────────────────────

    def daily_cleanup(self) -> dict[str, int]:
        """两张事项表的过期和删旧行，`ProactiveWorker` 每个本地日调一次。返回各项条数。

        - 信号：`pending` / `queued` 等了超过 48 小时 → `expired`，从进入队列算起（回看会把
          几天前写的信号重新排队）；终态的 `decided_at` 早于 30 天前 → 删除。邀请的不删：重复会议的
          邀请可以一直不回，记录没了就会再提一次。
        - 建议：`pending` 建了超过 14 天、`later` 到期超过 14 天 → `expired`；终态的
          `resolved_at` 早于 90 天前 → 删除。
        """
        now = self.clock_ms()
        stale_before = now - SUGGESTION_STALE_MS
        with self._transaction() as conn:
            counts = {
                "intake_expired": conn.execute(
                    "UPDATE matter_intake SET state='expired', decided_at=?, updated_at=? "
                    "WHERE state IN ('pending','queued') AND updated_at < ?",
                    (now, now, now - INTAKE_MAX_AGE_MS),
                ).rowcount,
                "intake_deleted": conn.execute(
                    "DELETE FROM matter_intake WHERE state IN ('done','failed','expired') "
                    "AND decided_at < ? AND COALESCE(rule_code, '') <> ?",
                    (now - INTAKE_RETENTION_MS, CALENDAR_RULE_CODES[CALENDAR_INVITE]),
                ).rowcount,
                "suggestions_expired": conn.execute(
                    "UPDATE matter_suggestion SET state='expired', resolved_at=?, updated_at=? "
                    "WHERE (state='pending' AND created_at < ?) "
                    "OR (state='later' AND later_until < ?)",
                    (now, now, stale_before, stale_before),
                ).rowcount,
                "suggestions_deleted": conn.execute(
                    "DELETE FROM matter_suggestion WHERE state IN ('started','declined','expired') "
                    "AND resolved_at < ?",
                    (now - SUGGESTION_RETENTION_MS,),
                ).rowcount,
            }
        if counts["suggestions_expired"] or counts["suggestions_deleted"]:
            _publish_suggestions_changed()
        return counts

    # ── 内部 ──────────────────────────────────────────────────────────────────

    def _require_suggestion(
        self, conn: sqlite3.Connection, suggestion_id: int
    ) -> dict[str, Any]:
        suggestion = self.repository.get_suggestion(conn, int(suggestion_id))
        if suggestion is None:
            raise MatterError("E_NOT_FOUND", f"suggestion {suggestion_id} not found")
        return suggestion

    @staticmethod
    def _require_open_suggestion(suggestion: Mapping[str, Any]) -> None:
        if suggestion["state"] not in _OPEN_STATES:
            raise MatterError("E_INVALID_STATE", f"suggestion is already {suggestion['state']}")

    def _transition(
        self, conn: sqlite3.Connection, suggestion_id: int, assignments: str, params: tuple
    ) -> None:
        """带原状态的条件更新（契约 4.1）。没更新到时再读一次，分出 404 和 409。"""
        updated = conn.execute(
            f"UPDATE matter_suggestion SET {assignments} "
            "WHERE id=? AND state IN ('pending','later')",
            (*params, int(suggestion_id)),
        ).rowcount
        if not updated:
            self._require_open_suggestion(self._require_suggestion(conn, suggestion_id))

    @staticmethod
    def _link_intakes(
        conn: sqlite3.Connection, suggestion_id: int, intake_ids: Sequence[int], now: int
    ) -> int:
        if not intake_ids:
            return 0
        marks = ",".join("?" for _ in intake_ids)
        return conn.execute(
            f"UPDATE matter_intake SET suggestion_id=?, updated_at=? "
            f"WHERE id IN ({marks}) AND suggestion_id IS NULL",
            (suggestion_id, now, *intake_ids),
        ).rowcount

    @staticmethod
    def _normalized_source_resource(source_resource: Mapping[str, Any]) -> dict[str, str]:
        provider = str(source_resource.get("provider") or "").strip().lower()
        kind = str(source_resource.get("kind") or "").strip()
        external_key = str(source_resource.get("external_key") or "").strip()
        if not provider or not kind or not external_key:
            raise MatterError(
                "E_INVALID_ARG", "source_resource needs provider, kind and external_key"
            )
        return {
            "provider": provider,
            "kind": kind,
            "external_key": normalize_resource_key(provider, kind, external_key),
        }

    @staticmethod
    def _resource_spec(conn: sqlite3.Connection, spec: Mapping[str, Any]) -> dict[str, Any]:
        """`_upsert_resource` 的入参。邮件资料补上主题当标题（同线程订阅自动关联的写法），
        会议补上会议名，别的资料只带身份，标题和摘要由 `_upsert_resource` 按现有规则补。"""
        values: dict[str, Any] = {
            "provider": spec["provider"],
            "kind": spec["kind"],
            "external_key": spec["external_key"],
        }
        if spec["provider"] == EMAIL_PROVIDER and spec["kind"] == "email":
            internal_id = int(str(spec["external_key"]).split(":", 1)[1])
            row = conn.execute(
                "SELECT subject FROM email_metadata WHERE internal_id=?", (internal_id,)
            ).fetchone()
            values["title"] = row["subject"] if row else None
            values["metadata"] = {"internal_id": internal_id}
        elif spec["provider"] == EMAIL_PROVIDER and spec["kind"] == "event":
            row = conn.execute(
                "SELECT summary FROM calendar_event WHERE ical_uid=? AND deleted_at IS NULL "
                "ORDER BY recurrence_id IS NOT NULL LIMIT 1",
                (str(spec["external_key"]).split(":", 1)[1],),
            ).fetchone()
            values["title"] = row["summary"] if row else None
        return values

    def _start_result(
        self,
        conn: sqlite3.Connection,
        suggestion: Mapping[str, Any],
        dispatch_error_code: str | None,
    ) -> dict[str, Any]:
        matter_id = suggestion["started_matter_id"]
        item_id = suggestion["started_item_id"]
        dispatch_id = suggestion["started_dispatch_id"]
        matter = self.repository.get_matter_by_id(conn, matter_id) if matter_id else None
        item = (
            self.repository.get_item(conn, matter_id, item_id)
            if matter_id and item_id
            else None
        )
        dispatch = self.repository.get_dispatch(conn, dispatch_id) if dispatch_id else None
        if dispatch and dispatch["state"] == MatterItemDispatchState.FAILED.value:
            dispatch_error_code = (dispatch.get("error") or {}).get("code") or dispatch_error_code
        return {
            "suggestion": dict(suggestion),
            "matter": matter,
            "item": item,
            "dispatch": dispatch,
            "dispatch_error_code": dispatch_error_code,
        }

    @staticmethod
    def _exit_result(suggestion: Mapping[str, Any] | None) -> dict[str, Any]:
        return {
            "suggestion": dict(suggestion) if suggestion else None,
            "matter": None,
            "item": None,
            "dispatch": None,
            "dispatch_error_code": None,
        }
