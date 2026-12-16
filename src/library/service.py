"""资料库领域服务 —— **唯一写面**（design §1.3 / §3 / §4 / §5.1 写侧强制 / §8.2）。

文件系统是正文 SSoT；``library.db`` 是元数据投影 + id 分配器（``id ↔ rel_path`` 一旦分配永不重算，
文件消失标 ``missing`` 不删行）。不做 watcher：打开文件夹按目录 mtime 增量对账、打开文件按 stat +
必要时重算 hash、发现外部改动补记 ``changed_by='external'``；设置页「重扫」全量对账。

并发写靠 ``expected_hash`` CAS：不符 → ``E_VERSION_CONFLICT``（响应体带当前 hash 与 content）；
``expected_hash=None`` 是新建语义，已存在也是冲突；hash 相同 = no-op 不记历史；rollback = 拿快照做一次
普通写（走同一道校验）。每次写记一条 ``library_history`` 全快照 + ``change_note``（只对文本类；二进制只进
索引不进历史），按 ``HISTORY_MAX_PER_FILE`` / ``HISTORY_MAX_TOTAL_BYTES`` 裁剪。

写侧强制在**服务端**（不是前端）：投影区拒写；``mode='ro'`` 挂载根拒写；custom agent 只能写
``agent-docs/`` + ``rw`` 挂载根；主 agent 另可写 ``my-docs/``；agent 写面限扩展名白名单与 1 MB。

``.trash``：软删 = 把文件搬到 ``.trash/{file_id}/{filename}``，行的 ``parent_path`` **保留原文件夹**
（restore 的目标就从它来，零新增列），``rel_path`` 指向 ``.trash`` 内的实际位置；30 天 sweep 抄
``compose_staging.sweep_stale``；单文件 ``purge`` 立即真删文件 + 删行（F11）。挂载区的删除走系统废纸篓
（Electron ``shell.trashItem``），本服务对挂载区文件拒 ``trash``。
"""

from __future__ import annotations

import base64
import codecs
import hashlib
import os
import shutil
import threading
import time
import unicodedata
from collections import OrderedDict
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterator, Optional

import numpy as np
from loguru import logger

from src.embedding import (
    EmbeddingProviderConfig,
    get_embedding_manager,
    two_stage_rank,
    unpack_bq_matrix,
)
from src.events.publisher import safe_publish
from src.library import embed as E
from src.library import paths as P
from src.library.constants import (
    AGENT_DOCS_SLUG,
    EMBED_BATCH_FILES,
    EMBED_BATCH_SLEEP_SEC,
    EMBED_MODEL_APPROX_BYTES,
    EMBED_MODEL_REPO,
    FOLDER_PAGE_SIZE,
    MOUNT_MAX_FILES,
    MOUNT_MODES,
    PROJECTION_SLUG,
    READ_TOOL_MAX_BYTES,
    SEARCH_LANE_TOP_K,
    SEARCH_MODES,
    TEXT_WRITE_MAX_BYTES,
    TOP_LEVEL_SLUGS,
    TRASH_SLUG,
    TRASH_TTL_DAYS,
    UPLOAD_MAX_BYTES,
    VECTOR_BRUTE_FORCE_MAX_CHUNKS,
    VECTOR_MIN_SCORE,
    WRITE_EXT_ALLOWLIST,
)
from src.library.db import LibraryDb
from src.library.extract import ensure_text, initial_text_status, kind_for_filename
from src.library.paths import MountRoot, PathError, ResolvedPath
from src.library.repository import FOLDER_SORTS, LibraryRepository, SearchResult, rrf_fuse
from src.services.compose_staging import guess_mime


class LibraryError(RuntimeError):
    """领域错误 → router 映射成 APIError。

    ``reason`` 区分同一错误码下的不同原因，界面按它选文案（词表 ``ERROR_REASONS``，
    两侧对账），随 ``data`` 一起上 wire；``data`` 另带原因的参数，或 409 CAS 冲突的现状。
    """

    def __init__(
        self,
        code: str,
        message: str,
        *,
        hint: Optional[str] = None,
        reason: Optional[str] = None,
        data: Optional[dict[str, Any]] = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.hint = hint
        self.data = {"reason": reason, **(data or {})} if reason else data


@dataclass(frozen=True)
class Actor:
    """调用方身份。``kind``：``user``（UI）/ ``main_agent`` / ``custom_agent``（带 ``agent_id``）。"""

    kind: str = "user"
    agent_id: Optional[str] = None
    session_id: Optional[int] = None
    message_id: Optional[int] = None

    @property
    def is_agent(self) -> bool:
        return self.kind != "user"

    @property
    def changed_by(self) -> str:
        if self.kind == "user":
            return "user"
        return self.agent_id or self.kind


@dataclass
class _Job:
    """一次后台作业（下载权重 / 建索引）的进度。进程内单实例 —— 两种作业不并发。"""

    kind: str
    total: int = 0
    done: int = 0
    running: bool = True
    error: Optional[str] = None
    started_at: float = 0.0
    finished_at: Optional[float] = None
    speed_bps: Optional[float] = None
    eta_seconds: Optional[int] = None
    mirror: Optional[str] = None
    cancelled: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "kind": self.kind, "running": self.running, "done": self.done, "total": self.total,
            "error": self.error, "started_at": self.started_at, "finished_at": self.finished_at,
            "speed_bps": self.speed_bps, "eta_seconds": self.eta_seconds,
            "mirror": self.mirror, "cancelled": self.cancelled,
        }


USER = Actor()
_UNSET = object()

#: 库根下能放文件的顶层目录（= 内置 slug 去掉投影根与废纸篓；派生，不手抄）。
ROOT_WRITABLE_TOP = tuple(s for s in TOP_LEVEL_SLUGS if s not in (PROJECTION_SLUG, TRASH_SLUG))
#: 有正文语义的 kind：进历史、走 CAS、``GET /file/{id}`` 直接带 content。
TEXT_KINDS = frozenset({"markdown", "html", "text"})
#: 搜索时顺带抽取的 pending 上限（P1 没有后台队列）。
EXTRACT_ON_SEARCH_CAP = 25
#: 扫描时跳过的目录（挂载根还跳过全部 ``.`` 开头目录）。
SCAN_SKIP_DIRS = frozenset({".git", "node_modules"})
#: 树遍历的目录数上限（防把整个 ~ 挂进来时一次 walk 卡死）。
TREE_MAX_DIRS = 5000
#: 可挂载性判据用到的保留目录。
_MOUNT_REJECT_HOME_SUBDIRS = ("Library",)
#: 多模态视觉读图支持的栅格 MIME 与单图上限（与连接器多模态限制对齐）。
VISION_IMAGE_MIMES = frozenset({"image/png", "image/jpeg", "image/webp", "image/gif"})
VISION_IMAGE_MAX_BYTES = 5 * 1024 * 1024


def sniff_vision_image_mime(raw: bytes, fallback_mime: Optional[str] = None) -> str:
    """Detect raster image MIME from magic bytes, normalizing aliases such as image/jpg."""
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if raw.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "image/webp"
    if raw.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    cleaned = str(fallback_mime or "").split(";", 1)[0].strip().lower()
    if cleaned == "image/jpg":
        return "image/jpeg"
    return cleaned or "application/octet-stream"


def encode_vision_image_payload(
    path: Path,
    *,
    mime_hint: Optional[str] = None,
    size_hint: Optional[int] = None,
    max_bytes: int = VISION_IMAGE_MAX_BYTES,
) -> dict[str, Any]:
    """Read and base64-encode a local raster image for multimodal inspection."""
    try:
        stat_size = path.stat().st_size
    except OSError as exc:
        raise LibraryError("E_NOT_FOUND", f"image file not readable: {exc}") from exc
    effective_size = int(size_hint if size_hint is not None else stat_size)
    if effective_size > max_bytes or stat_size > max_bytes:
        actual = max(effective_size, stat_size)
        return {
            "available": False,
            "media_type": mime_hint,
            "data": None,
            "size_bytes": actual,
            "hint": (
                f"Image size ({actual} bytes) exceeds the {max_bytes // (1024 * 1024)} MB "
                "multimodal limit; rely on the extracted OCR text instead."
            ),
        }
    raw = path.read_bytes()
    resolved_mime = sniff_vision_image_mime(raw, mime_hint)
    if resolved_mime not in VISION_IMAGE_MIMES:
        return {
            "available": False,
            "media_type": resolved_mime,
            "data": None,
            "size_bytes": len(raw),
            "hint": (
                f"Unsupported multimodal image format ({resolved_mime}); "
                "supported formats: PNG, JPEG, WebP, GIF."
            ),
        }
    return {
        "available": True,
        "media_type": resolved_mime,
        "data": base64.b64encode(raw).decode("ascii"),
        "size_bytes": len(raw),
        "hint": None,
    }


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


#: 系统 mime.types 不认 markdown（Python 3.11 的 mimetypes 表里没有 .md），补上；其余交给 guess_mime。
_MIME_OVERRIDES = {".md": "text/markdown", ".markdown": "text/markdown"}


def _mime(filename: str) -> str:
    return _MIME_OVERRIDES.get(Path(filename).suffix.lower()) or guess_mime(filename)


def _is_utf8(data: bytes) -> bool:
    """能不能按 UTF-8 读出来再原样写回去。不带 BOM 的 UTF-16 能通过解码，靠 NUL 字节认出来。"""
    if b"\x00" in data:
        return False
    try:
        data.decode("utf-8")
    except UnicodeDecodeError:
        return False
    return True


def _decode_text(data: bytes) -> str:
    """给人或 Agent 看的正文：去掉开头的 BOM，坏字节换成替换符。"""
    return data.removeprefix(codecs.BOM_UTF8).decode("utf-8", errors="replace")


def _not_utf8_error(file_id: int) -> LibraryError:
    return LibraryError(
        "E_INVALID_STATE", f"file {file_id} is not UTF-8 text",
        hint="这个文件的编码不是 UTF-8，读出来的正文有缺损，写回去会损坏原文。不要重试；需要修改就另建一个新文件",
        reason="not_utf8",
    )


def _cap_text(text: str, max_bytes: int) -> tuple[str, bool]:
    """按 utf-8 字节上限截断（gateway 读工具下推的天花板 ``max_bytes``），不切坏多字节字符。"""
    encoded = text.encode("utf-8")
    if len(encoded) <= max_bytes:
        return text, False
    return encoded[:max_bytes].decode("utf-8", errors="ignore"), True


def _text_hint(status: str, error: Optional[str] = None) -> Optional[str]:
    """非 extracted 态给读工具 / 预览面的一句原因（extracted 恒 None）。"""
    if status == "extracted":
        return None
    if status == "pending":
        return "text extraction is pending for this file"
    if status == "unsupported":
        return "this file kind has no extractable text"
    return f"text extraction failed: {error}" if error else "text extraction failed for this file"


def _nfc(value: str) -> str:
    return unicodedata.normalize("NFC", value)


class LibraryService:
    def __init__(self, db_path: str, library_root: str, sync_store_db_path: Optional[str] = None) -> None:
        self.db = LibraryDb(db_path)
        self.repo = LibraryRepository(self.db, sync_store_db_path)
        self._sync_store_db_path = sync_store_db_path
        os.makedirs(library_root, exist_ok=True)
        self.root_path = os.path.realpath(library_root)
        for slug in ROOT_WRITABLE_TOP + (TRASH_SLUG,):
            os.makedirs(os.path.join(self.root_path, slug), exist_ok=True)
        self.root = MountRoot(id=0, label="", abs_path=self.root_path, mode="rw")
        # 语义 lane 的进程内状态：encoder 懒加载（经全局共享 EmbeddingManager）、向量矩阵按指纹缓存、后台作业单实例。
        self._encoder: Optional[Any] = None
        self._encoder_loaded = False
        self._encoder_lock = threading.Lock()
        self._vec_cache: Optional[tuple[tuple[str, int, int, float], tuple[list[int], list[int], list[int], Any, Any]]] = None
        self._query_vec_cache: OrderedDict[str, Any] = OrderedDict()
        self._query_vec_lock = threading.Lock()
        self._query_vec_cap = 256
        self._job: Optional[_Job] = None
        self._job_lock = threading.Lock()
        self._download_cancel: Optional[threading.Event] = None

    @contextmanager
    def _changing(self) -> Iterator[tuple[Any, list[dict[str, Any]]]]:
        """写事务 + 变更事件：登记进列表的 payload 在提交**之后**才发 ``library.changed``，回滚则不发。

        事件只是刷新提示（可能丢），``parent_path`` / ``old_parent_path`` 都是虚拟路径，与前端文件夹缓存键一致。
        """
        changes: list[dict[str, Any]] = []
        with self.db.transaction() as conn:
            yield conn, changes
        for data in changes:
            safe_publish("library.changed", data=data)

    @staticmethod
    def _change(file_id: int, parent_path: str, old_parent_path: Optional[str] = None) -> dict[str, Any]:
        return {"file_id": int(file_id), "parent_path": parent_path, "old_parent_path": old_parent_path}

    # ── 挂载根 ────────────────────────────────────────────────────────────────

    @staticmethod
    def _mount_from_row(row: dict[str, Any]) -> MountRoot:
        return MountRoot(id=int(row["id"]), label=str(row["label"]), abs_path=str(row["abs_path"]), mode=str(row["mode"]))

    def _mount_row_ok(self, conn, row: Optional[dict[str, Any]], ref: str) -> MountRoot:
        if row is None or row["status"] == "unmounted":
            raise LibraryError("E_NOT_FOUND", f"mount {ref} not found")
        if not os.path.isdir(row["abs_path"]):
            if row["status"] != "unavailable":
                self.repo.update_mount(conn, int(row["id"]), status="unavailable")
            raise LibraryError("E_INVALID_STATE", f"mount {ref} is unavailable", hint="外置卷拔了 / 目录被移走；树里灰显，行不删", reason="mount_unavailable")
        if row["status"] == "unavailable":
            self.repo.update_mount(conn, int(row["id"]), status="ok")
        return self._mount_from_row(row)

    def _mount_by_id(self, conn, mount_id: int) -> MountRoot:
        if int(mount_id) == 0:
            return self.root
        return self._mount_row_ok(conn, self.repo.get_mount(conn, int(mount_id)), str(mount_id))

    def _resolve_virtual(self, conn, path: str, *, for_write: bool = False) -> ResolvedPath:
        try:
            label, rel = P.split_virtual(path)
            if label is None:
                return P.resolve(self.root, rel, for_write=for_write)
            mount = self._mount_row_ok(conn, self.repo.get_mount_by_label(conn, label), f"@{label}")
            return P.resolve(mount, rel, for_write=for_write)
        except PathError as exc:
            raise LibraryError(exc.code, exc.message, hint=exc.hint) from exc

    def _resolve_row(self, conn, row: dict[str, Any]) -> ResolvedPath:
        mount = self._mount_by_id(conn, int(row["mount_id"]))
        try:
            return P.resolve(mount, str(row["rel_path"]))
        except PathError as exc:
            raise LibraryError(exc.code, exc.message, hint=exc.hint) from exc

    def _mount_dict(self, conn, row: dict[str, Any]) -> dict[str, Any]:
        """设置页形状：``library_mount`` 列 + ``file_count``（唯一会露出 abs_path 的响应，design §8.2）。"""
        return {**row, "file_count": self.repo.count_files(conn, int(row["id"]))}

    def mounts(self, *, include_unmounted: bool = False) -> list[dict[str, Any]]:
        conn = self.db.connect()
        try:
            return [self._mount_dict(conn, r) for r in self.repo.list_mounts(conn, include_unmounted=include_unmounted)]
        finally:
            conn.close()

    def add_mount(self, abs_path: str, *, label: Optional[str] = None, mode: str = "rw") -> dict[str, Any]:
        if mode not in MOUNT_MODES:
            raise LibraryError("E_INVALID_ARG", f"invalid mode: {mode}")
        real = os.path.realpath(os.path.expanduser(str(abs_path)))
        if not os.path.isdir(real):
            raise LibraryError("E_INVALID_ARG", "mount path is not a directory", reason="mount_rejected")
        home = os.path.realpath(os.path.expanduser("~"))
        rejected = {"/", home, self.root_path, os.path.dirname(self.root_path)}
        rejected.update(os.path.join(home, d) for d in _MOUNT_REJECT_HOME_SUBDIRS)
        if real in rejected:
            raise LibraryError("E_INVALID_ARG", "this directory cannot be mounted", hint="拒挂 / 、~ 本身、~/Library、DATA_ROOT", reason="mount_rejected")
        label = _nfc(label or os.path.basename(real)).strip()
        if not label or "/" in label or label.startswith("@"):
            raise LibraryError("E_INVALID_ARG", "invalid mount label", reason="label_invalid")
        file_count = self._count_files_on_disk(real)
        if file_count > MOUNT_MAX_FILES:
            raise LibraryError(
                "E_INVALID_ARG",
                f"directory has {file_count} files (limit {MOUNT_MAX_FILES})",
                hint="选一个更小的文件夹",
                reason="mount_too_many",
                data={"file_count": file_count},
            )
        with self._changing() as (conn, changes):
            for other in self.repo.list_mounts(conn):
                op = str(other["abs_path"])
                if real == op or real.startswith(op + os.sep) or op.startswith(real + os.sep):
                    raise LibraryError("E_INVALID_STATE", f"overlaps mount @{other['label']}", reason="mount_overlaps", data={"label": str(other["label"])})
            existing = self.repo.get_mount_by_path(conn, real)
            if existing is not None:  # unmounted 行重新挂同一路径：复用行（文件 id 因此不变）
                if self.repo.get_mount_by_label(conn, label) not in (None, existing):
                    raise LibraryError("E_INVALID_STATE", f"label @{label} already in use", reason="label_taken")
                self.repo.update_mount(conn, int(existing["id"]), label=label, mode=mode, status="ok")
                mount_id = int(existing["id"])
            else:
                if self.repo.get_mount_by_label(conn, label) is not None:
                    raise LibraryError("E_INVALID_STATE", f"label @{label} already in use", reason="label_taken")
                mount_id = self.repo.insert_mount(conn, label=label, abs_path=real, mode=mode, added_at=time.time())
            mount = self._mount_from_row(self.repo.get_mount(conn, mount_id))
            self._rescan_mount(conn, mount)
            changes.append({"mount_id": mount_id})
            return self._mount_dict(conn, self.repo.get_mount(conn, mount_id))

    def remove_mount(self, mount_id: int) -> dict[str, Any]:
        """卸载：挂载行标 ``unmounted``、其下文件行标 ``missing``、清文本 / FTS / 向量；不删行、不动磁盘。"""
        with self._changing() as (conn, changes):
            row = self.repo.get_mount(conn, int(mount_id))
            if row is None or row["status"] == "unmounted":
                raise LibraryError("E_NOT_FOUND", f"mount {mount_id} not found")
            now = time.time()
            for f in self.repo.list_mount_rows(conn, int(mount_id)):
                self.repo.delete_text(conn, int(f["id"]))
                self.repo.delete_chunks(conn, file_id=int(f["id"]))
                self.repo.update_file(conn, int(f["id"]), status="missing", text_status=None, updated_at=now)
            self.repo.update_mount(conn, int(mount_id), status="unmounted")
            changes.append({"mount_id": int(mount_id)})
            return self._mount_dict(conn, self.repo.get_mount(conn, int(mount_id)))

    def patch_mount(self, mount_id: int, *, label: Optional[str] = None, mode: Optional[str] = None) -> dict[str, Any]:
        with self._changing() as (conn, changes):
            row = self.repo.get_mount(conn, int(mount_id))
            if row is None or row["status"] == "unmounted":
                raise LibraryError("E_NOT_FOUND", f"mount {mount_id} not found")
            fields: dict[str, Any] = {}
            if label is not None:
                label = _nfc(label).strip()
                if not label or "/" in label or label.startswith("@"):
                    raise LibraryError("E_INVALID_ARG", "invalid mount label", reason="label_invalid")
                other = self.repo.get_mount_by_label(conn, label)
                if other is not None and int(other["id"]) != int(mount_id):
                    raise LibraryError("E_INVALID_STATE", f"label @{label} already in use", reason="label_taken")
                fields["label"] = label
            if mode is not None:
                if mode not in MOUNT_MODES:
                    raise LibraryError("E_INVALID_ARG", f"invalid mode: {mode}")
                fields["mode"] = mode
            self.repo.update_mount(conn, int(mount_id), **fields)
            changes.append({"mount_id": int(mount_id)})
            return self._mount_dict(conn, self.repo.get_mount(conn, int(mount_id)))

    # ── 读面 ──────────────────────────────────────────────────────────────────

    def tree(self) -> dict[str, Any]:
        """扁平文件夹节点 ``{path, parent_path, name, mount_id, file_count}``（层级由前端按 parent_path 还原）
        + 挂载根摘要（**不带** abs_path）。内置五根恒发；投影月份挂在 ``mail-attachments`` 下。"""
        conn = self.db.connect()
        try:
            counts = self.repo.folder_counts(conn)
            folders: list[dict[str, Any]] = []
            months = self._projection_months_safe()
            folders.append({
                "path": PROJECTION_SLUG, "parent_path": "", "name": PROJECTION_SLUG, "mount_id": 0,
                "file_count": sum(m["count"] for m in months),
            })
            for m in months:
                folders.append({
                    "path": f"{PROJECTION_SLUG}/{m['month']}", "parent_path": PROJECTION_SLUG, "name": m["month"],
                    "mount_id": 0, "file_count": m["count"],
                })
            budget = [TREE_MAX_DIRS]
            for slug in ROOT_WRITABLE_TOP:
                folders.append({"path": slug, "parent_path": "", "name": slug, "mount_id": 0, "file_count": counts.get((0, slug), 0)})
                self._collect_dirs(self.root, slug, folders, counts, budget)
            _, trash_count = self.repo.list_trash(conn, offset=0, limit=1)
            folders.append({"path": TRASH_SLUG, "parent_path": "", "name": TRASH_SLUG, "mount_id": 0, "file_count": trash_count})
            mounts: list[dict[str, Any]] = []
            for row in self.repo.list_mounts(conn):
                mount = self._mount_from_row(row)
                available = os.path.isdir(mount.abs_path)
                status = "ok" if available else "unavailable"
                if status != row["status"]:
                    self.repo.update_mount(conn, mount.id, status=status)
                    conn.commit()
                mounts.append({
                    "id": mount.id, "label": mount.label, "path": f"@{mount.label}", "mode": mount.mode,
                    "status": status, "file_count": self.repo.count_files(conn, mount.id),
                })
                if available:
                    self._collect_dirs(mount, "", folders, counts, budget)
            return {"folders": folders, "mounts": mounts, "file_count": self.repo.count_files(conn)}
        finally:
            conn.close()

    def _projection_months_safe(self) -> list[dict[str, Any]]:
        if not self.repo.sync_store_db_path or not os.path.exists(self.repo.sync_store_db_path):
            return []
        try:
            return self.repo.projection_months()
        except Exception as exc:  # noqa: BLE001 — 投影只读，坏了不该拖垮整棵树
            logger.warning(f"[library] projection months failed: {exc}")
            return []

    def _subdirs(self, mount: MountRoot, rel: str) -> list[tuple[str, str]]:
        """磁盘上的直属子目录 ``(name, child_rel)``（不含文件、不跟 symlink）。挂载根跳过 ``.`` 开头与
        SCAN_SKIP_DIRS；库根只跳顶层的 ``.trash``。"""
        base = os.path.join(mount.abs_path, *rel.split("/")) if rel else mount.abs_path
        out: list[tuple[str, str]] = []
        try:
            entries = sorted(os.scandir(base), key=lambda e: e.name.casefold())
        except OSError:
            return out
        for entry in entries:
            if entry.is_symlink() or not entry.is_dir(follow_symlinks=False):
                continue
            name = _nfc(entry.name)
            if name in SCAN_SKIP_DIRS or (mount.is_external and name.startswith(".")):
                continue
            if not mount.is_external and not rel and name == TRASH_SLUG:
                continue
            out.append((name, f"{rel}/{name}" if rel else name))
        return out

    def _collect_dirs(self, mount: MountRoot, rel: str, out: list[dict[str, Any]], counts: dict[tuple[int, str], int], budget: list[int]) -> None:
        for name, child_rel in self._subdirs(mount, rel):
            if budget[0] <= 0:
                return
            budget[0] -= 1
            out.append({
                "path": P.join_virtual(mount, child_rel), "parent_path": P.join_virtual(mount, rel), "name": name,
                "mount_id": mount.id, "file_count": counts.get((mount.id, child_rel), 0),
            })
            self._collect_dirs(mount, child_rel, out, counts, budget)

    def folder(
        self,
        path: str,
        *,
        offset: int = 0,
        limit: int = FOLDER_PAGE_SIZE,
        q: Optional[str] = None,
        sort: str = "name",
        direction: str = "asc",
    ) -> dict[str, Any]:
        limit = max(1, min(int(limit), FOLDER_PAGE_SIZE))
        offset = max(0, int(offset))
        if sort not in FOLDER_SORTS or direction not in ("asc", "desc"):
            raise LibraryError("E_INVALID_ARG", f"invalid sort/dir: {sort}/{direction}", hint=f"sort ∈ {', '.join(FOLDER_SORTS)}；dir ∈ asc, desc")
        try:
            label, rel = P.split_virtual(path)
        except PathError as exc:
            raise LibraryError(exc.code, exc.message, hint=exc.hint) from exc
        if label is None:
            top = rel.split("/")[0] if rel else ""
            if top == PROJECTION_SLUG:
                return self._projection_folder(rel, offset=offset, limit=limit, q=q)
            if top == TRASH_SLUG:
                return self._trash_folder(offset=offset, limit=limit, q=q)
            if not rel:
                conn = self.db.connect()
                try:
                    counts = self.repo.folder_counts(conn)
                    _, trash_count = self.repo.list_trash(conn, offset=0, limit=1)
                finally:
                    conn.close()
                projection_count = sum(m["count"] for m in self._projection_months_safe())
                top = []
                for slug in TOP_LEVEL_SLUGS:
                    if slug == PROJECTION_SLUG:
                        n = projection_count
                    elif slug == TRASH_SLUG:
                        n = trash_count
                    else:
                        n = counts.get((0, slug), 0)
                    top.append({"name": slug, "path": slug, "file_count": n})
                return {"path": "", "mount_id": 0, "files": [], "folders": top, "total": 0, "offset": 0, "limit": limit, "has_more": False}
            if top not in ROOT_WRITABLE_TOP:
                raise LibraryError("E_NOT_FOUND", f"unknown top-level folder: {top}")
        with self.db.transaction() as conn:
            resolved = self._resolve_virtual(conn, path)
            if not os.path.isdir(resolved.abs_path):
                raise LibraryError("E_NOT_FOUND", f"folder not found: {path}")
            self._reconcile_folder(conn, resolved)
            rows, total = self.repo.list_folder(
                conn, resolved.mount.id, resolved.rel_path, offset=offset, limit=limit, q=q, sort=sort, direction=direction,
            )
            counts = self.repo.folder_counts(conn)
            folders = [
                {"name": n, "path": P.join_virtual(resolved.mount, r), "file_count": counts.get((resolved.mount.id, r), 0)}
                for n, r in self._subdirs(resolved.mount, resolved.rel_path)
            ]
            return {
                "path": resolved.virtual_path,
                "mount_id": resolved.mount.id,
                "files": [self._file_dict(r, resolved.mount) for r in rows],
                "folders": folders,
                "total": total,
                "offset": offset,
                "limit": limit,
                "has_more": offset + len(rows) < total,
            }

    def _projection_folder(self, rel: str, *, offset: int, limit: int, q: Optional[str]) -> dict[str, Any]:
        parts = rel.split("/")
        if len(parts) == 1:
            months = self._projection_months_safe()
            files: list[dict[str, Any]] = []
            total = 0
            # 根层带过滤词：跨全部月份找附件，不必逐月点开。
            if q and months:
                items, total = self.repo.projection_files(None, q=q, offset=offset, limit=limit)
                files = [self._projection_item(it) for it in items]
            return {
                "path": PROJECTION_SLUG, "is_projection": True, "files": files,
                # 🔴 键名是 ``file_count``，与 ``/folder`` 其余分支和 ``/tree`` 一致 —— 曾写成
                # ``count``，前端拿不到就恒显示 0（这一支恰恰是「文件夹里只有子文件夹」的典型）。
                "folders": [{"name": m["month"], "path": f"{PROJECTION_SLUG}/{m['month']}", "file_count": m["count"]} for m in months],
                "total": total, "offset": offset, "limit": limit, "has_more": offset + len(files) < total,
            }
        if len(parts) != 2:
            raise LibraryError("E_NOT_FOUND", f"unknown projection folder: {rel}")
        month = parts[1]
        if not self.repo.sync_store_db_path:
            raise LibraryError("E_NOT_FOUND", "projection unavailable")
        items, total = self.repo.projection_files(month, q=q, offset=offset, limit=limit)
        files = [self._projection_item(it) for it in items]
        return {
            "path": f"{PROJECTION_SLUG}/{month}", "is_projection": True, "files": files, "folders": [],
            "total": total, "offset": offset, "limit": limit, "has_more": offset + len(files) < total,
        }

    @staticmethod
    def _projection_item(it: dict[str, Any]) -> dict[str, Any]:
        """投影行 → 与 ``_file_dict`` 同形的行对象（``id`` 为 null，多 ``attachment_id`` 与来源列）。"""
        name = str(it["filename"])
        month = str(it["month"])
        return {
            "id": None,
            "attachment_id": int(it["attachment_id"]),
            "internal_id": it["internal_id"],
            "mount_id": 0,
            "path": f"{PROJECTION_SLUG}/{month}/{name}",
            "rel_path": None,
            "parent_path": f"{PROJECTION_SLUG}/{month}",
            "filename": name,
            "kind": kind_for_filename(name),
            "mime": it.get("content_type") or _mime(name),
            "size_bytes": it.get("size_bytes"),
            "mtime": None,
            "date_received": it.get("date_received"),
            "content_hash": None,
            "source": "mail",
            "source_ref": str(it["attachment_id"]),
            "created_by": None,
            "status": "present" if it.get("has_file") else "missing",
            "text_status": it.get("text_status"),
            "created_at": it.get("created_at"),
            "updated_at": it.get("created_at"),
            "subject": it.get("subject"),
            "sender": it.get("sender"),
            "sender_name": it.get("sender_name"),
            # 列表「来源」列 = 邮件主题 + 发件人（F4：过滤框也按这两项匹配）
            "source_label": " · ".join(
                part for part in (it.get("subject") or "", it.get("sender_name") or it.get("sender") or "") if part
            ),
            "is_projection": True,
        }

    def _require_projection(self, attachment_id: int) -> dict[str, Any]:
        if not self.repo.sync_store_db_path or not os.path.exists(self.repo.sync_store_db_path):
            raise LibraryError("E_NOT_FOUND", "projection unavailable")
        row = self.repo.projection_attachment(int(attachment_id))
        if row is None:
            raise LibraryError("E_NOT_FOUND", f"attachment {attachment_id} is not in the projection", hint="内嵌图与不存在的附件都不是投影行")
        return row

    def projection_file(self, attachment_id: int) -> dict[str, Any]:
        """``GET /library/attachment/{id}``：与 ``file()`` 同形的行对象（正文由调用方按守卫路径补）。"""
        item = self._projection_item(self._require_projection(attachment_id))
        item["content"] = None
        item["truncated"] = False
        return item

    def projection_text(self, attachment_id: int, *, max_bytes: Optional[int] = None) -> dict[str, Any]:
        """``GET /library/attachment/{id}/text``：直接读 ``email_attachment_text`` 已抽好的文本，不重抽、不写 ``library_text``。"""
        row = self._require_projection(attachment_id)
        status = row.get("text_status")
        markdown = row.get("text_content") if status == "extracted" else None
        truncated = bool(row.get("text_truncated"))
        if markdown is not None and max_bytes is not None:
            markdown, cut = _cap_text(markdown, max_bytes)
            truncated = truncated or cut
        return {
            "file_id": None,
            "attachment_id": int(attachment_id),
            "text_status": status or "pending",
            "markdown": markdown,
            "extractor": row.get("extractor") if markdown is not None else None,
            "truncated": truncated,
            "source_hash": None,
            "content_hash": None,
            "stale": False,
            "hint": _text_hint(status or "pending", row.get("error_message")),
        }

    def _trash_folder(self, *, offset: int, limit: int, q: Optional[str]) -> dict[str, Any]:
        conn = self.db.connect()
        try:
            rows, total = self.repo.list_trash(conn, offset=offset, limit=limit, q=q)
            return {
                "path": TRASH_SLUG, "files": [self._file_dict(r, self.root) for r in rows], "folders": [],
                "total": total, "offset": offset, "limit": limit, "has_more": offset + len(rows) < total,
            }
        finally:
            conn.close()

    def file(self, file_id: int, *, max_bytes: Optional[int] = None) -> dict[str, Any]:
        """元数据 + 文本类正文 + ``content_hash``；打开即对账。

        ``content`` 只给文本类且文件 ≤ READ_TOOL_MAX_BYTES；``max_bytes``（gateway 读工具下推的天花板）
        再往下截，截了 ``truncated: true``。``is_utf8=False`` = 编码不是 UTF-8，正文里有替换符，
        只能看、不能写回；没读正文时为 None。
        """
        with self.db.transaction() as conn:
            row = self._require_file(conn, file_id)
            row = self._reconcile_file(conn, row)
            out = self._file_dict(row, self._mount_by_id_lenient(conn, int(row["mount_id"])))
            out["content"] = None
            out["truncated"] = False
            out["is_utf8"] = None
            if row["status"] == "present" and row["kind"] in TEXT_KINDS and int(row["size_bytes"] or 0) <= READ_TOOL_MAX_BYTES:
                raw = self._read_bytes(self._resolve_row(conn, row))
                out["is_utf8"] = _is_utf8(raw)
                text = _decode_text(raw)
                if max_bytes is not None:
                    text, out["truncated"] = _cap_text(text, max_bytes)
                out["content"] = text
            return out

    def stream_target(self, file_id: int) -> tuple[str, str, str, int]:
        """inline 端点用：``(abs_path, filename, mime, size)``。绝对路径只在进程内流转，不上 wire。"""
        with self.db.transaction() as conn:
            row = self._require_file(conn, file_id)
            row = self._reconcile_file(conn, row)
            if row["status"] != "present":
                raise LibraryError("E_NOT_FOUND", f"file {file_id} is {row['status']}")
            resolved = self._resolve_row(conn, row)
            return resolved.abs_path, str(row["filename"]), _mime(str(row["filename"])), int(row["size_bytes"] or 0)

    def file_image_base64(
        self,
        file_id: int,
        *,
        max_bytes: int = VISION_IMAGE_MAX_BYTES,
    ) -> dict[str, Any]:
        """Return base64 image payload for multimodal model vision, or an explanatory hint."""
        abs_path, _filename, mime, size = self.stream_target(file_id)
        return encode_vision_image_payload(
            Path(abs_path),
            mime_hint=mime,
            size_hint=size,
            max_bytes=max_bytes,
        )

    def files(self, file_ids: list[int]) -> list[dict[str, Any]]:
        conn = self.db.connect()
        try:
            rows = self.repo.get_files(conn, file_ids)
            return [self._file_dict(r, self._mount_by_id_lenient(conn, int(r["mount_id"]))) for r in rows]
        finally:
            conn.close()

    def _mount_by_id_lenient(self, conn, mount_id: int) -> MountRoot:
        if mount_id == 0:
            return self.root
        row = self.repo.get_mount(conn, mount_id)
        return self._mount_from_row(row) if row else MountRoot(id=mount_id, label=str(mount_id), abs_path="", mode="ro")

    def file_text(self, file_id: int, *, max_bytes: Optional[int] = None) -> dict[str, Any]:
        """解析版（``library_text``）；pending → 就地抽取。返回体是解析视图与 agent 读面的同一来源。"""
        with self.db.transaction() as conn:
            row = self._require_file(conn, file_id)
            row = self._reconcile_file(conn, row)
            if row["status"] != "present":
                raise LibraryError("E_NOT_FOUND", f"file {file_id} is {row['status']}")
            resolved = self._resolve_row(conn, row)
            text = ensure_text(self.repo, conn, row, resolved.abs_path)
            row = self.repo.get_file(conn, int(file_id)) or row
            status = row["text_status"] or "pending"
            markdown = text["text_content"] if text else None
            truncated = bool(text["truncated"]) if text else False
            if markdown is not None and max_bytes is not None:
                markdown, cut = _cap_text(markdown, max_bytes)
                truncated = truncated or cut
            return {
                "file_id": int(file_id),
                "text_status": status,
                "markdown": markdown,
                "extractor": text["extractor"] if text else None,
                "truncated": truncated,
                "source_hash": text["source_hash"] if text else None,
                "content_hash": row["content_hash"],
                "stale": bool(text) and text["source_hash"] != row["content_hash"],
                "hint": _text_hint(status) if text is None else None,
            }

    def recent(self, *, limit: int = 20) -> dict[str, Any]:
        """跨根最近改动的文件，用于「还没输关键词」时的资料选择器。只读，命中形状与 search 同构。"""
        conn = self.db.connect()
        try:
            rows = self.repo.recent_files(conn, limit=limit)
            files = [self._file_dict(r, self._mount_by_id_lenient(conn, int(r["mount_id"]))) for r in rows]
        finally:
            conn.close()
        return {"files": files, "limit": int(limit)}

    def search(self, query: str, *, limit: int = 20, mode: str = "hybrid", include_attachments: bool = False) -> dict[str, Any]:
        """关键词腿（P1，四条 CJK 纪律）+ 语义腿（P3）经 RRF 混合。

        🔴 **没下载权重 = 纯 FTS，返回体形状完全一致**（多出来的 ``lane`` / ``search_mode`` / ``semantic``
        两条路径都有）。``search_mode`` 说的是**实际**跑了哪条：请求 hybrid 但没模型 → ``'fts'``，
        且 ``semantic.available=False``；能力缺席不进 ``warnings``（理由见下面那段注释）。

        两个易混字段：``mode`` 仍是 P1 的 FTS 路由结果（``empty|too_short|like|trigram|porter``），
        ``lane`` 才是「这条命中来自哪条腿」（``fts|vec|both``）；每条命中的 ``match``（``filename|text``）
        也照旧，与 ``lane`` 各说各的。

        ``include_attachments``：资料库页的搜索框要连邮件附件一起找（按文件名与已解析的正文，只走关键词），
        命中排在库内结果之后，``id`` 为 null、带 ``attachment_id``。默认不带：⌘K、@ 提及、事项关联和 Agent
        工具都按 ``id`` 寻址。

        库内文件和附件两路各取最多 ``limit`` 条；``files_has_more`` / ``attachments_has_more`` 说各自
        是否被截断，``has_more`` 是两者之或。
        """
        if mode not in SEARCH_MODES:
            raise LibraryError("E_INVALID_ARG", f"invalid mode: {mode!r}", hint=f"mode ∈ {', '.join(SEARCH_MODES)}")
        limit = max(1, min(int(limit), 100))

        active_model = self._active_model_id()
        # 仅在真有待抽取文件时才开短暂写事务，避免把纯读搜索与 ONNX 推理关进 BEGIN IMMEDIATE 写锁。
        probe_conn = self.db.connect()
        try:
            has_pending = bool(self.repo.list_pending_extraction(probe_conn, limit=1))
            chunks = self.repo.count_chunks(probe_conn, active_model)
        finally:
            probe_conn.close()

        if has_pending:
            with self.db.transaction() as wconn:
                for row in self.repo.list_pending_extraction(wconn, limit=EXTRACT_ON_SEARCH_CAP):
                    try:
                        resolved = self._resolve_row(wconn, row)
                    except LibraryError:
                        continue
                    row = self._reconcile_file(wconn, row)
                    if row["status"] == "present":
                        ensure_text(self.repo, wconn, row, resolved.abs_path)
                chunks = self.repo.count_chunks(wconn, active_model)

        model_ready = self._is_model_available()
        encoder = self._get_encoder() if (mode == "hybrid" and model_ready) else None
        semantic_active = encoder is not None
        warnings: list[str] = []
        qvec: Any = _UNSET
        if semantic_active and chunks > 0:
            try:
                qvec = self._encode_query_cached(encoder, query)
            except Exception as exc:  # noqa: BLE001 — 语义腿坏了只降级，不打死整条检索
                logger.warning(f"[library] query embedding failed: {exc}")
                warnings.append("semantic_query_failed")
                qvec = None

        conn = self.db.connect()
        try:
            chunks = self.repo.count_chunks(conn, active_model)
            pending = self.repo.count_files_needing_embed(conn, active_model) if semantic_active else 0
            # 🔴 「没下载模型」**不进 warnings**：warnings 说的是这次 query 出了什么事
            #（`cjk_too_short:X` 那种），能力在不在是 `semantic.available` 的事。
            # 每一路多取一条，用来如实回答「是不是截断了」（has_more）。
            result: SearchResult = self.repo.search(conn, query, limit=SEARCH_LANE_TOP_K if semantic_active else limit + 1)
            if semantic_active:
                hits = self._hybrid_hits(conn, query, result, limit=limit + 1, warnings=warnings, qvec=qvec)
            else:
                hits = [self._search_hit(conn, h, lane="fts") for h in result.hits]
            files_has_more = len(hits) > limit
            hits = hits[:limit]
            attachments_has_more = False
            if include_attachments:
                attachment_hits = self._attachment_hits(query, limit=limit + 1)
                attachments_has_more = len(attachment_hits) > limit
                hits.extend(attachment_hits[:limit])
            # mode='fts'（渐进 Stage 1）不加载 ONNX，但如权重在盘需如实报 semantic.available=True 供 Stage 2 决定是否追加 hybrid。
            semantic_available = semantic_active if mode == "hybrid" else model_ready
            payload = {
                "query": query,
                "mode": result.mode,
                "search_mode": "hybrid" if semantic_active else "fts",
                "semantic": {
                    "available": semantic_available,
                    "model": active_model if semantic_available else None,
                    "chunks": chunks,
                },
                "hits": hits,
                "warnings": result.warnings + warnings,
                "has_more": files_has_more or attachments_has_more,
                "files_has_more": files_has_more,
                "attachments_has_more": attachments_has_more,
            }
        finally:
            conn.close()
        # 🔴 踢队列必须在连接与事务外。
        if pending:
            self._kick_index()
        return payload

    def _attachment_hits(self, query: str, *, limit: int) -> list[dict[str, Any]]:
        if not self.repo.sync_store_db_path or not os.path.exists(self.repo.sync_store_db_path):
            return []
        try:
            rows = self.repo.search_attachments(query, limit=limit)
        except Exception as exc:  # noqa: BLE001 — 附件这一路坏了不该拖垮库内结果
            logger.warning(f"[library] attachment search failed: {exc}")
            return []
        return [
            {**self._projection_item(r), "snippet": r.get("snippet", ""), "rank": None, "match": r.get("match", "filename"), "lane": "fts"}
            for r in rows
        ]

    def _search_hit(self, conn, row: dict[str, Any], *, lane: str) -> dict[str, Any]:
        mount = self._mount_by_id_lenient(conn, int(row["mount_id"]))
        d = self._file_dict(row, mount)
        d.update({"snippet": row.get("snippet", ""), "rank": row.get("rank"), "match": row.get("match", "text"), "lane": lane})
        return d

    def _hybrid_hits(
        self,
        conn,
        query: str,
        fts: SearchResult,
        *,
        limit: int,
        warnings: list[str],
        qvec: Any = _UNSET,
    ) -> list[dict[str, Any]]:
        """FTS top-50 ∪ 向量 top-50 → RRF（k 与邮件核同值）→ top-k。``rank`` 取 ``-rrf_score``（越小越相关，
        与 ``email_repository`` 的融合口径一致）。"""
        fts_ids = [int(h["id"]) for h in fts.hits]
        vec_ids, vec_best = self._vector_lane(conn, query, limit=SEARCH_LANE_TOP_K, warnings=warnings, qvec=qvec)
        fused = rrf_fuse({"fts": fts_ids, "vec": vec_ids}, limit=limit)
        by_id = {int(h["id"]): h for h in fts.hits}
        missing = [fid for fid, _score, _lane in fused if fid not in by_id]
        for row in self.repo.get_files(conn, missing):
            by_id[int(row["id"])] = dict(row)
        out: list[dict[str, Any]] = []
        for fid, score, lane in fused:
            row = by_id.get(fid)
            if row is None:
                continue
            hit = self._search_hit(conn, row, lane=lane)
            hit["rank"] = -float(score)
            if not hit["snippet"] and fid in vec_best:
                _s, start, end = vec_best[fid]
                hit["snippet"] = self.repo.text_snippet(conn, fid, start, end)
            out.append(hit)
        return out

    # ── 语义 lane（design §9.1 + Wave 4 统一本地嵌入）────────────────────────

    def _embedding_manager(self):
        return get_embedding_manager(self.root_path)

    def _active_model_id(self) -> str:
        return self._embedding_manager().active_model_id()

    def _active_min_score(self) -> float:
        return self._embedding_manager().active_min_score()

    def _active_dim(self) -> int:
        return self._embedding_manager().active_dim()

    def _is_model_available(self) -> bool:
        mgr = self._embedding_manager()
        if mgr.get_config().kind == "openai_compat":
            return mgr.is_available(self.root_path)
        return bool(E.model_present(self.root_path))

    def _get_encoder(self) -> Optional[Any]:
        """懒加载一次，共享进程内单实例 + 5 分钟空闲自动卸载；没权重返回 None 是常态。"""
        with self._encoder_lock:
            mgr = self._embedding_manager()
            provider = mgr.get_provider(
                self.root_path,
                builtin_loader=lambda r: E.load_encoder(r, use_coreml=mgr.get_config().use_coreml),
                builtin_present=lambda r: E.model_present(r),
            )
            self._encoder = provider
            self._encoder_loaded = True
            return self._encoder

    def _reset_encoder(self) -> None:
        with self._encoder_lock:
            self._embedding_manager().invalidate()
            self._encoder, self._encoder_loaded = None, False
        self._vec_cache = None
        with self._query_vec_lock:
            self._query_vec_cache.clear()

    def _encode_query_cached(self, encoder: Any, query: str) -> Any:
        cache_key = f"{getattr(encoder, 'model_id', self._active_model_id())}:{query}"
        with self._query_vec_lock:
            cached = self._query_vec_cache.get(cache_key)
            if cached is not None:
                self._query_vec_cache.move_to_end(cache_key)
                return cached
        qvec = encoder.encode_query(query)
        with self._query_vec_lock:
            self._query_vec_cache[cache_key] = qvec
            self._query_vec_cache.move_to_end(cache_key)
            while len(self._query_vec_cache) > self._query_vec_cap:
                self._query_vec_cache.popitem(last=False)
        return qvec

    def _vectors(self, conn) -> tuple[list[int], list[int], list[int], Any, Any]:
        """全库向量矩阵（int8 + BQ 紧凑双层表示），按 ``(model, 行数, max rowid, 最新写入时刻)`` 指纹缓存。"""
        model_id = self._active_model_id()
        sig = (model_id, *self.repo.vector_signature(conn, model_id))
        if self._vec_cache is not None and self._vec_cache[0] == sig:
            return self._vec_cache[1]
        ids, starts, ends, blobs, bq_blobs = self.repo.load_vectors(conn, model_id)
        if blobs:
            rows = [np.frombuffer(b, dtype=np.int8) for b in blobs]
            i8_mat = np.stack(rows)
        else:
            i8_mat = np.zeros((0, self._active_dim()), dtype=np.int8)
        bq_mat = unpack_bq_matrix(bq_blobs, i8_mat)
        payload = (ids, starts, ends, i8_mat, bq_mat)
        self._vec_cache = (sig, payload)
        return payload

    def _vector_lane(
        self,
        conn,
        query: str,
        *,
        limit: int,
        warnings: list[str],
        qvec: Any = _UNSET,
    ) -> tuple[list[int], dict[int, tuple[float, int, int]]]:
        """MRL + BQ 二段检索（Hamming 粗排 → int8 精确点积重打分）→ 文件级 top-N。"""
        if qvec is None:
            return [], {}
        encoder = self._get_encoder() if qvec is _UNSET else None
        if qvec is _UNSET and encoder is None:
            return [], {}
        ids, starts, ends, i8_mat, bq_mat = self._vectors(conn)
        if not ids:
            return [], {}
        if len(ids) > VECTOR_BRUTE_FORCE_MAX_CHUNKS:
            warnings.append(f"vector_index_large:{len(ids)}")
        if qvec is _UNSET:
            try:
                qvec = self._encode_query_cached(encoder, query)
            except Exception as exc:  # noqa: BLE001 — 语义腿坏了只降级，不打死整条检索
                logger.warning(f"[library] query embedding failed: {exc}")
                warnings.append("semantic_query_failed")
                return [], {}
        bq_candidates = max(100, limit * 10)
        chunk_top_k = len(ids) if len(ids) <= bq_candidates else max(200, limit * 10)
        ranked_chunks = two_stage_rank(
            qvec,
            i8_mat,
            bq_mat,
            top_k=chunk_top_k,
            bq_candidates=bq_candidates,
            min_score=self._active_min_score(),
        )
        best: dict[int, tuple[float, int, int]] = {}
        for i, score in ranked_chunks:
            fid = ids[i]
            current = best.get(fid)
            if current is None or score > current[0]:
                best[fid] = (score, starts[i], ends[i])
        ranked = sorted(best.items(), key=lambda kv: (-kv[1][0], kv[0]))[:limit]
        return [fid for fid, _ in ranked], dict(ranked)

    # ── 嵌入队列（后台低速；抄附件抽取 worker 的批 + 间隔范式）────────────────

    def embed_status(self) -> dict[str, Any]:
        """设置页的进度面：模型在不在 / 索引到哪了 / 有没有作业在跑 / Provider 状态。**不含任何绝对路径**。"""
        mgr = self._embedding_manager()
        cfg = mgr.get_config()
        model_id = self._active_model_id()
        conn = self.db.connect()
        try:
            total = self.repo.count_embeddable_files(conn)
            pending = self.repo.count_files_needing_embed(conn, model_id)
            chunks = self.repo.count_chunks(conn, model_id)
        finally:
            conn.close()
        builtin_available = E.model_present(self.root_path)
        available = self._is_model_available()
        with self._job_lock:
            job = self._job.to_dict() if self._job is not None else None
        email_semantic: Optional[dict[str, Any]] = None
        if self._sync_store_db_path:
            try:
                from src.semantic.service import get_semantic_service  # noqa: PLC0415

                email_semantic = get_semantic_service(
                    self._sync_store_db_path, library_root=self.root_path
                ).status()
            except Exception:  # noqa: BLE001 — email semantic status is informational
                email_semantic = None
        active_ep = getattr(self._encoder, "active_ep", None) or mgr.active_ep()
        return {
            "model": {
                "available": available,
                "model_id": model_id,
                "repo": EMBED_MODEL_REPO if cfg.kind == "builtin_onnx" else (cfg.base_url or ""),
                "approx_bytes": EMBED_MODEL_APPROX_BYTES,
                "bytes_on_disk": E.model_bytes_on_disk(self.root_path) if builtin_available else 0,
            },
            "provider": {
                "kind": cfg.kind,
                "base_url": cfg.base_url,
                "model": cfg.model,
                "dim": self._active_dim(),
                "min_score": self._active_min_score(),
                "active_ep": active_ep,
            },
            "index": {
                "files_total": total, "files_indexed": max(0, total - pending), "files_pending": pending, "chunks": chunks,
            },
            "job": job,
            **({"email_semantic": email_semantic} if email_semantic is not None else {}),
        }

    def probe_embed_providers(self, *, custom_url: Optional[str] = None) -> dict[str, Any]:
        """探测本机运行的 Ollama / LM Studio / 自定义 OpenAI-compatible 嵌入服务端。"""
        from src.embedding.openai_compat import probe_local_openai_servers  # noqa: PLC0415

        servers = probe_local_openai_servers(custom_url=custom_url)
        cfg = self._embedding_manager().get_config()
        return {
            "servers": servers,
            "current": {
                "kind": cfg.kind,
                "base_url": cfg.base_url,
                "model": cfg.model,
                "dim": cfg.dim,
                "min_score": cfg.min_score,
            },
        }

    def configure_embed_provider(
        self,
        *,
        kind: str,
        base_url: Optional[str] = None,
        model: Optional[str] = None,
        dim: Optional[int] = None,
        min_score: Optional[float] = None,
    ) -> dict[str, Any]:
        """切换本地嵌入 Provider（built-in ONNX vs 本机 Ollama / LM Studio），不同 model_id 自动共存。"""
        if kind not in ("builtin_onnx", "openai_compat"):
            raise LibraryError("E_INVALID_ARG", f"invalid provider kind: {kind!r}")
        if kind == "openai_compat":
            cleaned_url = (base_url or "").strip().rstrip("/")
            cleaned_model = (model or "").strip()
            if not cleaned_url or not cleaned_model:
                raise LibraryError("E_INVALID_ARG", "base_url and model are required for openai_compat provider")
            cfg = EmbeddingProviderConfig(
                kind="openai_compat",
                base_url=cleaned_url,
                model=cleaned_model,
                dim=dim if dim and dim > 0 else None,
                min_score=float(min_score) if min_score is not None else 0.35,
            )
        else:
            cfg = EmbeddingProviderConfig(
                kind="builtin_onnx",
                min_score=float(min_score) if min_score is not None else VECTOR_MIN_SCORE,
            )
        self._embedding_manager().set_config(cfg)
        self._reset_encoder()
        if self._is_model_available():
            conn = self.db.connect()
            try:
                pending = self.repo.count_files_needing_embed(conn, self._active_model_id())
            finally:
                conn.close()
            if pending > 0:
                self._kick_index()
        return self.embed_status()

    def _embed_one(self, encoder: Any, file_id: int) -> int:
        """一个文件：切块 → 只嵌 hash 变了的块 → 整文件替换。返回**真正跑了模型**的块数。"""
        model_id = self._active_model_id()
        conn = self.db.connect()
        try:
            text_row = self.repo.get_text(conn, file_id)
            existing = self.repo.chunk_vectors_by_hash(conn, file_id, model_id)
        finally:
            conn.close()
        if text_row is None:
            return 0
        source_hash = str(text_row["source_hash"])
        chunks = E.chunk_text(str(text_row["text_content"] or ""), filename=str(text_row["filename"]))
        todo = [c for c in chunks if c.text_hash not in existing]
        bq_map: dict[str, bytes] = {}
        for h, blob in existing.items():
            bq_map[h] = E.pack_bq(np.frombuffer(blob, dtype=np.int8))
        if todo:
            vectors = encoder.encode([c.payload for c in todo])
            for chunk, vec in zip(todo, vectors):
                existing[chunk.text_hash] = E.quantize(vec)
                bq_map[chunk.text_hash] = E.pack_bq(vec)
        now = time.time()
        rows = [
            {"idx": c.idx, "char_start": c.char_start, "char_end": c.char_end, "text_hash": c.text_hash,
             "source_hash": source_hash, "vec": existing[c.text_hash], "bq_vec": bq_map[c.text_hash], "created_at": now}
            for c in chunks
        ]
        with self.db.transaction() as conn:
            fresh = self.repo.get_text(conn, file_id)
            if fresh is None or str(fresh["source_hash"]) != source_hash:
                return 0
            self.repo.replace_chunks(conn, file_id, model_id, rows)
        return len(todo)

    def embed_pending(self, *, max_files: int = EMBED_BATCH_FILES) -> dict[str, Any]:
        """一批（可反复调用，天然可恢复：队列状态全在库里，不在内存）。"""
        encoder = self._get_encoder()
        if encoder is None:
            return {"available": False, "files": 0, "chunks": 0, "remaining": 0}
        model_id = self._active_model_id()
        files = chunks = 0
        conn = self.db.connect()
        try:
            queue = self.repo.files_needing_embed(conn, model_id, limit=max_files)
        finally:
            conn.close()
        for row in queue:
            chunks += self._embed_one(encoder, int(row["file_id"]))
            files += 1
        conn = self.db.connect()
        try:
            remaining = self.repo.count_files_needing_embed(conn, model_id)
        finally:
            conn.close()
        return {"available": True, "files": files, "chunks": chunks, "remaining": remaining}

    def rebuild_index(self) -> dict[str, Any]:
        """清掉本模型的全部向量并重新后台建（换模型 / 怀疑索引坏了时用）。没模型 → ``E_INVALID_STATE``。

        🔴 先判模型再清：反过来 = 没模型时把索引清了才报错，用户点一下丢一次索引。
        """
        if self._get_encoder() is None:
            raise LibraryError("E_INVALID_STATE", "semantic model is not downloaded", hint="先在设置页下载语义模型")
        model_id = self._active_model_id()
        with self.db.transaction() as conn:
            removed = self.repo.delete_chunks(conn, model=model_id)
        self._vec_cache = None
        with self._query_vec_lock:
            self._query_vec_cache.clear()
        logger.info(f"[library] semantic index rebuild: dropped {removed} chunks")
        # 🔴 已有作业在跑就让它跑（它自己会领走刚清空的全部文件）—— 不能因为「有人在建」
        # 就把「已经清掉了」这件事包装成报错扔回去。
        self._kick_index()
        return self.embed_status()

    # ── 后台作业（下载 / 建索引各一个，进程内单实例）──────────────────────────

    def _spawn_job(self, kind: str, target: Any) -> None:
        """起一个后台作业。进程内单实例 —— 已有作业在跑就 ``E_INVALID_STATE``。"""
        with self._job_lock:
            if self._job is not None and self._job.running:
                raise LibraryError("E_INVALID_STATE", f"job {self._job.kind!r} is already running")
            job = _Job(kind=kind, started_at=time.time())
            self._job = job
        threading.Thread(target=target, args=(job,), name=f"library-{kind}", daemon=True).start()

    def _kick_index(self) -> None:
        """把队列交给后台低速作业（搜索时顺带踢一脚，与 ``search`` 里「pending 文件顺带抽取」同一姿态）。

        🔴 没有这一下，新写入 / 改过的文件只能等用户点「重建索引」—— 那是把全库推倒重来，
        而这里要的是「只补新的那几个」。已有作业在跑就让它跑：队列状态全在库里，它自己会领走新文件。
        """
        try:
            self._spawn_job("index", self._run_index)
        except LibraryError:
            pass

    def start_download_job(self) -> dict[str, Any]:
        """下载权重（约 614 MB）。🔴 只在用户显式点「下载语义模型」时才走到这里。"""
        if E.model_present(self.root_path):
            raise LibraryError("E_INVALID_STATE", "semantic model is already downloaded")
        self._spawn_job("download", self._run_download)
        return self.embed_status()

    def start_index_job(self) -> dict[str, Any]:
        if self._get_encoder() is None:
            raise LibraryError("E_INVALID_STATE", "semantic model is not downloaded", hint="先在设置页下载语义模型")
        self._spawn_job("index", self._run_index)
        return self.embed_status()

    def cancel_download_job(self) -> dict[str, Any]:
        """取消正在进行的模型下载，保留 ``.part`` 文件供下次断点续传。"""
        with self._job_lock:
            if (
                self._job is None
                or not self._job.running
                or self._job.kind != "download"
                or self._download_cancel is None
            ):
                raise LibraryError("E_INVALID_STATE", "no download job is running")
            self._download_cancel.set()
        return self.embed_status()

    def _run_download(self, job: _Job) -> None:
        try:
            job.total = EMBED_MODEL_APPROX_BYTES
            cancel_ev = threading.Event()
            with self._job_lock:
                self._download_cancel = cancel_ev

            def progress(done: int, total: int) -> None:
                job.done, job.total = done, max(total, done)

            def on_metrics(metrics: dict[str, Any]) -> None:
                job.speed_bps = metrics.get("speed_bps")
                job.eta_seconds = metrics.get("eta_seconds")
                job.mirror = metrics.get("mirror")

            try:
                from src.config import config as _cfg

                custom_hf = str(getattr(_cfg, "hf_endpoint", "") or "").strip()
            except Exception:  # noqa: BLE001 — 单测裸环境可能未初始化全局 Config
                custom_hf = ""
            endpoints = [custom_hf] if custom_hf else None

            E.download_model(
                self.root_path,
                progress=progress,
                on_metrics=on_metrics,
                cancel_event=cancel_ev,
                endpoints=endpoints,
            )
            self._reset_encoder()
        except E.DownloadCancelled:
            job.cancelled = True
            job.error = None
            logger.info("[library] semantic model download cancelled")
        except Exception as exc:  # noqa: BLE001 — 作业失败进 job.error，由设置页显示
            job.error = str(exc)
            logger.warning(f"[library] semantic model download failed: {exc}")
        finally:
            with self._job_lock:
                self._download_cancel = None
            job.running, job.finished_at = False, time.time()
        # 下完接着建一次索引：否则用户等完 614 MB 看到的仍是 files_pending 一动不动，
        # 而唯一能按的按钮叫「重建索引」（名字说的是另一件事）。
        # 🔴 必须在 finally **之后** —— 作业是进程内单实例，还挂着 running 时起第二个会被自己挡掉。
        if job.error is None and not job.cancelled:
            self._kick_index()

    def _run_index(self, job: _Job) -> None:
        """低速循环：一批 ``EMBED_BATCH_FILES`` 个文件，批间 sleep，不跟前台抢 CPU。"""
        try:
            stalled, last_remaining = 0, -1
            while True:
                batch = self.embed_pending(max_files=EMBED_BATCH_FILES)
                job.done += int(batch["files"])
                job.total = job.done + int(batch["remaining"])
                if not batch["available"] or batch["files"] == 0:
                    break
                # 领了文件却没让队列变短（正文一直在被改 / 该文件反复失败）→ 三轮后收手，不空转。
                stalled = stalled + 1 if batch["remaining"] == last_remaining else 0
                last_remaining = int(batch["remaining"])
                if stalled >= 3:
                    job.error = "index stalled: queue not shrinking"
                    break
                time.sleep(EMBED_BATCH_SLEEP_SEC)
        except Exception as exc:  # noqa: BLE001 — 同上
            job.error = str(exc)
            logger.warning(f"[library] semantic index job failed: {exc}")
        finally:
            job.running, job.finished_at = False, time.time()

    def history(self, file_id: int) -> list[dict[str, Any]]:
        conn = self.db.connect()
        try:
            self._require_file(conn, file_id)
            return self.repo.list_history(conn, int(file_id))
        finally:
            conn.close()

    def history_snapshot(self, file_id: int, history_id: int) -> dict[str, Any]:
        """单条历史的快照正文。

        列表端点只给 ``snapshot_bytes``（一次拉 50 条正文太重），要看正文走这里。
        🔴 必须校验 ``history_id`` 确实属于 ``file_id``：不校验的话，知道任意 history_id
        就能读到别的文件的正文，等于绕过按文件的存在性检查。
        """
        conn = self.db.connect()
        try:
            self._require_file(conn, file_id)
            row = self.repo.get_history(conn, int(history_id))
            if row is None or int(row["file_id"]) != int(file_id):
                raise LibraryError("E_NOT_FOUND", f"history {history_id} not found for file {file_id}")
            return {**row, "content_snapshot": str(row["content_snapshot"]).removeprefix("\ufeff")}
        finally:
            conn.close()

    # ── 写面 ──────────────────────────────────────────────────────────────────

    def _assert_writable(self, mount: MountRoot, rel_path: str, actor: Actor, *, check_ext: bool = True) -> None:
        top = rel_path.split("/")[0] if rel_path else ""
        if not mount.is_external:
            if top == PROJECTION_SLUG:
                raise LibraryError("E_AUTH_FAILED", "mail-attachments projection is read-only", hint="用「存到资料库」复制一份")
            if top == TRASH_SLUG:
                raise LibraryError("E_AUTH_FAILED", ".trash is managed by the service")
            if top not in ROOT_WRITABLE_TOP:
                raise LibraryError("E_INVALID_ARG", f"unknown top-level folder: {top!r}", hint=f"可写顶层：{', '.join(ROOT_WRITABLE_TOP)}")
            if actor.kind == "custom_agent" and top != AGENT_DOCS_SLUG:
                raise LibraryError("E_AUTH_FAILED", f"custom agents may only write under {AGENT_DOCS_SLUG}/")
            if actor.kind == "main_agent" and top not in (AGENT_DOCS_SLUG, "my-docs"):
                raise LibraryError("E_AUTH_FAILED", f"main agent may only write under {AGENT_DOCS_SLUG}/ or my-docs/")
        elif mount.mode != "rw":
            raise LibraryError("E_AUTH_FAILED", f"mount @{mount.label} is read-only", reason="read_only")
        if actor.is_agent and check_ext:
            ext = Path(rel_path).suffix.lower()
            if ext not in WRITE_EXT_ALLOWLIST:
                raise LibraryError("E_AUTH_FAILED", f"agents may only write {', '.join(WRITE_EXT_ALLOWLIST)} files")

    @staticmethod
    def _is_occupied(resolved: ResolvedPath, row: Optional[dict[str, Any]]) -> bool:
        return os.path.lexists(resolved.abs_path) or (row is not None and row["status"] != "missing")

    def _dedupe_target(self, conn, wanted: ResolvedPath) -> ResolvedPath:
        """同名冲突加 _1 _2 后缀（与 AttachmentStore.save 的 dedup 同款）。"""
        stem, suffix = os.path.splitext(wanted.filename)
        stem = stem[:180]  # 落名时最长截到 200 字符，序号被截掉就永远找不到空位
        resolved = wanted
        counter = 1
        while self._is_occupied(resolved, self.repo.get_file_by_key(conn, resolved.mount.id, resolved.rel_key)):
            alt = f"{stem}_{counter}{suffix}"
            rel = f"{wanted.parent_path}/{alt}" if wanted.parent_path else alt
            resolved = self._resolve_virtual(conn, P.join_virtual(wanted.mount, rel), for_write=True)
            counter += 1
        return resolved

    @staticmethod
    def _check_size(nbytes: int, actor: Actor) -> None:
        cap = TEXT_WRITE_MAX_BYTES if actor.is_agent else UPLOAD_MAX_BYTES
        if nbytes > cap:
            raise LibraryError("E_INVALID_ARG", f"content too large ({nbytes} > {cap} bytes)", reason="too_large")

    def create_file(
        self,
        path: str,
        content: bytes,
        *,
        actor: Actor = USER,
        source: str = "user",
        source_ref: Optional[str] = None,
        change_note: Optional[str] = None,
        on_conflict: str = "fail",
    ) -> dict[str, Any]:
        """新建（``expected_hash=None`` 语义）：路径已存在 → 409 ``E_VERSION_CONFLICT``；
        ``on_conflict='rename'`` 则改存为 ``名字_1``，返回体里的 ``filename`` 是实际落地的名字。"""
        self._check_size(len(content), actor)
        with self._changing() as (conn, changes):
            resolved = self._resolve_virtual(conn, path, for_write=True)
            if not resolved.filename:
                raise LibraryError("E_INVALID_ARG", "path must name a file")
            self._assert_writable(resolved.mount, resolved.rel_path, actor)
            if on_conflict == "rename":
                resolved = self._dedupe_target(conn, resolved)
            existing = self.repo.get_file_by_key(conn, resolved.mount.id, resolved.rel_key)
            if self._is_occupied(resolved, existing):
                raise LibraryError("E_VERSION_CONFLICT", f"already exists: {resolved.virtual_path}", hint="覆写请带 expected_hash", reason="name_taken")
            self._write_bytes(resolved, content, "create_new")
            file_id = self._register(conn, resolved, existing, content=content, source=source, source_ref=source_ref, created_by=actor.changed_by)
            row = self.repo.get_file(conn, file_id)
            if row["kind"] in TEXT_KINDS:
                self._record_history(conn, row, old_hash=None, content=content, actor=actor, change_note=change_note)
            changes.append(self._change(file_id, P.join_virtual(resolved.mount, resolved.parent_path)))
            return self._file_dict(row, resolved.mount)

    def write_file(
        self,
        file_id: int,
        content: str,
        *,
        expected_hash: Optional[str],
        actor: Actor = USER,
        change_note: Optional[str] = None,
        from_snapshot: bool = False,
    ) -> dict[str, Any]:
        """整体覆写，``expected_hash`` CAS。相同 hash = no-op（不记历史）。

        超过 ``READ_TOOL_MAX_BYTES`` 的文件，``file()`` 只给 hash、不给正文，调用方手里不可能有原文 ——
        hash 对得上也拒绝，否则会用残缺的内容盖掉整份文件。``from_snapshot``（回滚）除外。

        不是 UTF-8 的文件一律拒绝，回滚也不例外：它现在的内容没有进历史，盖掉就找不回来。先于 hash 判断，
        免得冲突响应把缺损的正文带给调用方去合并。原文带 BOM 而 ``content`` 没有时补回来（读接口去掉了它）；
        回滚要精确还原当时的字节，不补。
        """
        data = content.encode("utf-8")
        self._check_size(len(data), actor)
        with self._changing() as (conn, changes):
            row = self._require_file(conn, file_id)
            if row["status"] != "present":
                raise LibraryError("E_INVALID_STATE", f"file {file_id} is {row['status']}", reason="file_missing")
            if row["kind"] not in TEXT_KINDS:
                raise LibraryError("E_INVALID_ARG", "only text files can be written through the editor")
            resolved = self._resolve_row(conn, row)
            self._assert_writable(resolved.mount, resolved.rel_path, actor)
            row = self._reconcile_file(conn, row)
            current_hash = row["content_hash"]
            current = self._read_bytes(resolved)
            if not _is_utf8(current):
                raise _not_utf8_error(file_id)
            if current.startswith(codecs.BOM_UTF8) and not from_snapshot and not data.startswith(codecs.BOM_UTF8):
                data = codecs.BOM_UTF8 + data
            if expected_hash is None or expected_hash != current_hash:
                raise LibraryError(
                    "E_VERSION_CONFLICT",
                    "file changed since it was read" if expected_hash else "file already exists",
                    hint="按返回的 content_hash / content 合并后重试一次",
                    data={"content_hash": current_hash, "content": _decode_text(current)},
                )
            new_hash = _sha256(data)
            if new_hash == current_hash:
                return self._file_dict(row, resolved.mount)
            if not from_snapshot and int(row["size_bytes"] or 0) > READ_TOOL_MAX_BYTES:
                raise LibraryError(
                    "E_INVALID_STATE",
                    f"file {file_id} is too large to overwrite ({row['size_bytes']} > {READ_TOOL_MAX_BYTES} bytes)",
                    hint="文件太大，读不出完整正文，不能整体覆写；只能追加，或用其他应用编辑",
                    reason="too_large",
                )
            self._write_bytes(resolved, data, "overwrite")
            self._after_write(conn, row, data, new_hash)
            changes.append(self._change(file_id, P.join_virtual(resolved.mount, resolved.parent_path)))
            self._record_history(conn, row, old_hash=current_hash, content=data, actor=actor, change_note=change_note)
            return self._file_dict(self.repo.get_file(conn, int(file_id)), resolved.mount)

    def append_file(self, file_id: int, content: str, *, actor: Actor = USER, change_note: Optional[str] = None) -> dict[str, Any]:
        """只追加（加性，冲突面为零）；历史快照仍是追加后的全文。"""
        data = content.encode("utf-8")
        with self._changing() as (conn, changes):
            row = self._require_file(conn, file_id)
            if row["status"] != "present":
                raise LibraryError("E_INVALID_STATE", f"file {file_id} is {row['status']}", reason="file_missing")
            if row["kind"] not in TEXT_KINDS:
                raise LibraryError("E_INVALID_ARG", "only text files can be appended")
            resolved = self._resolve_row(conn, row)
            self._assert_writable(resolved.mount, resolved.rel_path, actor)
            row = self._reconcile_file(conn, row)
            if not _is_utf8(self._read_bytes(resolved)):
                raise _not_utf8_error(file_id)
            self._check_size(len(data) + int(row["size_bytes"] or 0), actor)
            old_hash = row["content_hash"]
            self._write_bytes(resolved, data, "append")
            full = self._read_bytes(resolved)
            new_hash = _sha256(full)
            self._after_write(conn, row, full, new_hash)
            changes.append(self._change(file_id, P.join_virtual(resolved.mount, resolved.parent_path)))
            self._record_history(conn, row, old_hash=old_hash, content=full, actor=actor, change_note=change_note)
            return self._file_dict(self.repo.get_file(conn, int(file_id)), resolved.mount)

    def move_file(self, file_id: int, target_path: str, *, actor: Actor = USER, exact: bool = False) -> dict[str, Any]:
        """``target_path`` = 新的完整虚拟路径；指向已有目录时保留文件名移进去。目标被占 → 409。

        ``exact``（改名）：目标就是最终路径，同名文件夹算被占，不移进去。
        """
        with self._changing() as (conn, changes):
            row = self._require_file(conn, file_id)
            if row["status"] != "present":
                raise LibraryError("E_INVALID_STATE", f"file {file_id} is {row['status']}", reason="file_missing")
            src = self._resolve_row(conn, row)
            self._assert_writable(src.mount, src.rel_path, actor, check_ext=False)
            probe = self._resolve_virtual(conn, target_path)
            if not exact and os.path.isdir(probe.abs_path):
                target_path = P.join_virtual(probe.mount, f"{probe.rel_path}/{row['filename']}" if probe.rel_path else str(row["filename"]))
            dst = self._resolve_virtual(conn, target_path, for_write=True)
            if not dst.filename:
                raise LibraryError("E_INVALID_ARG", "target must name a file")
            self._assert_writable(dst.mount, dst.rel_path, actor)
            if dst.mount.id == src.mount.id and dst.rel_key == src.rel_key and dst.rel_path == src.rel_path:
                return self._file_dict(row, src.mount)
            occupied = self.repo.get_file_by_key(conn, dst.mount.id, dst.rel_key)
            same_row = occupied is not None and int(occupied["id"]) == int(file_id)
            if (occupied is not None and not same_row and occupied["status"] != "missing") or (
                os.path.lexists(dst.abs_path) and not (same_row and os.path.samefile(src.abs_path, dst.abs_path))
            ):
                raise LibraryError("E_INVALID_STATE", f"target already exists: {dst.virtual_path}", reason="name_taken")
            if occupied is not None and not same_row:  # missing 行占着 key：让位（其 id 已悬空于磁盘）
                self.repo.delete_file(conn, int(occupied["id"]))
            os.makedirs(os.path.dirname(dst.abs_path), exist_ok=True)
            shutil.move(src.abs_path, dst.abs_path)
            fields: dict[str, Any] = {}
            kind = kind_for_filename(dst.filename)
            if kind != row["kind"]:
                fields = {"kind": kind, "text_status": initial_text_status(kind)}
                self.repo.delete_text(conn, int(file_id))
            elif dst.filename != row["filename"]:
                self.repo.rename_text(conn, int(file_id), dst.filename)
            self.repo.update_file(
                conn, int(file_id), mount_id=dst.mount.id, rel_path=dst.rel_path, rel_key=dst.rel_key,
                parent_path=dst.parent_path, filename=dst.filename, updated_at=time.time(), **fields,
            )
            changes.append(self._change(
                file_id, P.join_virtual(dst.mount, dst.parent_path), P.join_virtual(src.mount, src.parent_path),
            ))
            return self._file_dict(self.repo.get_file(conn, int(file_id)), dst.mount)

    # ── 文件夹（新建 / 改名 / 移到废纸篓）────────────────────────────────────

    @staticmethod
    def _folder_name(name: str) -> str:
        cleaned = _nfc(str(name or "")).strip()
        if not cleaned or "/" in cleaned or "\\" in cleaned or cleaned.startswith("."):
            raise LibraryError("E_INVALID_ARG", f"invalid folder name: {name!r}")
        return cleaned

    def _writable_subfolder(self, conn, path: str, actor: Actor, *, for_write: bool = False) -> ResolvedPath:
        """解析一个可写根下的子文件夹（根本身、投影、废纸篓、只读挂载都不行）。"""
        resolved = self._resolve_virtual(conn, path, for_write=for_write)
        if not resolved.filename or (not resolved.mount.is_external and not resolved.parent_path):
            raise LibraryError("E_INVALID_ARG", "root folders cannot be changed", hint="只能在根下面建、改、删子文件夹")
        self._assert_writable(resolved.mount, resolved.rel_path, actor, check_ext=False)
        return resolved

    def _folder_dict(self, resolved: ResolvedPath) -> dict[str, Any]:
        return {
            "path": resolved.virtual_path,
            "parent_path": P.join_virtual(resolved.mount, resolved.parent_path),
            "name": resolved.filename,
            "mount_id": resolved.mount.id,
            "file_count": 0,
        }

    def create_folder(self, parent_path: str, name: str, *, actor: Actor = USER) -> dict[str, Any]:
        """在 ``parent_path`` 下新建空文件夹。同名已存在 → 409 ``name_taken``。"""
        folder = self._folder_name(name)
        conn = self.db.connect()
        try:
            parent = self._resolve_virtual(conn, parent_path)
            rel = f"{parent.rel_path}/{folder}" if parent.rel_path else folder
            resolved = self._writable_subfolder(conn, P.join_virtual(parent.mount, rel), actor, for_write=True)
            if not os.path.isdir(parent.abs_path) and parent.parent_path:
                raise LibraryError("E_NOT_FOUND", f"folder not found: {parent_path}")
            if os.path.lexists(resolved.abs_path):
                raise LibraryError("E_INVALID_STATE", f"already exists: {resolved.virtual_path}", reason="name_taken")
            os.makedirs(resolved.abs_path)
            return self._folder_dict(resolved)
        finally:
            conn.close()

    def rename_folder(self, path: str, name: str, *, actor: Actor = USER) -> dict[str, Any]:
        """文件夹改名：磁盘上改目录名，索引行跟着换路径（文件 id 不变，事项和对话里的链接不断）。"""
        folder = self._folder_name(name)
        with self._changing() as (conn, changes):
            src = self._writable_subfolder(conn, path, actor)
            if not os.path.isdir(src.abs_path):
                raise LibraryError("E_NOT_FOUND", f"folder not found: {path}")
            new_rel = f"{src.parent_path}/{folder}" if src.parent_path else folder
            dst = self._writable_subfolder(conn, P.join_virtual(src.mount, new_rel), actor, for_write=True)
            if dst.rel_path == src.rel_path:
                return self._folder_dict(dst)
            # 只改大小写时目标在不分大小写的盘上「已存在」，就是它自己。
            if os.path.lexists(dst.abs_path) and dst.rel_key != src.rel_key:
                raise LibraryError("E_INVALID_STATE", f"target already exists: {dst.virtual_path}", reason="name_taken")
            os.rename(src.abs_path, dst.abs_path)
            now = time.time()
            for row in self.repo.list_rows_under(conn, src.mount.id, src.rel_path):
                rel_path = dst.rel_path + str(row["rel_path"])[len(src.rel_path):]
                parent = rel_path.rpartition("/")[0]
                self.repo.update_file(
                    conn, int(row["id"]), rel_path=rel_path, rel_key=P.rel_key_of(rel_path), parent_path=parent, updated_at=now,
                )
                changes.append(self._change(
                    int(row["id"]), P.join_virtual(dst.mount, parent), P.join_virtual(src.mount, str(row["parent_path"])),
                ))
            return self._folder_dict(dst)

    def trash_folder(self, path: str, *, actor: Actor = USER) -> dict[str, Any]:
        """把库内一个文件夹里的文件逐个移到废纸篓（各自记着原位置，恢复时目录会重建），再删掉空目录。

        挂载的文件夹不走这里：那是用户自己的目录，删除只走系统废纸篓。
        """
        conn = self.db.connect()
        try:
            resolved = self._writable_subfolder(conn, path, actor)
            if resolved.mount.is_external:
                raise LibraryError("E_AUTH_FAILED", "mounted folders use the system trash", hint="挂载区删除 = shell.trashItem，不进库内 .trash")
            if not os.path.isdir(resolved.abs_path):
                raise LibraryError("E_NOT_FOUND", f"folder not found: {path}")
            ids = [int(r["id"]) for r in self.repo.list_rows_under(conn, resolved.mount.id, resolved.rel_path)]
        finally:
            conn.close()
        for file_id in ids:
            self.trash_file(file_id, actor=actor)
        for dirpath, _dirs, _files in os.walk(resolved.abs_path, topdown=False):
            junk = os.path.join(dirpath, ".DS_Store")
            if os.path.isfile(junk) and not os.path.islink(junk):
                os.remove(junk)
            try:
                os.rmdir(dirpath)
            except OSError:
                pass  # 里面还有没进索引的文件：目录留着，不替用户删
        return {"path": resolved.virtual_path, "trashed": len(ids), "removed": not os.path.lexists(resolved.abs_path)}

    def trash_file(self, file_id: int, *, actor: Actor = USER) -> dict[str, Any]:
        """软删：搬到 ``.trash/{id}/{filename}``；``parent_path`` 保留原文件夹供 restore。挂载区拒（走系统废纸篓）。"""
        with self._changing() as (conn, changes):
            row = self._require_file(conn, file_id)
            if row["status"] == "trashed":
                return self._file_dict(row, self.root)
            src = self._resolve_row(conn, row)
            if src.mount.is_external:
                raise LibraryError("E_AUTH_FAILED", "mounted folders use the system trash", hint="挂载区删除 = shell.trashItem，不进库内 .trash")
            self._assert_writable(src.mount, src.rel_path, actor, check_ext=False)
            trash_rel = f"{TRASH_SLUG}/{int(file_id)}/{row['filename']}"
            dst_abs = os.path.join(self.root_path, TRASH_SLUG, str(int(file_id)), str(row["filename"]))
            if row["status"] == "present" and os.path.lexists(src.abs_path):
                os.makedirs(os.path.dirname(dst_abs), exist_ok=True)
                shutil.move(src.abs_path, dst_abs)
            self.repo.update_file(
                conn, int(file_id), rel_path=trash_rel, rel_key=P.rel_key_of(trash_rel), status="trashed", updated_at=time.time(),
            )
            changes.append(self._change(file_id, TRASH_SLUG, str(row["parent_path"])))
            out = self._file_dict(self.repo.get_file(conn, int(file_id)), self.root)
        self.sweep_trash()
        return out

    def restore_file(self, file_id: int) -> dict[str, Any]:
        with self._changing() as (conn, changes):
            row = self._require_file(conn, file_id)
            if row["status"] != "trashed":
                raise LibraryError("E_INVALID_STATE", f"file {file_id} is not in trash")
            original = f"{row['parent_path']}/{row['filename']}" if row["parent_path"] else str(row["filename"])
            dst = self._resolve_virtual(conn, original, for_write=True)
            occupied = self.repo.get_file_by_key(conn, 0, dst.rel_key)
            if (occupied is not None and occupied["status"] != "missing") or os.path.lexists(dst.abs_path):
                raise LibraryError("E_INVALID_STATE", f"original path is occupied: {original}", hint="先把占位的文件移走", reason="restore_occupied")
            if occupied is not None:
                self.repo.delete_file(conn, int(occupied["id"]))
            src_abs = os.path.join(self.root_path, *str(row["rel_path"]).split("/"))
            status = "present"
            if os.path.lexists(src_abs):
                os.makedirs(os.path.dirname(dst.abs_path), exist_ok=True)
                shutil.move(src_abs, dst.abs_path)
                shutil.rmtree(os.path.dirname(src_abs), ignore_errors=True)
            else:
                status = "missing"
            self.repo.update_file(
                conn, int(file_id), rel_path=dst.rel_path, rel_key=dst.rel_key, status=status, updated_at=time.time(),
            )
            changes.append(self._change(file_id, dst.parent_path, TRASH_SLUG))
            return self._file_dict(self.repo.get_file(conn, int(file_id)), self.root)

    def purge_file(self, file_id: int) -> dict[str, Any]:
        """立即永久删除（F11）：只对 ``trashed`` 行；真删文件 + 删行（历史 / 文本 / FTS 一并清）。"""
        with self._changing() as (conn, changes):
            row = self._require_file(conn, file_id)
            if row["status"] != "trashed":
                raise LibraryError("E_INVALID_STATE", "only trashed files can be purged", hint="先删除进废纸篓")
            shutil.rmtree(os.path.join(self.root_path, TRASH_SLUG, str(int(file_id))), ignore_errors=True)
            self.repo.delete_file(conn, int(file_id))
            changes.append(self._change(file_id, TRASH_SLUG))
            return {"id": int(file_id), "purged": True}

    def sweep_trash(self, ttl_seconds: int = TRASH_TTL_DAYS * 86400) -> int:
        """清掉超 TTL 的 ``.trash/{id}/``（抄 compose_staging.sweep_stale）；行随目录一起删。"""
        root = Path(self.root_path) / TRASH_SLUG
        if not root.is_dir():
            return 0
        cutoff = time.time() - ttl_seconds
        removed = 0
        with self.db.transaction() as conn:
            for child in root.iterdir():
                if not child.is_dir() or not child.name.isdigit():
                    continue
                try:
                    if child.stat().st_mtime < cutoff:
                        shutil.rmtree(child)
                        row = self.repo.get_file(conn, int(child.name))
                        if row is not None and row["status"] == "trashed":
                            self.repo.delete_file(conn, int(child.name))
                        removed += 1
                except OSError as exc:
                    logger.warning(f"[library] sweep {child.name} failed: {exc}")
        if removed:
            logger.info(f"[library] swept {removed} expired trash entr(y/ies)")
        return removed

    def rollback(self, file_id: int, history_id: int, *, actor: Actor = USER) -> dict[str, Any]:
        """拿快照做一次普通写（同一道 CAS / 写侧强制 / 历史）。"""
        conn = self.db.connect()
        try:
            hist = self.repo.get_history(conn, int(history_id))
            row = self._require_file(conn, file_id)
            row = self._reconcile_file(conn, row)
            conn.commit()
        finally:
            conn.close()
        if hist is None or int(hist["file_id"]) != int(file_id):
            raise LibraryError("E_NOT_FOUND", f"history {history_id} not found for file {file_id}")
        snapshot = str(hist["content_snapshot"])
        if _sha256(snapshot.encode("utf-8")) != hist["new_hash"]:
            raise LibraryError(
                "E_INVALID_STATE", f"history {history_id} does not match the bytes it was taken from",
                hint="这条快照是从非 UTF-8 文件转出来的，内容有缺损", reason="snapshot_damaged",
            )
        return self.write_file(
            file_id, snapshot, expected_hash=row["content_hash"], actor=actor,
            change_note=f"rollback to #{int(history_id)}", from_snapshot=True,
        )

    def keep_attachment(
        self,
        target_folder: str,
        *,
        filename: str,
        src_path: str,
        attachment_id: int,
        text: Optional[dict[str, Any]] = None,
        actor: Actor = USER,
    ) -> dict[str, Any]:
        """「另存到资料库」：真复制 + 连已抽好的附件文本一起复制进 ``library_text``（投影零成本，不重抽）。

        ``src_path`` 由调用方经 ``attachment.py::_resolve_guarded_path`` 钉在附件存储根内后传入。
        ``text`` = ``{text_content, extractor, truncated}``（``email_attachment_text`` 的 extracted 行）或 None。
        """
        with self._changing() as (conn, changes):
            folder = self._resolve_virtual(conn, target_folder)
            self._assert_writable(folder.mount, folder.rel_path, actor, check_ext=False)
            if not os.path.isdir(folder.abs_path):
                raise LibraryError("E_NOT_FOUND", f"folder not found: {target_folder}")
            base = folder.rel_path
            resolved = self._resolve_virtual(conn, P.join_virtual(folder.mount, f"{base}/{filename}" if base else filename), for_write=True)
            resolved = self._dedupe_target(conn, resolved)
            try:
                size = os.stat(src_path).st_size
            except OSError as exc:
                raise LibraryError("E_NOT_FOUND", "attachment file missing on disk") from exc
            if size > UPLOAD_MAX_BYTES:
                raise LibraryError("E_INVALID_ARG", f"attachment too large ({size} > {UPLOAD_MAX_BYTES} bytes)", reason="too_large")
            os.makedirs(os.path.dirname(resolved.abs_path), exist_ok=True)
            shutil.copyfile(src_path, resolved.abs_path)
            content = self._read_bytes(resolved)
            existing = self.repo.get_file_by_key(conn, resolved.mount.id, resolved.rel_key)
            file_id = self._register(
                conn, resolved, existing, content=content, source="mail", source_ref=str(int(attachment_id)), created_by=actor.changed_by,
            )
            if text and text.get("text_content"):
                self.repo.upsert_text(
                    conn, file_id, filename=resolved.filename, text=str(text["text_content"]),
                    extractor=str(text.get("extractor") or "attachment"), source_hash=_sha256(content),
                    truncated=bool(text.get("truncated")),
                )
                self.repo.update_file(conn, file_id, text_status="extracted", updated_at=time.time())
            changes.append(self._change(file_id, P.join_virtual(resolved.mount, resolved.parent_path)))
            return self._file_dict(self.repo.get_file(conn, file_id), resolved.mount)

    def rescan(self, mount_id: Optional[int] = None) -> dict[str, Any]:
        """全量对账（设置页按钮）：磁盘 → 行（新增 / missing / 外部改动）。

        返回 ``{scanned, added, updated, missing, elapsed_ms}``：``updated`` = size / mtime 变了而补记的行
        （含 external 历史）；顺带 sweep 的过期废纸篓条目只进日志。
        """
        started = time.monotonic()
        stats = {"scanned": 0, "added": 0, "updated": 0, "missing": 0}
        with self.db.transaction() as conn:
            mounts: list[MountRoot] = []
            if mount_id is None or int(mount_id) == 0:
                mounts.append(self.root)
            for row in self.repo.list_mounts(conn):
                if mount_id is not None and int(mount_id) != int(row["id"]):
                    continue
                if os.path.isdir(row["abs_path"]):
                    mounts.append(self._mount_from_row(row))
                    if row["status"] != "ok":
                        self.repo.update_mount(conn, int(row["id"]), status="ok")
                elif row["status"] == "ok":
                    self.repo.update_mount(conn, int(row["id"]), status="unavailable")
            for mount in mounts:
                for k, v in self._rescan_mount(conn, mount).items():
                    stats[k] += v
        self.sweep_trash()
        stats["elapsed_ms"] = int((time.monotonic() - started) * 1000)
        return stats

    # ── 对账内核 ──────────────────────────────────────────────────────────────

    def _rescan_mount(self, conn, mount: MountRoot) -> dict[str, int]:
        stats = {"scanned": 0, "added": 0, "updated": 0, "missing": 0}
        seen: set[str] = set()
        for parent_rel in self._walk_dirs(mount):
            try:
                resolved = P.resolve(mount, parent_rel)
            except PathError:
                continue
            s = self._reconcile_folder(conn, resolved, force=True, seen=seen)
            for k in stats:
                stats[k] += s[k]
        now = time.time()
        for row in self.repo.list_mount_rows(conn, mount.id):
            if row["rel_key"] not in seen and row["status"] == "present":
                self.repo.update_file(conn, int(row["id"]), status="missing", updated_at=now)
                stats["missing"] += 1
        return stats

    def _walk_dirs(self, mount: MountRoot) -> list[str]:
        """磁盘目录清单（含根 ``''``，库根除外 —— 库根只走四个顶层）。"""
        out: list[str] = []
        stack = [""] if mount.is_external else list(ROOT_WRITABLE_TOP)
        while stack and len(out) < TREE_MAX_DIRS:
            rel = stack.pop()
            out.append(rel)
            base = os.path.join(mount.abs_path, *rel.split("/")) if rel else mount.abs_path
            try:
                with os.scandir(base) as it:
                    for entry in it:
                        if entry.is_symlink() or not entry.is_dir(follow_symlinks=False):
                            continue
                        name = _nfc(entry.name)
                        if name in SCAN_SKIP_DIRS or (mount.is_external and name.startswith(".")):
                            continue
                        stack.append(f"{rel}/{name}" if rel else name)
            except OSError:
                continue
        return out

    def _count_files_on_disk(self, root: str) -> int:
        count = 0
        for _dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if d not in SCAN_SKIP_DIRS and not d.startswith(".")]
            count += len(filenames)
            if count > MOUNT_MAX_FILES:
                break
        return count

    def _reconcile_folder(self, conn, folder: ResolvedPath, *, force: bool = False, seen: Optional[set[str]] = None) -> dict[str, int]:
        """一个目录（非递归）：目录 mtime 没变就跳过；否则登记新文件、标 missing、补记外部改动。"""
        stats = {"scanned": 0, "added": 0, "updated": 0, "missing": 0}
        mount = folder.mount
        if not mount.is_external and not folder.rel_path:
            return stats
        try:
            dir_st = os.stat(folder.abs_path)
        except OSError:
            return stats
        memo_key = f"dirmtime:{mount.id}:{folder.rel_path}"
        memo = f"{dir_st.st_mtime_ns}"
        prior = conn.execute("SELECT value FROM library_meta WHERE key=?", (memo_key,)).fetchone()
        rows = {r["rel_key"]: r for r in self.repo.list_folder_rows(conn, mount.id, folder.rel_path)}
        if not force and prior is not None and prior[0] == memo:
            if seen is not None:
                seen.update(rows)
            return stats
        now = time.time()
        present_keys: set[str] = set()
        try:
            entries = list(os.scandir(folder.abs_path))
        except OSError:
            return stats
        for entry in entries:
            if entry.is_symlink() or not entry.is_file(follow_symlinks=False):
                continue
            name = _nfc(entry.name)
            rel = f"{folder.rel_path}/{name}" if folder.rel_path else name
            if P.denied_reason(mount, rel):
                continue
            key = P.rel_key_of(rel)
            present_keys.add(key)
            stats["scanned"] += 1
            st = entry.stat(follow_symlinks=False)
            row = rows.get(key)
            if row is None:
                kind = kind_for_filename(name)
                self.repo.insert_file(
                    conn, mount_id=mount.id, rel_path=rel, rel_key=key, parent_path=folder.rel_path, filename=name,
                    kind=kind, size_bytes=st.st_size, mtime=st.st_mtime, content_hash=None, source="user",
                    source_ref=None, created_by="user", status="present", text_status=initial_text_status(kind),
                    created_at=now, updated_at=now,
                )
                stats["added"] += 1
                continue
            if (
                row["status"] != "present"
                or int(row["size_bytes"] or -1) != st.st_size
                or float(row["mtime"] or 0.0) != st.st_mtime
                or row["rel_path"] != rel
            ):
                self._note_external_change(conn, row, os.path.join(folder.abs_path, entry.name), st, rel=rel, parent=folder.rel_path, filename=name)
                stats["updated"] += 1
        for key, row in rows.items():
            if key not in present_keys and row["status"] == "present":
                self.repo.update_file(conn, int(row["id"]), status="missing", updated_at=now)
                stats["missing"] += 1
        if seen is not None:
            seen.update(present_keys)
        conn.execute("INSERT OR REPLACE INTO library_meta (key, value) VALUES (?, ?)", (memo_key, memo))
        return stats

    def _reconcile_file(self, conn, row: dict[str, Any]) -> dict[str, Any]:
        """打开文件时：stat → 消失标 missing；size / mtime 变或从未算过 hash → 重算 + 外部改动补记。"""
        if row["status"] == "trashed":
            return row
        try:
            resolved = self._resolve_row(conn, row)
        except LibraryError:
            return row
        try:
            st = os.lstat(resolved.abs_path)
            if not os.path.isfile(resolved.abs_path) or os.path.islink(resolved.abs_path):
                raise FileNotFoundError(resolved.abs_path)
        except OSError:
            if row["status"] != "missing":
                self.repo.update_file(conn, int(row["id"]), status="missing", updated_at=time.time())
            return self.repo.get_file(conn, int(row["id"])) or row
        if (
            row["status"] != "present"
            or row["content_hash"] is None
            or int(row["size_bytes"] or -1) != st.st_size
            or float(row["mtime"] or 0.0) != st.st_mtime
        ):
            self._note_external_change(conn, row, resolved.abs_path, st, rel=row["rel_path"], parent=row["parent_path"], filename=row["filename"])
            return self.repo.get_file(conn, int(row["id"])) or row
        return row

    def _note_external_change(self, conn, row: dict[str, Any], abs_path: str, st: os.stat_result, *, rel: str, parent: str, filename: str) -> None:
        data = None
        try:
            fd = os.open(abs_path, os.O_RDONLY | os.O_NOFOLLOW)
            try:
                data = os.read(fd, max(0, st.st_size) + 1) if st.st_size <= READ_TOOL_MAX_BYTES else self._hash_fd(fd)
            finally:
                os.close(fd)
        except OSError:
            data = None
        new_hash = data if isinstance(data, str) else (_sha256(data) if data is not None else row["content_hash"])
        fields: dict[str, Any] = {
            "status": "present", "size_bytes": st.st_size, "mtime": st.st_mtime, "updated_at": time.time(),
            "rel_path": rel, "rel_key": P.rel_key_of(rel), "parent_path": parent, "filename": filename,
        }
        if new_hash != row["content_hash"]:
            fields["content_hash"] = new_hash
            if row["text_status"] in ("extracted", "failed"):
                fields["text_status"] = "pending"
            if (
                row["content_hash"] is not None
                and row["kind"] in TEXT_KINDS
                and isinstance(data, bytes)
                and len(data) <= TEXT_WRITE_MAX_BYTES
                and _is_utf8(data)
            ):
                self.repo.insert_history(
                    conn, file_id=int(row["id"]), old_hash=row["content_hash"], new_hash=new_hash,
                    content_snapshot=data.decode("utf-8"), changed_by="external",
                    change_note=None, created_at=time.time(),
                )
                self.repo.prune_history(conn, int(row["id"]))
        self.repo.update_file(conn, int(row["id"]), **fields)

    @staticmethod
    def _hash_fd(fd: int) -> str:
        h = hashlib.sha256()
        while True:
            chunk = os.read(fd, 1 << 20)
            if not chunk:
                break
            h.update(chunk)
        return h.hexdigest()

    # ── 内部工具 ──────────────────────────────────────────────────────────────

    def _require_file(self, conn, file_id: int) -> dict[str, Any]:
        row = self.repo.get_file(conn, int(file_id))
        if row is None:
            raise LibraryError("E_NOT_FOUND", f"file {file_id} not found")
        return row

    def _register(
        self,
        conn,
        resolved: ResolvedPath,
        existing: Optional[dict[str, Any]],
        *,
        content: bytes,
        source: str,
        source_ref: Optional[str],
        created_by: str,
    ) -> int:
        st = os.stat(resolved.abs_path)
        kind = kind_for_filename(resolved.filename)
        now = time.time()
        fields = dict(
            rel_path=resolved.rel_path, rel_key=resolved.rel_key, parent_path=resolved.parent_path, filename=resolved.filename,
            kind=kind, size_bytes=st.st_size, mtime=st.st_mtime, content_hash=_sha256(content), source=source,
            source_ref=source_ref, created_by=created_by, status="present", text_status=initial_text_status(kind), updated_at=now,
        )
        if existing is not None:  # missing 行在同一路径重生：复用 id（引用不悬空）
            self.repo.update_file(conn, int(existing["id"]), **fields)
            return int(existing["id"])
        return self.repo.insert_file(conn, mount_id=resolved.mount.id, created_at=now, **fields)

    def _after_write(self, conn, row: dict[str, Any], data: bytes, new_hash: str) -> None:
        st = os.stat(os.path.join(self._mount_by_id(conn, int(row["mount_id"])).abs_path, *str(row["rel_path"]).split("/")))
        fields: dict[str, Any] = {"content_hash": new_hash, "size_bytes": st.st_size, "mtime": st.st_mtime, "updated_at": time.time()}
        if row["text_status"] in ("extracted", "failed"):
            fields["text_status"] = "pending"
        self.repo.update_file(conn, int(row["id"]), **fields)

    def _record_history(self, conn, row: dict[str, Any], *, old_hash: Optional[str], content: bytes, actor: Actor, change_note: Optional[str]) -> None:
        if not _is_utf8(content):  # 有损的快照回滚时会写坏文件，宁可不记
            return
        self.repo.insert_history(
            conn, file_id=int(row["id"]), old_hash=old_hash, new_hash=_sha256(content),
            content_snapshot=content.decode("utf-8"), changed_by=actor.changed_by,
            change_note=change_note, session_id=actor.session_id, message_id=actor.message_id, created_at=time.time(),
        )
        self.repo.prune_history(conn, int(row["id"]))

    @staticmethod
    def _write_bytes(resolved: ResolvedPath, data: bytes, mode: str) -> None:
        try:
            fd = P.open_write(resolved, mode)
        except PathError as exc:
            raise LibraryError(exc.code, exc.message, hint=exc.hint) from exc
        try:
            os.write(fd, data)
        finally:
            os.close(fd)

    @staticmethod
    def _read_bytes(resolved: ResolvedPath) -> bytes:
        try:
            fd = P.open_read(resolved)
        except PathError as exc:
            raise LibraryError(exc.code, exc.message, hint=exc.hint) from exc
        try:
            chunks = []
            while True:
                chunk = os.read(fd, 1 << 20)
                if not chunk:
                    break
                chunks.append(chunk)
            return b"".join(chunks)
        finally:
            os.close(fd)

    @staticmethod
    def _file_dict(row: dict[str, Any], mount: MountRoot) -> dict[str, Any]:
        """wire 形状：``library_file`` 列名 + ``path``（虚拟）+ ``mime``；**不含** ``rel_key`` 与任何绝对路径。"""
        return {
            "id": int(row["id"]),
            "mount_id": int(row["mount_id"]),
            "path": P.join_virtual(mount, str(row["rel_path"])),
            "rel_path": row["rel_path"],
            "parent_path": P.join_virtual(mount, str(row["parent_path"])),
            "filename": row["filename"],
            "kind": row["kind"],
            "mime": _mime(str(row["filename"])),
            "size_bytes": row["size_bytes"],
            "mtime": row["mtime"],
            "content_hash": row["content_hash"],
            "source": row["source"],
            "source_ref": row["source_ref"],
            "created_by": row["created_by"],
            "status": row["status"],
            "text_status": row["text_status"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }
