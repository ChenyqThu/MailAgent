"""Loopback HTTP client for the Node Teams Bridge (Contract 1 §1.3 & §1.6)."""

from __future__ import annotations

import os
import urllib.parse
from pathlib import Path
from typing import Any, Optional, Sequence

import httpx

from src.teams.constants import (
    DEFAULT_BRIDGE_HOST,
    DEFAULT_TEAMS_BRIDGE_PORT,
    DEV_TOKEN_FILENAME,
    LOCAL_TOKEN_HEADER,
)


class TeamsBridgeError(Exception):
    """Typed error raised when the Node Teams Bridge returns ``ok=false`` or is unreachable."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        http_status: int = 500,
        retryable: bool = False,
        retry_after_ms: Optional[int] = None,
    ) -> None:
        super().__init__(f"[{code}] {message}")
        self.code = code
        self.message = message
        self.http_status = http_status
        self.retryable = retryable
        self.retry_after_ms = retry_after_ms


BridgeError = TeamsBridgeError


def _default_teams_data_dir() -> Path:
    data_root = os.environ.get("MAILAGENT_DATA_ROOT")
    if data_root:
        return Path(os.path.abspath(os.path.expanduser(data_root))) / "teams"
    return Path.cwd() / "data" / "teams"


def resolve_local_api_token(teams_data_dir: Optional[str | Path] = None) -> Optional[str]:
    """Resolve ``X-MailAgent-Local-Token`` from env or dev-only ``bridge.dev.token``.

    Reads ``TEAMS_BRIDGE_LOCAL_TOKEN`` (dedicated Teams Bridge secret) or
    ``<teams_data_dir>/bridge.dev.token`` ONLY when ``MAILAGENT_API_DEV=true``.
    Never falls back to ``MAILAGENT_LOCAL_API_TOKEN``.
    """
    bridge_token = os.environ.get("TEAMS_BRIDGE_LOCAL_TOKEN", "").strip()
    if bridge_token:
        return bridge_token

    is_dev = os.environ.get("MAILAGENT_API_DEV", "").strip().lower() == "true"
    if not is_dev:
        return None

    base_dir = Path(teams_data_dir) if teams_data_dir else _default_teams_data_dir()
    token_path = base_dir / DEV_TOKEN_FILENAME
    try:
        if token_path.is_file():
            tok = token_path.read_text(encoding="utf-8").strip()
            return tok or None
    except OSError:
        return None
    return None


class TeamsBridgeClient:
    """Async HTTP client talking solely to ``http://127.0.0.1:<port>/internal/v1/*``."""

    def __init__(
        self,
        *,
        port: int = DEFAULT_TEAMS_BRIDGE_PORT,
        host: str = DEFAULT_BRIDGE_HOST,
        base_url: Optional[str] = None,
        token: Optional[str] = None,
        teams_data_dir: Optional[str | Path] = None,
        timeout: float = 30.0,
        transport: Optional[httpx.AsyncBaseTransport] = None,
    ) -> None:
        self.base_url = (base_url or f"http://{host}:{int(port)}").rstrip("/")
        self._explicit_token = token
        self._teams_data_dir = teams_data_dir
        self._timeout = timeout
        self._transport = transport
        self._client: Optional[httpx.AsyncClient] = None

    def _get_token(self) -> str:
        if self._explicit_token:
            return self._explicit_token
        tok = resolve_local_api_token(self._teams_data_dir)
        if not tok:
            raise TeamsBridgeError(
                "AUTH_REQUIRED",
                "Local bridge API token unavailable",
                http_status=401,
                retryable=False,
            )
        return tok

    def _get_client(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            kwargs: dict[str, Any] = {
                "base_url": self.base_url,
                "timeout": self._timeout,
                "trust_env": False,
                "follow_redirects": False,
                # A stalled event loop can let the bridge time out an idle connection after
                # httpx picked it for a request, which then fails with ReadError. Loopback
                # connects are cheap, so never reuse one.
                "limits": httpx.Limits(max_keepalive_connections=0),
            }
            if self._transport is not None:
                kwargs["transport"] = self._transport
            self._client = httpx.AsyncClient(**kwargs)
        return self._client

    async def aclose(self) -> None:
        if self._client is not None and not self._client.is_closed:
            await self._client.aclose()
            self._client = None

    async def _request_json(
        self,
        method: str,
        path: str,
        *,
        params: Optional[dict[str, Any]] = None,
        json_body: Optional[dict[str, Any]] = None,
    ) -> Any:
        headers = {LOCAL_TOKEN_HEADER: self._get_token()}
        clean_params = (
            {k: v for k, v in params.items() if v is not None} if params else None
        )
        client = self._get_client()
        try:
            resp = await client.request(
                method,
                path,
                params=clean_params,
                json=json_body,
                headers=headers,
            )
        except httpx.TimeoutException as exc:
            raise TeamsBridgeError(
                "TIMEOUT",
                f"Bridge request timed out: {path}",
                http_status=504,
                retryable=(method.upper() == "GET"),
            ) from exc
        except httpx.HTTPError as exc:
            raise TeamsBridgeError(
                "NETWORK_ERROR",
                f"Bridge unreachable: {type(exc).__name__} {exc}".rstrip(),
                http_status=502,
                retryable=(method.upper() == "GET"),
            ) from exc

        try:
            payload = resp.json()
        except ValueError as exc:
            raise TeamsBridgeError(
                "UPSTREAM_ERROR",
                f"Bridge returned non-JSON HTTP {resp.status_code}",
                http_status=resp.status_code,
                retryable=False,
            ) from exc

        if isinstance(payload, dict) and payload.get("ok") is True:
            return payload.get("data")

        err = payload.get("error") if isinstance(payload, dict) else None
        if isinstance(err, dict):
            raise TeamsBridgeError(
                str(err.get("code") or "UPSTREAM_ERROR"),
                str(err.get("message") or f"HTTP {resp.status_code}"),
                http_status=resp.status_code,
                retryable=bool(err.get("retryable", False)),
                retry_after_ms=err.get("retryAfterMs"),
            )
        raise TeamsBridgeError(
            "UPSTREAM_ERROR",
            f"Bridge error HTTP {resp.status_code}",
            http_status=resp.status_code,
            retryable=False,
        )

    # ------------------------------------------------------------------
    # Health & Control
    # ------------------------------------------------------------------

    async def get_health(self) -> dict[str, Any]:
        return await self._request_json("GET", "/internal/v1/health")

    async def health(self) -> dict[str, Any]:
        return await self.get_health()

    async def get_auth_status(self) -> dict[str, Any]:
        return await self._request_json("GET", "/internal/v1/auth/status")

    async def get_push_status(self) -> dict[str, Any]:
        return await self._request_json("GET", "/internal/v1/push/status")

    async def pause_sync(self) -> dict[str, Any]:
        return await self._request_json("POST", "/internal/v1/sync/pause")

    async def resume_sync(self) -> dict[str, Any]:
        return await self._request_json("POST", "/internal/v1/sync/resume")

    # ------------------------------------------------------------------
    # Conversations, Messages, Activity & CSA
    # ------------------------------------------------------------------

    async def list_conversations(
        self,
        *,
        limit: int = 200,
        page: Optional[str] = None,
        priority: str = "p1",
    ) -> dict[str, Any]:
        return await self._request_json(
            "GET",
            "/internal/v1/conversations",
            params={"limit": limit, "page": page, "priority": priority},
        )

    async def get_conversation(
        self, conversation_id: str, *, priority: str = "p1"
    ) -> dict[str, Any]:
        cid = urllib.parse.quote(conversation_id, safe="")
        return await self._request_json(
            "GET",
            f"/internal/v1/conversations/{cid}",
            params={"priority": priority},
        )

    async def get_roster(
        self, conversation_id: str, *, priority: str = "p1"
    ) -> dict[str, Any]:
        cid = urllib.parse.quote(conversation_id, safe="")
        return await self._request_json(
            "GET",
            f"/internal/v1/conversations/{cid}/roster",
            params={"priority": priority},
        )

    async def get_messages(
        self,
        conversation_id: str,
        *,
        limit: int = 50,
        start_time: Optional[int] = None,
        cursor: Optional[str] = None,
        sync_state: Optional[str] = None,
        reply_to_message_id: Optional[int | str] = None,
        priority: str = "p1",
    ) -> dict[str, Any]:
        cid = urllib.parse.quote(conversation_id, safe="")
        return await self._request_json(
            "GET",
            f"/internal/v1/conversations/{cid}/messages",
            params={
                "limit": limit,
                "startTime": start_time,
                "cursor": cursor,
                "syncState": sync_state,
                "replyToMessageId": reply_to_message_id,
                "priority": priority,
            },
        )

    async def get_message(
        self,
        conversation_id: str,
        message_id: int | str,
        *,
        priority: str = "p0",
    ) -> dict[str, Any]:
        cid = urllib.parse.quote(conversation_id, safe="")
        mid = urllib.parse.quote(str(message_id), safe="")
        return await self._request_json(
            "GET",
            f"/internal/v1/conversations/{cid}/messages/{mid}",
            params={"priority": priority},
        )

    async def get_activity_feed(
        self,
        *,
        limit: int = 50,
        sync_state: Optional[str] = None,
    ) -> dict[str, Any]:
        return await self._request_json(
            "GET",
            "/internal/v1/activity-feed",
            params={"limit": limit, "syncState": sync_state},
        )

    async def get_csa_teams(self) -> dict[str, Any]:
        return await self._request_json("GET", "/internal/v1/csa/teams")

    async def get_csa_favorites(self) -> dict[str, Any]:
        return await self._request_json("GET", "/internal/v1/csa/favorites")

    # ------------------------------------------------------------------
    # Profiles, Read Horizon, Search & Media
    # ------------------------------------------------------------------

    async def resolve_profiles(
        self,
        mris: Sequence[str],
        *,
        priority: str = "p2",
    ) -> dict[str, Any]:
        return await self._request_json(
            "POST",
            "/internal/v1/profiles/resolve",
            json_body={"mris": list(mris), "priority": priority},
        )

    async def put_read_horizon(
        self, conversation_id: str, message_id: int | str
    ) -> dict[str, Any]:
        cid = urllib.parse.quote(conversation_id, safe="")
        return await self._request_json(
            "PUT",
            f"/internal/v1/conversations/{cid}/read-horizon",
            json_body={"messageId": str(message_id)},
        )

    async def search_messages(
        self,
        query: str,
        *,
        conversation_id: Optional[str] = None,
        limit: int = 25,
        from_index: int = 0,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {
            "query": query,
            "limit": limit,
            "from": from_index,
        }
        if conversation_id:
            body["conversationId"] = conversation_id
        return await self._request_json(
            "POST",
            "/internal/v1/search/messages",
            json_body=body,
        )

    # ------------------------------------------------------------------
    # M2 Outbound Messaging (ZERO auto-retry enforced in Bridge)
    # ------------------------------------------------------------------

    async def send_message(
        self,
        conversation_id: str,
        *,
        client_message_id: str,
        content: str,
        content_type: str = "markdown",
        reply_to_message_id: Optional[int | str] = None,
        quoted_message_id: Optional[int | str] = None,
        quoted_preview: Optional[str] = None,
        quoted_sender_name: Optional[str] = None,
        quoted_sender_mri: Optional[str] = None,
        quoted_sent_at_ms: Optional[int] = None,
        quoted_timestamp_label: Optional[str] = None,
        quote_context: Optional[dict[str, Any]] = None,
        subject: Optional[str] = None,
        mentions: Optional[Sequence[dict[str, Any]]] = None,
        files: Optional[Sequence[dict[str, Any]]] = None,
        inline_images: Optional[Sequence[dict[str, Any]]] = None,
        expected_user_mri: Optional[str] = None,
        expected_tenant_id: Optional[str] = None,
        expected_session_generation: Optional[int] = None,
    ) -> dict[str, Any]:
        cid = urllib.parse.quote(conversation_id, safe="")
        body: dict[str, Any] = {
            "clientMessageId": str(client_message_id),
            "content": content,
            "contentType": content_type,
        }
        if reply_to_message_id is not None:
            body["replyToMessageId"] = str(reply_to_message_id)
        if quoted_message_id is not None:
            body["quotedMessageId"] = str(quoted_message_id)
        if quoted_preview is not None:
            body["quotedPreview"] = quoted_preview
        if quoted_sender_name is not None:
            body["quotedSenderName"] = quoted_sender_name
        if quoted_sender_mri is not None:
            body["quotedSenderMri"] = quoted_sender_mri
        if quoted_sent_at_ms is not None:
            body["quotedSentAtMs"] = int(quoted_sent_at_ms)
        if quoted_timestamp_label is not None:
            body["quotedTimestampLabel"] = quoted_timestamp_label
        if quote_context is not None:
            body["quoteContext"] = quote_context
        if subject is not None:
            body["subject"] = subject
        if mentions is not None:
            body["mentions"] = list(mentions)
        if files is not None:
            body["files"] = list(files)
        if inline_images is not None:
            body["inlineImages"] = list(inline_images)
        if expected_user_mri is not None:
            body["expectedUserMri"] = expected_user_mri
        if expected_tenant_id is not None:
            body["expectedTenantId"] = expected_tenant_id
        if expected_session_generation is not None:
            body["expectedSessionGeneration"] = int(expected_session_generation)
        return await self._request_json(
            "POST",
            f"/internal/v1/conversations/{cid}/messages",
            json_body=body,
        )

    async def edit_message(
        self,
        conversation_id: str,
        message_id: int | str,
        *,
        content: str,
        content_type: str = "markdown",
        mentions: Optional[Sequence[dict[str, Any]]] = None,
    ) -> dict[str, Any]:
        cid = urllib.parse.quote(conversation_id, safe="")
        mid = urllib.parse.quote(str(message_id), safe="")
        body: dict[str, Any] = {
            "content": content,
            "contentType": content_type,
        }
        if mentions is not None:
            body["mentions"] = list(mentions)
        return await self._request_json(
            "PUT",
            f"/internal/v1/conversations/{cid}/messages/{mid}",
            json_body=body,
        )

    async def delete_message(
        self,
        conversation_id: str,
        message_id: int | str,
    ) -> dict[str, Any]:
        cid = urllib.parse.quote(conversation_id, safe="")
        mid = urllib.parse.quote(str(message_id), safe="")
        return await self._request_json(
            "DELETE",
            f"/internal/v1/conversations/{cid}/messages/{mid}",
        )

    async def ensure_one_on_one(self, conversation_id: str) -> dict[str, Any]:
        cid = urllib.parse.quote(conversation_id, safe="")
        return await self._request_json(
            "POST",
            f"/internal/v1/conversations/{cid}/ensure-one-on-one",
        )

    async def search_people(
        self,
        query: str,
        *,
        limit: int = 15,
        priority: str = "p0",
    ) -> dict[str, Any]:
        return await self._request_json(
            "POST",
            "/internal/v1/people/search",
            json_body={"query": query, "limit": limit, "priority": priority},
        )

    async def add_conversation_members(
        self,
        conversation_id: str,
        members: Sequence[dict[str, Any]],
        *,
        expected_user_mri: Optional[str] = None,
        expected_tenant_id: Optional[str] = None,
        expected_session_generation: Optional[int] = None,
    ) -> dict[str, Any]:
        cid = urllib.parse.quote(conversation_id, safe="")
        body: dict[str, Any] = {"members": list(members)}
        if expected_user_mri is not None:
            body["expectedUserMri"] = expected_user_mri
        if expected_tenant_id is not None:
            body["expectedTenantId"] = expected_tenant_id
        if expected_session_generation is not None:
            body["expectedSessionGeneration"] = int(expected_session_generation)
        return await self._request_json(
            "POST",
            f"/internal/v1/conversations/{cid}/members",
            json_body=body,
        )

    # ------------------------------------------------------------------
    # M5 Staged File Upload for Chat Attachments
    # ------------------------------------------------------------------

    async def upload_chat_file(
        self,
        conversation_id: str,
        file_path: str,
        file_name: Optional[str] = None,
        *,
        expected_user_mri: Optional[str] = None,
        expected_tenant_id: Optional[str] = None,
        expected_session_generation: Optional[int] = None,
    ) -> dict[str, Any]:
        """Upload a staged file inside ``TEAMS_UPLOAD_ROOTS`` and share read-only with members."""
        body: dict[str, Any] = {
            "conversationId": conversation_id,
            "filePath": str(file_path),
            "filePaths": [str(file_path)],
        }
        if file_name:
            body["fileName"] = file_name
        if expected_user_mri is not None:
            body["expectedUserMri"] = expected_user_mri
        if expected_tenant_id is not None:
            body["expectedTenantId"] = expected_tenant_id
        if expected_session_generation is not None:
            body["expectedSessionGeneration"] = int(expected_session_generation)
        return await self._request_json(
            "POST",
            "/internal/v1/files/upload-chat",
            json_body=body,
        )

    async def upload_inline_image(
        self,
        conversation_id: str,
        file_path: str,
        *,
        expected_user_mri: Optional[str] = None,
        expected_tenant_id: Optional[str] = None,
        expected_session_generation: Optional[int] = None,
    ) -> dict[str, Any]:
        """Upload a staged image to the Teams media store; returns the reference for ``send_message``."""
        body: dict[str, Any] = {"conversationId": conversation_id, "filePath": str(file_path)}
        if expected_user_mri is not None:
            body["expectedUserMri"] = expected_user_mri
        if expected_tenant_id is not None:
            body["expectedTenantId"] = expected_tenant_id
        if expected_session_generation is not None:
            body["expectedSessionGeneration"] = int(expected_session_generation)
        return await self._request_json(
            "POST",
            "/internal/v1/files/upload-inline-image",
            json_body=body,
        )

    async def download_sharepoint_file(
        self,
        *,
        share_url: Optional[str] = None,
        site_id: Optional[str] = None,
        drive_id: Optional[str] = None,
        item_id: Optional[str] = None,
        max_bytes: int = 15 * 1024 * 1024,
        priority: str = "p2",
    ) -> tuple[bytes, str]:
        """Download a SharePoint/OneDrive file via Graph Shares/Drives API on the bridge."""
        body: dict[str, Any] = {
            "maxBytes": int(max_bytes),
            "priority": priority,
        }
        if share_url:
            body["shareUrl"] = share_url
        if site_id:
            body["siteId"] = site_id
        if drive_id:
            body["driveId"] = drive_id
        if item_id:
            body["itemId"] = item_id

        headers = {LOCAL_TOKEN_HEADER: self._get_token()}
        client = self._get_client()
        try:
            resp = await client.post(
                "/internal/v1/files/download",
                json=body,
                headers=headers,
            )
        except httpx.TimeoutException as exc:
            raise TeamsBridgeError(
                "TIMEOUT",
                "Bridge SharePoint file download timed out",
                http_status=504,
                retryable=True,
            ) from exc
        except httpx.HTTPError as exc:
            raise TeamsBridgeError(
                "NETWORK_ERROR",
                f"Bridge unreachable: {type(exc).__name__} {exc}".rstrip(),
                http_status=502,
                retryable=True,
            ) from exc

        if resp.status_code >= 400:
            if resp.status_code == 404:
                code = "NOT_FOUND"
            elif resp.status_code == 403:
                code = "FORBIDDEN"
            elif resp.status_code in (400, 413):
                code = "INVALID_INPUT"
            else:
                code = "UPSTREAM_ERROR"
            message = f"SharePoint download HTTP {resp.status_code}"
            retryable = False
            retry_after_ms = None
            try:
                err = resp.json().get("error")
                if isinstance(err, dict):
                    code = str(err.get("code") or code)
                    message = str(err.get("message") or message)
                    retryable = bool(err.get("retryable", False))
                    retry_after_ms = err.get("retryAfterMs")
            except ValueError:
                pass
            raise TeamsBridgeError(
                code,
                message,
                http_status=resp.status_code,
                retryable=retryable,
                retry_after_ms=retry_after_ms,
            )
        content_type = resp.headers.get("content-type") or "application/octet-stream"
        return resp.content, content_type

    # ------------------------------------------------------------------
    # M4 Calendar Meetings & Transcripts
    # ------------------------------------------------------------------

    async def get_calendar_meetings(
        self,
        *,
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
        limit: Optional[int] = None,
        priority: str = "p1",
    ) -> dict[str, Any]:
        """Fetch raw Teams calendarView meetings payload from bridge."""
        params: dict[str, Any] = {"priority": priority}
        if start_date is not None:
            params["startDate"] = start_date
        if end_date is not None:
            params["endDate"] = end_date
        if limit is not None:
            params["limit"] = int(limit)
        return await self._request_json(
            "GET",
            "/internal/v1/calendar/meetings",
            params=params,
        )

    async def get_transcript(
        self,
        thread_id: str,
        *,
        meeting_date: Optional[str] = None,
        priority: str = "p0",
    ) -> dict[str, Any]:
        """Fetch raw meeting transcript payload (WorkingSetFiles or amsTranscript VTT)."""
        tid = urllib.parse.quote(thread_id, safe="")
        params: dict[str, Any] = {"priority": priority}
        if meeting_date is not None:
            params["meetingDate"] = meeting_date
        return await self._request_json(
            "GET",
            f"/internal/v1/transcripts/{tid}",
            params=params,
        )

    async def fetch_media(
        self,
        url: str,
        *,
        auth_mode: str = "skypetoken",
    ) -> tuple[bytes, Optional[str]]:
        headers = {LOCAL_TOKEN_HEADER: self._get_token()}
        client = self._get_client()
        try:
            resp = await client.get(
                "/internal/v1/media/fetch",
                params={"url": url, "authMode": auth_mode},
                headers=headers,
            )
        except httpx.TimeoutException as exc:
            raise TeamsBridgeError(
                "TIMEOUT",
                "Bridge media fetch timed out",
                http_status=504,
                retryable=True,
            ) from exc
        except httpx.HTTPError as exc:
            raise TeamsBridgeError(
                "NETWORK_ERROR",
                f"Bridge unreachable: {type(exc).__name__} {exc}".rstrip(),
                http_status=502,
                retryable=True,
            ) from exc

        if resp.status_code >= 400:
            code = "NOT_FOUND" if resp.status_code == 404 else "UPSTREAM_ERROR"
            message = f"Media fetch HTTP {resp.status_code}"
            retryable = False
            retry_after_ms = None
            try:
                err = resp.json().get("error")
                if isinstance(err, dict):
                    code = str(err.get("code") or code)
                    message = str(err.get("message") or message)
                    retryable = bool(err.get("retryable", False))
                    retry_after_ms = err.get("retryAfterMs")
            except ValueError:
                pass
            raise TeamsBridgeError(
                code,
                message,
                http_status=resp.status_code,
                retryable=retryable,
                retry_after_ms=retry_after_ms,
            )
        content_type = resp.headers.get("content-type")
        return resp.content, content_type

    async def fetch_user_avatar(
        self,
        mri: str,
        *,
        email: Optional[str] = None,
        display_name: Optional[str] = None,
        priority: str = "p1",
    ) -> tuple[bytes, Optional[str]]:
        headers = {LOCAL_TOKEN_HEADER: self._get_token()}
        client = self._get_client()
        params: dict[str, Any] = {"mri": mri, "priority": priority}
        if email:
            params["email"] = email
        if display_name:
            params["displayName"] = display_name
        try:
            resp = await client.get(
                "/internal/v1/avatars/user",
                params=params,
                headers=headers,
            )
        except httpx.TimeoutException as exc:
            raise TeamsBridgeError(
                "TIMEOUT",
                "Bridge user avatar fetch timed out",
                http_status=504,
                retryable=True,
            ) from exc
        except httpx.HTTPError as exc:
            raise TeamsBridgeError(
                "NETWORK_ERROR",
                f"Bridge unreachable: {type(exc).__name__} {exc}".rstrip(),
                http_status=502,
                retryable=True,
            ) from exc

        if resp.status_code >= 400:
            code = "NOT_FOUND" if resp.status_code == 404 else "UPSTREAM_ERROR"
            message = f"User avatar fetch HTTP {resp.status_code}"
            retryable = False
            retry_after_ms = None
            try:
                err = resp.json().get("error")
                if isinstance(err, dict):
                    code = str(err.get("code") or code)
                    message = str(err.get("message") or message)
                    retryable = bool(err.get("retryable", False))
                    retry_after_ms = err.get("retryAfterMs")
            except ValueError:
                pass
            raise TeamsBridgeError(
                code,
                message,
                http_status=resp.status_code,
                retryable=retryable,
                retry_after_ms=retry_after_ms,
            )
        content_type = resp.headers.get("content-type")
        return resp.content, content_type
