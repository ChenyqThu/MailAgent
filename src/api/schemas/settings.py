"""Pydantic response models for `/api/notion-agent/*`, `/api/settings*`, `/api/env`, `/api/prompts/*`."""

from __future__ import annotations

from typing import Optional

from pydantic import BaseModel, ConfigDict


class NotionAgentConfigData(BaseModel):
    accountPath: str
    cliPath: str
    cliFound: bool
    configured: bool
    tokenPresent: bool
    userName: Optional[str] = None
    userEmail: Optional[str] = None
    spaceName: Optional[str] = None
    spaceId: Optional[str] = None
    agentName: Optional[str] = None
    agentPageId: Optional[str] = None
    agentAccessory: Optional[str] = None
    defaultModel: Optional[str] = None
    timezone: Optional[str] = None


class NotionAgentListItemData(BaseModel):
    model_config = ConfigDict(extra="allow")


class SecretsStatusData(BaseModel):
    cliApiKey: bool
    llmApiKey: bool
    llmTranslateApiKey: bool
    customApiKey: bool


class PersistentSettingsData(BaseModel):
    model_config = ConfigDict(extra="allow")

    dbPath: Optional[str] = None
    attachmentDir: Optional[str] = None
    pollIntervalSec: int
    notionAgentPageId: Optional[str] = None
    notionAgentName: Optional[str] = None
    customApiEndpoint: Optional[str] = None
    autoDownloadUpdates: bool
    userEmail: Optional[str] = None
    signature: Optional[str] = None
    trayEnabled: bool
    dockBadgeEnabled: bool
    suppressBannerWhenFocused: bool
    notificationAuthState: str
    notificationLastTestedAt: Optional[int] = None
    notificationChannelPrefs: dict[str, str]


class EnvSnapshotData(BaseModel):
    path: str
    exists: bool
    values: dict[str, str]
    managedKeys: list[str]
    secretKeys: list[str]


class PromptInfoData(BaseModel):
    slot: str
    path: str
    exists: bool


class PromptContentData(PromptInfoData):
    content: str


__all__ = [
    "EnvSnapshotData",
    "NotionAgentConfigData",
    "NotionAgentListItemData",
    "PersistentSettingsData",
    "PromptContentData",
    "PromptInfoData",
    "SecretsStatusData",
]
