"""造数后起隔离后端。只起 HTTP 接口，不起同步、定时发送和 Teams 发送队列。"""

from __future__ import annotations

from env import API_PORT, isolate, start_clock

root = isolate()

import sys  # noqa: E402

from loguru import logger  # noqa: E402

logger.remove()
logger.add(sys.stderr, level="WARNING")

from seed import seed  # noqa: E402

seed(root)
start_clock()

import uvicorn  # noqa: E402

uvicorn.run("src.api.app:app", host="127.0.0.1", port=API_PORT, log_config=None)
