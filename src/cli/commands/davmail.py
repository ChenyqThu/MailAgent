"""mailagent davmail — 内置托管 / 首次授权 CLI 子命令组。

复用 ``src.mail.davmail_reauth`` 的全部 OAuth 参数读取、换票、token.dat AES-CBC
写入与 IMAP LOGIN 验证逻辑，避免在 Electron/TS 侧重抄一遍。

典型调用（Electron main 经 cli_runner env 注入临时或托管配置）：
  mailagent -o json davmail auth-start
  echo "<callback>" | mailagent -o json davmail auth-complete

🔴 安全契约：
- 回调 URL 与授权码只通过 stdin 传入，**不**作为 CLI 参数（避开 `ps` 进程表泄漏）。
- 永不在日志 / 输出 / 异常文案里打印授权码、refresh token 或 cipher key。
"""

from __future__ import annotations

import asyncio
import secrets
import sys
import time
from pathlib import Path
from typing import TYPE_CHECKING, Any, Optional

import typer

from src.cli.exceptions import CliInvalidArgError
from src.cli.output import apply_local_output as _apply_local_output
from src.cli.output import emit, emit_cli_error
from src.mail import davmail_reauth
from src.mail.davmail_reauth import ReauthError

if TYPE_CHECKING:
    from src.cli.context import CliContext

SESSION_TTL_SECS = 600

app = typer.Typer(
    name="davmail",
    help="DavMail 内置授权: auth-start / auth-complete",
    no_args_is_help=True,
)


def _ensure_davmail_backend(cli: "CliContext") -> None:
    backend = (getattr(cli.cli_config, "mailagent_backend", "") or "").lower()
    if backend != "davmail":
        raise emit_cli_error(
            cli,
            CliInvalidArgError(
                f"当前邮件后端不是 davmail (MAILAGENT_BACKEND={backend!r})",
                hint="请先切换为 davmail 或通过 env 注入 MAILAGENT_BACKEND=davmail",
            ),
        )


@app.command("auth-start")
def auth_start(
    ctx: typer.Context,
    output: Optional[str] = typer.Option(None, "-o", "--output"),
) -> None:
    """读取当前 DavMail OAuth 配置并生成授权链接。"""
    cli: "CliContext" = ctx.obj
    _apply_local_output(ctx, output)
    _ensure_davmail_backend(cli)

    try:
        settings = davmail_reauth.load_oauth_settings(cli.cli_config)
    except ReauthError as err:
        raise emit_cli_error(
            cli,
            CliInvalidArgError(err.message, hint=f"stage={err.stage} code={err.code}"),
        )

    now = time.time()
    data = {
        "session_id": secrets.token_urlsafe(16),
        "authorize_url": davmail_reauth.build_authorize_url(settings),
        "expires_at": int(now + SESSION_TTL_SECS),
        "is_graph": settings.is_graph,
        "enable_oidc": settings.enable_oidc,
    }
    if cli.output.lower() == "text":
        print(f"authorize_url: {data['authorize_url']}")
        print(f"expires_at:    {data['expires_at']}")
    else:
        emit(cli, data)


@app.command("auth-complete")
def auth_complete(
    ctx: typer.Context,
    output: Optional[str] = typer.Option(None, "-o", "--output"),
) -> None:
    """从 stdin 读取回调 URL/授权码，换取 token 并写入 token.dat，随后 IMAP LOGIN 验证。"""
    cli: "CliContext" = ctx.obj
    _apply_local_output(ctx, output)
    _ensure_davmail_backend(cli)

    callback = sys.stdin.read()
    try:
        settings = davmail_reauth.load_oauth_settings(cli.cli_config)
    except ReauthError as err:
        data = {
            "ok": False,
            "stage": err.stage,
            "code": err.code,
            "message": err.message,
        }
        if cli.output.lower() == "text":
            print(f"[{err.stage}:{err.code}] {err.message}")
        else:
            emit(cli, data)
        return

    store: Any = None
    db_path = Path(cli.cli_config.sync_store_db_path)
    if db_path.exists():
        from src.mail.sync_store import SyncStore

        store = SyncStore(str(db_path))

    result = asyncio.run(
        davmail_reauth.complete_reauth(
            cli.cli_config,
            settings,
            callback,
            sync_store=store,
        )
    )
    data = {
        "ok": result.ok,
        "stage": result.stage,
        "code": result.code,
        "message": result.message,
    }
    if cli.output.lower() == "text":
        print(f"[{result.stage}:{result.code}] {result.message}")
    else:
        emit(cli, data)
