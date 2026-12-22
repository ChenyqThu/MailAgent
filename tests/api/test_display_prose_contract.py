"""后端不新增给界面看的句子（R3-COPY-API）。

遍历全部路由的响应模型（含嵌套模型）。字段名像「给人看的话」（why / reason / title /
message / summary …）且类型是字符串（不是 Literal / Enum）的，必须在 ``FIELD_CLASS``
里表态它是什么。后端自己拼的句子只允许出现在 ``LEGACY_BACKEND_PROSE``，这份名单只许删
不许加：新的界面文案一律给结构化字段（枚举 + 参数），句子由前端按界面语言组织。

请求模型（*Request）不查。``diagnostic`` 类可以是任意语言的原文，但前端只能经
describeError / TechnicalDetails 显示（归 R3-ERR 管）。
"""

from __future__ import annotations

import enum
import re
import typing

from fastapi.routing import APIRoute
from pydantic import BaseModel

from src.api.app import app

DISPLAY_FIELD_NAME = re.compile(
    r"^(why|reason|reasons|label|labels|message|summary|hint|title|body|badge|badges|detail|"
    r"details|description|text|note|headline|caption|subtitle|display_name|error|last_error)$"
)

#: user_content  用户或外部系统写的内容（邮件、日历、网页、用户起的名字），原样显示
#: llm_output    模型生成的内容
#: diagnostic    错误原文与诊断信息，只进「复制详情」
#: proper_name   名字（人名、连接器名、文件夹名、工具标题）
#: enum_code     机器可读的取值，前端映射成文案
#: agent_facing  写给 Agent / MCP 客户端的说明（工具描述），界面只作原文展示
FIELD_CLASSES = frozenset(
    {"user_content", "llm_output", "diagnostic", "proper_name", "enum_code", "agent_facing"}
)

FIELD_CLASS: dict[str, str] = {
    # 助手自己加的任务用的是模型写的标题。
    "ActivityDoneDto.title": "llm_output",
    "AdminHealthData.error": "diagnostic",
    "AgendaEntry.title": "user_content",
    "AgentPolicyRuleDto.note": "user_content",
    "AgentRunHistoryItemData.error": "diagnostic",
    "AgentRunHistoryItemData.summary": "llm_output",
    "AgentSkillFetchManifestDto.description": "agent_facing",
    "AgentSkillFetchManifestDto.title": "proper_name",
    "AttachmentTextResponse.hint": "diagnostic",
    # 建议标题、提案摘要是模型输出，事项和行动项标题按更严的一档登记（阶段 2 契约 9.6）。
    "BriefEntryDto.title": "llm_output",
    "CalendarEventDetail.description": "user_content",
    "CalendarEventDetail.summary": "user_content",
    "CalendarOccurrence.summary": "user_content",
    "CalendarSyncStateItem.last_error": "diagnostic",
    "ChatGroupThreadCreateData.title": "user_content",
    "ChatGroupThreadSummaryData.title": "user_content",
    "ChatGroupTurnItemData.error": "diagnostic",
    "ChatKosDoctorCheckData.detail": "diagnostic",
    "ChatRunSummaryData.error": "diagnostic",
    "ChatSessionData.title": "user_content",
    "ChatSessionListItemData.title": "user_content",
    "ConnectorCatalogEntryDto.display_name": "proper_name",
    "ConnectorFlowViewDto.error": "diagnostic",
    "ConnectorInstallMutationData.error": "diagnostic",
    "ConnectorInstallStatusData.error": "diagnostic",
    "ConnectorSelfHostedPresetDto.display_name": "proper_name",
    "ConnectorStatusData.display_name": "proper_name",
    "ConnectorStatusData.last_error": "diagnostic",
    "ConnectorSummaryDto.display_name": "proper_name",
    "ConnectorSummaryDto.last_error": "diagnostic",
    "ConnectorToolItemDto.description": "agent_facing",
    "ConnectorUpdateData.error": "diagnostic",
    "ContactAgentHistoryItemDto.last_error": "diagnostic",
    "ContactChipDto.display_name": "proper_name",
    "ContactDetailResponse.display_name": "proper_name",
    "ContactManagerResponse.display_name": "proper_name",
    "ContactMatterDto.title": "user_content",
    "ContactMergeResponse.display_name": "proper_name",
    "ContactPreviousManagerDto.display_name": "proper_name",
    "ContactProfileDocumentDto.summary": "llm_output",
    "ContactRelPersonDto.display_name": "proper_name",
    "ContactRowDto.display_name": "proper_name",
    "ContactSuggestionBulkBlockedItem.message": "diagnostic",
    "ContactSuggestionBulkSkippedItem.reason": "enum_code",
    "DeadLetterItem.last_error": "diagnostic",
    "DecisionMatterRefDto.title": "user_content",
    "DecisionReviewDto.summary": "llm_output",
    "DecisionSendDto.body": "llm_output",
    # 快速添加回落按行拆时 title 是用户原文，按更严的一档登记（阶段 2 契约 9.3）。
    "DecisionStartDto.title": "llm_output",
    "DecisionStartDto.why": "llm_output",
    "EmailAIFieldsItem.last_error": "diagnostic",
    "FolderDiscoverItemDto.display_name": "proper_name",
    "FolderTreeNodeDto.display_name": "proper_name",
    "HistorySyncJobDto.last_error": "diagnostic",
    "JobDetailData.last_error": "diagnostic",
    "KosHealthSnapshot.detail": "diagnostic",
    "LibraryFileImageData.hint": "diagnostic",
    "LibraryFileTextData.hint": "diagnostic",
    "LibraryMountRecordData.label": "user_content",
    "LibraryMountSummaryDto.label": "user_content",
    "LibraryPublishBundleData.title": "user_content",
    "LlmModelsData.error": "diagnostic",
    "LlmProviderLastTestDto.error": "diagnostic",
    "LlmProviderModelsData.error": "diagnostic",
    "LlmProviderProbeData.error": "diagnostic",
    "LlmSelfTestData.detail": "diagnostic",
    "LlmSelfTestData.reasons": "diagnostic",
    "MatterCreateDraftBodyDto.title": "llm_output",
    "MatterDto.title": "user_content",
    # 前置任务的行动项标题：助手也能写行动项标题，按更严的一档登记（同 BriefEntryDto.title）。
    "MatterItemDepBlockerDto.title": "llm_output",
    "MatterNextActionDto.title": "user_content",
    "MatterResourceLinkHitDto.title": "user_content",
    "MatterRunPlanStepDto.note": "llm_output",
    "MatterRunPlanStepDto.title": "llm_output",
    "MatterRunStepDto.caption": "llm_output",
    "MatterStakeholderSummaryDto.display_name": "proper_name",
    "MatterUpdateDroppedDto.label": "llm_output",
    "MatterUpdateDroppedDto.reason": "enum_code",
    "MatterUpdateDto.summary": "llm_output",
    "MatterUpdateSummaryDto.summary": "llm_output",
    "MatterUpdateWriteDto.title": "llm_output",
    "McpApiKeyDto.label": "user_content",
    "LaterSuggestionDto.title": "llm_output",
    "LaterSuggestionDto.why": "llm_output",
    "McpAvailableToolOptionDto.title": "proper_name",
    "McpExposedToolDto.description": "agent_facing",
    "McpExposedToolDto.title": "proper_name",
    "McpProbeData.detail": "diagnostic",
    "ProjectProgressRunItemData.error": "diagnostic",
    "ReportAgentConfigData.description": "user_content",
    "ReportAgentConfigData.title": "user_content",
    "ReportDetailData.error": "diagnostic",
    "ReportDetailData.headline": "llm_output",
    "ReportListItemData.error": "diagnostic",
    "ReportListItemData.headline": "llm_output",
    "ReportRunNowData.error": "diagnostic",
    "ReportRunNowData.headline": "llm_output",
    "SkillAvailability.reason": "diagnostic",
    "SkillDef.description": "agent_facing",
    "SkillDef.title": "proper_name",
    "SuggestionDto.title": "llm_output",
    "SuggestionDto.why": "llm_output",
    "TeamsAttachmentReadData.hint": "diagnostic",
    "TeamsAttachmentReadData.text": "user_content",
    "TeamsMeetingContextEventDto.summary": "user_content",
    "TeamsSyncProgressDto.error": "diagnostic",
    "TeamsTranscriptEntryDto.text": "user_content",
    "TodayReplyItem.title": "user_content",
    "ToolDef.description": "agent_facing",
    "ToolDef.title": "proper_name",
    "WebFetchData.text": "user_content",
    "WebFetchData.title": "user_content",
    "WebSearchResultItem.title": "user_content",
}

#: 后端拼好、界面直接显示的句子。只许删不许加。
#: 前端迁到结构化字段后，删掉旧字段并从这里删除。
LEGACY_BACKEND_PROSE: dict[str, str] = {
    # 界面按 reason 组句（attentionReasonText），只在还没有 reason 的老信号上回落显示它；
    # ai-gateway 的 matter_attention_list 工具也把它原样交给模型。前端去掉回落后再定去留。
    "MatterAttentionSignalDto.why": "R3-COPY-API attention",
    # 通知中心第二期（NotifyCenter.publish 加 kind + params）。
    "NotificationItemDto.title": "R3-COPY-API 第二期",
    "NotificationItemDto.body": "R3-COPY-API 第二期",
    "SystemAlertItem.title": "R3-COPY-API 第二期",
    "SystemAlertItem.message": "R3-COPY-API 第二期",
    # 重新认证结果的中文提示句；已有 code，前端可按 code 组句后删除。
    "DavMailReauthCompleteData.message": "R3B1C 普查发现",
}

#: 冻结时的名单。LEGACY_BACKEND_PROSE 只能是它的子集。
_LEGACY_CEILING = frozenset(
    {
        "MatterAttentionSignalDto.why",
        "NotificationItemDto.title",
        "NotificationItemDto.body",
        "SystemAlertItem.title",
        "SystemAlertItem.message",
        "DavMailReauthCompleteData.message",
    }
)


def _collect_models(annotation: typing.Any, out: set[type[BaseModel]]) -> None:
    if isinstance(annotation, type) and issubclass(annotation, BaseModel):
        if annotation in out:
            return
        out.add(annotation)
        for field in annotation.model_fields.values():
            _collect_models(field.annotation, out)
        return
    for arg in typing.get_args(annotation):
        _collect_models(arg, out)


def _holds_text(annotation: typing.Any) -> bool:
    if annotation is str:
        return True
    origin = typing.get_origin(annotation)
    if origin is typing.Literal:
        return False
    if isinstance(annotation, type) and issubclass(annotation, enum.Enum):
        return False
    if origin is dict:
        # 键是机器键，只看值。
        args = typing.get_args(annotation)
        return len(args) == 2 and _holds_text(args[1])
    return any(_holds_text(arg) for arg in typing.get_args(annotation))


def _response_models() -> set[type[BaseModel]]:
    models: set[type[BaseModel]] = set()
    for route in app.routes:
        if isinstance(route, APIRoute) and route.response_model is not None:
            _collect_models(route.response_model, models)
    return {model for model in models if not model.__name__.endswith("Request")}


def _display_text_fields() -> set[str]:
    return {
        f"{model.__name__}.{name}"
        for model in _response_models()
        for name, field in model.model_fields.items()
        if DISPLAY_FIELD_NAME.match(name) and _holds_text(field.annotation)
    }


def test_scan_canary() -> None:
    fields = _display_text_fields()
    # 扫描坏了（例如响应模型收集方式变了）时先在这里红，而不是空集合假绿。
    assert {"MatterAttentionSignalDto.why", "MatterDto.title", "SkillDef.title"} <= fields
    assert len(fields) >= 80


def test_every_display_text_field_is_classified() -> None:
    fields = _display_text_fields()
    unclassified = sorted(fields - set(FIELD_CLASS) - set(LEGACY_BACKEND_PROSE))
    assert not unclassified, (
        "这些响应字段像是给人看的文字，但没有表态。用户或模型写的内容、名字、诊断信息请在 "
        "FIELD_CLASS 里分类；要给界面显示的解释句请改成结构化字段（枚举 + 参数），"
        "句子交给前端按界面语言组织：\n" + "\n".join(f"  {name}" for name in unclassified)
    )


def test_classification_table_has_no_stale_or_unknown_entries() -> None:
    fields = _display_text_fields()
    stale = sorted((set(FIELD_CLASS) | set(LEGACY_BACKEND_PROSE)) - fields)
    assert not stale, "这些字段已经不存在了，请从分类表里删掉：\n" + "\n".join(stale)
    unknown = {name: cls for name, cls in FIELD_CLASS.items() if cls not in FIELD_CLASSES}
    assert not unknown, f"未知分类：{unknown}"
    assert not set(FIELD_CLASS) & set(LEGACY_BACKEND_PROSE)


def test_legacy_backend_prose_only_shrinks() -> None:
    added = sorted(set(LEGACY_BACKEND_PROSE) - _LEGACY_CEILING)
    assert not added, (
        "LEGACY_BACKEND_PROSE 只许删不许加。新的界面文案请给结构化字段：\n" + "\n".join(added)
    )
