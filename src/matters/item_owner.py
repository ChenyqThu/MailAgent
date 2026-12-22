"""行动项归属「我的 / 交给助手」的切换（阶段 2 契约 5.2、9.4）。

归属写在已有的 `matter_item.owner_kind`：`agent` 读作「交给助手」，其余读作「我的」。改归属
不改执行档位。改成「交给助手」且没有活跃派发时立即派发一次，档位取行动项自己的
`exec_profile`（空 = 按自主档位，见 `dispatch_item`）；已有活跃派发时不再派，返回现有的那一个。改回「我的」
不取消正在跑的派发，取消仍走派发块上现有的「取消派发」。

改成「交给助手」时如果被没完成的前置任务挡住（阶段 3 契约 9.4），照样改归属，但不派发，
返回 ``dispatch: null`` 和 ``blocked_by``；前置完成之后也不会自动派发（Q7）。

Gateway 和 MCP 写 `owner_kind` 只改标签、不派发；只有这里会顺带派发。
"""

from __future__ import annotations

from typing import Any

from .item_deps import blocked_by
from .models import MATTER_OWNER_CHOICES, MatterItemDispatchState, MatterOwnerChoice
from .service import Actor, MatterError, MatterService
from .service_dispatch import CLOSED_ITEM_STATUSES


def set_item_owner(
    service: MatterService,
    public_id: str,
    item_id: int,
    *,
    owner: str,
    idempotency_key: str,
    source: str,
    actor: Actor,
) -> dict[str, Any]:
    """返回 `update_item` 的结果，另带 ``dispatch``、``dispatch_error_code``；被前置任务
    挡住时再带 ``blocked_by``（没完成的前置，``dispatch_error_code`` 为空）。

    派发失败不回滚归属：归属照样改成「交给助手」，``dispatch_error_code`` 带上原因，
    用户可以在派发块上重新派（同建议「开始」的处理，契约 4.3 第 5 步）。
    """
    if owner not in MATTER_OWNER_CHOICES:
        raise MatterError("E_INVALID_ARG", f"owner must be one of {MATTER_OWNER_CHOICES}")
    to_agent = owner == MatterOwnerChoice.AGENT.value
    with service.repository.connect() as conn:
        matter = service.repository.get_matter(conn, public_id)
        if not matter:
            raise MatterError("E_MATTER_NOT_FOUND", f"matter {public_id} not found")
        item = service.repository.get_item(conn, int(matter["id"]), item_id)
    if not item or item.get("deleted_at") is not None:
        raise MatterError("E_CHILD_NOT_FOUND", f"item {item_id} not found")
    # 先拦再改：否则标签已经改成「交给助手」，派发却因为已结束而派不出去。
    if to_agent and str(item.get("status") or "") in CLOSED_ITEM_STATUSES:
        raise MatterError("E_INVALID_STATE", f"item is already {item.get('status')}")

    # 非 action 的行动项由 `_normalize_item` 拒绝（owner_kind 属于 ACTION_ONLY_ITEM_FIELDS）。
    result = service.update_item(
        public_id,
        item_id,
        {"owner_kind": "agent" if to_agent else "user"},
        expected_version=int(matter["version"]),
        idempotency_key=idempotency_key,
        source=source,
        actor=actor,
    )

    dispatch = None
    dispatch_error_code = None
    blockers = None
    if to_agent:
        with service.repository.connect() as conn:
            dispatch = service.repository.get_active_dispatch(conn, item_id)
        if dispatch is None:
            try:
                dispatched = service.dispatch_item(
                    public_id,
                    item_id,
                    idempotency_key=f"{idempotency_key}:dispatch",
                    source=source,
                    actor=actor,
                )
            except MatterError as exc:
                if exc.code == "E_DEP_BLOCKED":
                    with service.repository.connect() as conn:
                        blockers = blocked_by(conn, item_id)
                else:
                    dispatch_error_code = exc.code
            else:
                dispatch = dispatched["dispatch"]
                # 派发推进了事项版本，返回派发之后的那一份。
                result = {**result, "matter": dispatched["matter"], "version": dispatched["version"]}
        if dispatch and dispatch["state"] == MatterItemDispatchState.FAILED.value:
            dispatch_error_code = (dispatch.get("error") or {}).get("code") or dispatch_error_code
    result = {**result, "dispatch": dispatch, "dispatch_error_code": dispatch_error_code}
    if blockers is not None:
        result["blocked_by"] = blockers
    return result
