"""隔离环境：清空继承的环境变量、固定时钟、断言所有路径都在临时目录下。

必须在任何 ``src`` 模块之前导入并调用 :func:`isolate`。
"""

from __future__ import annotations

import datetime as _dt
import itertools
import os
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

WORKTREE = Path(__file__).resolve().parents[4]
_DEFAULT_PORT = 47871
API_PORT = int(os.environ.get("UIB_PORT", _DEFAULT_PORT))
# 换端口时目录一起换，两个工作树同时跑才不会互相清掉数据。
ROOT = Path("/tmp/mailagent-ui-baseline" + (f"-{API_PORT}" if API_PORT != _DEFAULT_PORT else "")).resolve()

# API_PORT + 1 是网页。下面这些端口只用来指向「没人监听」的地方，启动时逐个确认。
SSE_PORT = API_PORT + 2
GATEWAY_PORT = API_PORT + 3
TEAMS_PORT = API_PORT + 4
DAVMAIL_IMAP_PORT = API_PORT + 5
DAVMAIL_SMTP_PORT = API_PORT + 6
DAVMAIL_CALDAV_PORT = API_PORT + 7
DEAD_PORTS = (SSE_PORT, GATEWAY_PORT, TEAMS_PORT, DAVMAIL_IMAP_PORT, DAVMAIL_SMTP_PORT, DAVMAIL_CALDAV_PORT)

# 2026-03-18（周三）10:30 America/Los_Angeles。页面时钟（lib/constants.ts）用同一时刻。
TIMEZONE = "America/Los_Angeles"
NOW = 1773855000.0
_real_time = time.time

_ENV_FILE = f"""USER_EMAIL=me@example.com
MAILAGENT_BACKEND=davmail
TEAMS_ENABLED=true
TEAMS_BRIDGE_PORT={TEAMS_PORT}
DAVMAIL_IMAP_PORT={DAVMAIL_IMAP_PORT}
DAVMAIL_SMTP_PORT={DAVMAIL_SMTP_PORT}
DAVMAIL_CALDAV_PORT={DAVMAIL_CALDAV_PORT}
SYNC_MAILBOXES=收件箱,发件箱
SYNC_FOLDERS=["Projects","Receipts"]
LLM_API_KEY=fake-key-for-ui-baseline
"""


def _listening(port: int) -> bool:
    with socket.socket() as sock:
        sock.settimeout(0.3)
        return sock.connect_ex(("127.0.0.1", port)) == 0


_offset: float | None = None


def _fix_clock() -> None:
    """把进程时钟固定在 NOW：每读一次只前进 1 微秒，造数写下的时间与机器快慢无关。"""
    real_time = time.time
    ticks = itertools.count()

    def now() -> float:
        return NOW + next(ticks) * 1e-6 if _offset is None else real_time() + _offset

    time.time = now
    time.time_ns = lambda: int(now() * 1e9)

    real_datetime, real_date = _dt.datetime, _dt.date

    class _DatetimeMeta(type):
        def __instancecheck__(cls, obj: object) -> bool:
            return isinstance(obj, real_datetime)

    class _DateMeta(type):
        def __instancecheck__(cls, obj: object) -> bool:
            return isinstance(obj, real_date)

    class FixedDatetime(real_datetime, metaclass=_DatetimeMeta):
        @classmethod
        def now(cls, tz=None):
            return real_datetime.fromtimestamp(time.time(), tz)

        @classmethod
        def utcnow(cls):
            return real_datetime.fromtimestamp(time.time(), _dt.timezone.utc).replace(tzinfo=None)

        @classmethod
        def today(cls):
            return cls.now()

    class FixedDate(real_date, metaclass=_DateMeta):
        @classmethod
        def today(cls):
            return real_date.fromtimestamp(time.time())

    _dt.datetime = FixedDatetime
    _dt.date = FixedDate


def start_clock() -> None:
    """造数完成后让时钟从 NOW 之后照常走。"""
    global _offset
    _offset = NOW + 1 - _real_time()


# 这些系统工具会动到真实的钥匙串、应用和系统服务，换掉 HOME 也隔不开（钥匙串还会弹窗）。
_BLOCKED_TOOLS = {"security", "osascript", "open", "launchctl"}


def _block_system_tools() -> None:
    """让进程起不了 ``_BLOCKED_TOOLS``：按「命令不存在」处理，产品代码会走各自的退路。"""
    real_init = subprocess.Popen.__init__

    def guarded(self, args, *rest, **kwargs):
        head = args if isinstance(args, (str, bytes, os.PathLike)) else args[0]
        name = os.path.basename(os.fsdecode(head).split()[0])
        if name in _BLOCKED_TOOLS:
            raise FileNotFoundError(f"[ui-baseline] 隔离环境不调用 {name}")
        real_init(self, args, *rest, **kwargs)

    subprocess.Popen.__init__ = guarded


def isolate() -> Path:
    """建一个全新的数据根并把进程环境指过去，返回数据根。"""
    for port in (API_PORT, *DEAD_PORTS):
        if _listening(port):
            sys.exit(f"[ui-baseline] 端口 {port} 已有进程在监听，停止。")

    shutil.rmtree(ROOT, ignore_errors=True)
    (ROOT / "home").mkdir(parents=True)
    (ROOT / "data").mkdir()
    (ROOT / "frontend").mkdir()
    env_file = ROOT / ".env"
    env_file.write_text(_ENV_FILE, encoding="utf-8")

    path = os.environ.get("PATH", "/usr/bin:/bin")
    os.environ.clear()
    os.environ.update(
        PATH=path,
        HOME=str(ROOT / "home"),
        LANG="en_US.UTF-8",
        TZ=TIMEZONE,
        MAILAGENT_DATA_ROOT=str(ROOT),
        MAILAGENT_ENV_FILE=str(env_file),
        MAILAGENT_API_PORT=str(API_PORT),
        MAILAGENT_API_HOST="127.0.0.1",
        SSE_LOCAL_PORT=str(SSE_PORT),
        MAILAGENT_AI_GATEWAY_PORT=str(GATEWAY_PORT),
        MAILAGENT_API_AUTH_DISABLED="true",
        MAILAGENT_API_DEV="true",
        # 后端任何外连都会撞到没人监听的代理上。
        HTTP_PROXY="http://127.0.0.1:1",
        HTTPS_PROXY="http://127.0.0.1:1",
        NO_PROXY="127.0.0.1,localhost",
    )
    time.tzset()
    os.chdir(ROOT)
    _fix_clock()
    _block_system_tools()

    sys.path.insert(0, str(WORKTREE))
    import src

    print(f"[ui-baseline] src = {src.__file__}", flush=True)
    if not Path(src.__file__).resolve().is_relative_to(WORKTREE):
        sys.exit("[ui-baseline] 导入的 src 不在本工作树，停止。")

    from src.config import config

    db_path = Path(config.sync_store_db_path).resolve()
    print(f"[ui-baseline] db = {db_path}", flush=True)
    if not db_path.is_relative_to(ROOT):
        sys.exit("[ui-baseline] 数据库路径不在临时目录下，停止。")
    return ROOT
