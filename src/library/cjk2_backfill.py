"""给资料库里还没进双字索引的文件补索引：升级前的存量文件，以及旧版本应用写入的文件。

补完之前两字中文检索退回 LIKE，结果相同，只是慢（见 ``src/search/sources.py``）。
"""

from __future__ import annotations

import os
import threading
from typing import Optional

from loguru import logger

from src.library.db import LibraryDb, resolve_library_db_path
from src.library.repository import LibraryRepository

#: 一批一个写事务。单个文件的文本最多 26 万字，批太大会让上传和改名等锁。
_BATCH_FILES = 20
_YIELD_SECONDS = 0.05


def backfill_once(db_path: str, *, stop: Optional[threading.Event] = None) -> int:
    """补到没有剩余或收到停止信号为止，返回补上的文件数。中断后下次接着补。"""
    stop = stop or threading.Event()
    repo = LibraryRepository(LibraryDb(db_path))
    total = 0
    while not stop.is_set() and (done := repo.index_pending_cjk2(limit=_BATCH_FILES)):
        total += done
        stop.wait(_YIELD_SECONDS)
    return total


def start_background_thread(sync_store_db_path: str, *, stop: threading.Event) -> None:
    db_path = resolve_library_db_path(sync_store_db_path)
    if not os.path.isfile(db_path):
        return

    def run() -> None:
        try:
            if total := backfill_once(db_path, stop=stop):
                logger.info(f"[library] indexed two-character Chinese terms for {total} files")
        except Exception as exc:  # noqa: BLE001 — 没补完时检索退回 LIKE
            logger.warning(f"[library] two-character index backfill failed: {exc}")

    threading.Thread(target=run, name="library-cjk2-backfill", daemon=True).start()
