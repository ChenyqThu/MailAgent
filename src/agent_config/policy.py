"""exec / file / web 策略白名单评估器 —— **业务权威在 Python**（ADR-001 §6 D4）。

gateway（W1b）的 ``needsApproval`` 在决定「免卡直接执行」前，经 ``/api/agent/policy/evaluate``
调本模块的 :func:`evaluate`。返回 ``auto_allow`` 才免卡；任何解析/评估异常、无匹配、context_mode
不符一律 ``ask``（弹审批卡）—— **fail-closed**，绝不因一条坏规则或异常放行。

结构化匹配（红线⑤，非字符串前缀）：
  - **exec**：argv[0] realpath 解析后**等值**比对 + argv 逐位模板（``pin`` 字面等值 / ``any``
    单参通配，**长度必须相等、无跨位/前缀通配**）+ 可选 cwd 落在 ``cwd_scope`` realpath 前缀内。
  - **file_read / file_write**：目标 path realpath 后落在 ``realpath_prefix`` 规范化前缀内
    （含边界分隔符，``/foo`` 不匹配 ``/foobar``）。
  - **web**：scheme+host+port 三元组等值（端口按 scheme 默认补齐再比）。

context_mode 严格等值绑定（红线①）由 store.candidate_policy_rules 保证：manual_chat 规则永不进
untrusted_trigger 查询候选集。危险 argv0（解释器/shell/包管理器/runner）的宽 ``{any}`` 规则本模块
**不入库拒**（owner 手动放宽是 ADR 允许的），但 :func:`rule_is_dangerously_wide` 供 API 打
``dangerous`` 标志 → W1b UI 红色不可沙箱警告。

S5 per-agent（ADR-004）：:func:`evaluate` 扩 ``agent_id`` 双键 —— ``None`` = manual 现状路径
（候选仍 ``agent_id IS NULL``，逐字节等价）；有值 = headless per-agent 候选（``agent_id = ?``
严格等值，与全局规则双向物理隔离）。新 capability ``domain_write``（matcher ``{v:1, tool}``
工具名 pin）；headless exec 规则只认 installed-skill pinned-entrypoint 形状
（:func:`headless_exec_rule_problem`，建规 400 / evaluate 侧 skip 双防线），尾位词汇扩展受约束
参数位（enum / pattern / path_within），raw ``{any}`` 对 headless 拒 —— manual/全局规则词汇零改动。
"""

from __future__ import annotations

import os
import re
import shutil
import urllib.parse
from typing import TYPE_CHECKING, Annotated, Any, Callable, Collection, Literal, Optional, Union

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

# 零依赖叶子（只 stdlib typing）—— 上限与顶层 slug 都从这里引，不手抄数值 / 字符串。
from src.library.constants import AGENT_DOCS_SLUG, TEXT_WRITE_MAX_BYTES
from src.skills.secret_names import FIXED_EXEC_PATH

# 受约束参数位的 regex 自身长度上限（owner 配置侧 ReDoS 纪律，镜像 trigger.MAX_PATTERN_LEN）。
_ARG_REGEX_MAX_LEN = 256
# pattern 位缺省实参长度上限（先长度检查再 regex，防超长输入；ADR-004 §4.3 隐式约束）。
_ARG_DEFAULT_MAX_LEN = 256

if TYPE_CHECKING:
    from src.agent_config.store import AgentConfigStore

# 支持的能力面 + 上下文三态（ADR-001 §3 D1；ADR-004 §3.2 扩 domain_write —— per-agent headless
# 免卡用，manual 面的 domain_write 工具不走 policyEvaluate，全局规则建不出该 capability）。
CAPABILITIES: tuple[str, ...] = ("exec", "file_read", "file_write", "web", "domain_write", "computer_use")
CONTEXT_MODES: tuple[str, ...] = ("manual_chat", "untrusted_trigger", "cron_headless")

# 危险 argv0 basename（realpath 解析后按 basename 判定）——解释器 / shell / 包管理器 / 可扩展
# runner：允许某位 {any} 或子命令 ≈ 任意代码执行（ADR-001 §6，codex P1-3；W1a-fix P2-1 补 macOS 项）。
DANGEROUS_ARGV0_BASENAMES: frozenset = frozenset(
    {
        # shell / 解释器
        "bash", "sh", "zsh", "dash", "ksh", "csh", "tcsh", "fish",
        "python", "python3", "node", "deno", "bun", "ruby", "perl", "php", "osascript",
        "tclsh", "expect", "lua", "Rscript",
        # 包管理器 / 构建 / 通用 runner
        "npm", "npx", "pnpm", "yarn", "pip", "pip3", "uv",
        "git", "make", "cmake", "env", "xargs", "find", "awk", "sed", "sudo",
        # macOS / *nix 脚枪：任意 .app 启动（open）· 网络+可执行（ssh/scp/sftp/nc/ncat/socat）·
        # 编辑器 :!cmd 逃逸（vim/vi/view/nano/emacs）· 归档 --to-command（tar）· DB .shell/.load
        # （sqlite3）· 调试器 attach+执行（gdb/lldb/dtrace）。
        "open", "ssh", "scp", "sftp", "nc", "ncat", "socat",
        "vim", "vi", "view", "nano", "emacs",
        "tar", "sqlite3", "gdb", "lldb", "dtrace",
    }
)
# 版本化解释器（python3.11 / python3.12…）也算危险。
_PYTHON_VERSIONED = re.compile(r"^python3\.\d+$")


# ---------------------------------------------------------------------------
# matcher 数据模型（pydantic，带 "v":1 版本位；未知 v / extra 字段 → 拒）
# ---------------------------------------------------------------------------


# ── 受约束参数位三形（ADR-004 §4.3（二），headless per-agent exec 规则的尾位词汇；对 manual
# 规则同样可解析/可匹配 —— 单消费方 parse_matcher 同批升级，比 {any} 恒更窄，无并行旧解析器）──


class EnumArgConstraint(BaseModel):
    """白名单枚举位：实参必须恰在 ``values`` 内（显式列出的值豁免前导 ``-`` 拒绝）。"""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["enum"]
    values: list[str]

    @field_validator("values")
    @classmethod
    def _nonempty(cls, v: list[str]) -> list[str]:
        if not v or not all(isinstance(x, str) and x for x in v):
            raise ValueError("enum 'values' must be a non-empty list of non-empty strings")
        return v


class PatternArgConstraint(BaseModel):
    """锚定 fullmatch 位：先长度检查（``max_len``，缺省 256）再 ``re.fullmatch``；regex 自身
    ≤256 且保存时编译（ReDoS 纪律 —— pattern 是 owner 配置，攻击者只控输入）。"""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["pattern"]
    regex: str
    max_len: int = Field(default=_ARG_DEFAULT_MAX_LEN, ge=1)

    @field_validator("regex")
    @classmethod
    def _compilable(cls, v: str) -> str:
        if not v or len(v) > _ARG_REGEX_MAX_LEN:
            raise ValueError(f"pattern regex must be 1..{_ARG_REGEX_MAX_LEN} chars")
        try:
            re.compile(v)
        except re.error as e:
            raise ValueError(f"pattern regex does not compile: {e}") from e
        return v


class PathWithinArgConstraint(BaseModel):
    """realpath 前缀位：实参按动作 cwd 解析 realpath 后须落在 ``prefix`` 内（复用 _within_prefix）。"""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["path_within"]
    prefix: str

    @field_validator("prefix")
    @classmethod
    def _abs_prefix(cls, v: str) -> str:
        if not v or not os.path.isabs(v):
            raise ValueError("path_within 'prefix' must be a non-empty absolute path")
        return v


ExecArgConstraint = Annotated[
    Union[EnumArgConstraint, PatternArgConstraint, PathWithinArgConstraint],
    Field(discriminator="kind"),
]


class ExecArgvItem(BaseModel):
    """exec argv 模板的单个位：恰好一个 ``pin``（字面等值）/ ``any``（单参通配，须为 true）/
    ``arg``（受约束位，ADR-004 §4.3 —— enum / pattern / path_within 判别式）。"""

    model_config = ConfigDict(extra="forbid")

    pin: Optional[str] = None
    any: Optional[bool] = None
    arg: Optional[ExecArgConstraint] = None

    @model_validator(mode="after")
    def _exactly_one(self) -> "ExecArgvItem":
        present = sum(1 for v in (self.pin, self.any, self.arg) if v is not None)
        if present != 1:
            raise ValueError("argv_template item must have exactly one of {pin, any, arg}")
        if self.any is not None and self.any is not True:
            raise ValueError("argv_template 'any' must be true (no negative wildcard)")
        return self


class ExecMatcher(BaseModel):
    model_config = ConfigDict(extra="forbid")

    v: int
    argv0_realpath: str
    argv_template: list[ExecArgvItem] = []
    cwd_scope: Optional[str] = None

    @field_validator("v")
    @classmethod
    def _v1(cls, v: int) -> int:
        if v != 1:
            raise ValueError(f"unknown matcher version: {v}")
        return v

    @field_validator("argv0_realpath")
    @classmethod
    def _abs_argv0(cls, v: str) -> str:
        if not v or not os.path.isabs(v):
            raise ValueError("argv0_realpath must be a non-empty absolute path")
        return v

    @field_validator("cwd_scope")
    @classmethod
    def _abs_cwd(cls, v: Optional[str]) -> Optional[str]:
        if v is not None and (not v or not os.path.isabs(v)):
            raise ValueError("cwd_scope must be a non-empty absolute path")
        return v


class FileMatcher(BaseModel):
    model_config = ConfigDict(extra="forbid")

    v: int
    realpath_prefix: str

    @field_validator("v")
    @classmethod
    def _v1(cls, v: int) -> int:
        if v != 1:
            raise ValueError(f"unknown matcher version: {v}")
        return v

    @field_validator("realpath_prefix")
    @classmethod
    def _abs_prefix(cls, v: str) -> str:
        if not v or not os.path.isabs(v):
            raise ValueError("realpath_prefix must be a non-empty absolute path")
        return v


class WebMatcher(BaseModel):
    model_config = ConfigDict(extra="forbid")

    v: int
    origin: str

    @field_validator("v")
    @classmethod
    def _v1(cls, v: int) -> int:
        if v != 1:
            raise ValueError(f"unknown matcher version: {v}")
        return v

    @field_validator("origin")
    @classmethod
    def _valid_origin(cls, v: str) -> str:
        if _normalize_origin(v) is None:
            raise ValueError("origin must be http(s)://host[:port]")
        return v


class DomainWriteMatcher(BaseModel):
    """domain_write 免卡规则（ADR-004 §3.2）：V1 只 pin 工具名（``{v:1, tool}``）。字段级约束
    留给将来某案例真需要时升 v:2（先复制两次再抽象）。"""

    model_config = ConfigDict(extra="forbid")

    v: int
    tool: str

    @field_validator("v")
    @classmethod
    def _v1(cls, v: int) -> int:
        if v != 1:
            raise ValueError(f"unknown matcher version: {v}")
        return v

    @field_validator("tool")
    @classmethod
    def _nonempty_tool(cls, v: str) -> str:
        if not v or not v.strip():
            raise ValueError("tool must be a non-empty tool name")
        return v


_CU_WILDCARDS = frozenset({"*", "*.*", "all", "any"})

_CU_APP_ALIAS_GROUPS: tuple[frozenset[str], ...] = (
    frozenset({"com.google.chrome", "google chrome", "chrome"}),
    frozenset({"com.google.chrome.canary", "google chrome canary"}),
    frozenset({"com.microsoft.edgemac", "microsoft edge", "msedge", "edge"}),
    frozenset({"company.thebrowser.browser", "arc"}),
    frozenset({"com.brave.browser", "brave browser", "brave"}),
    frozenset({"com.apple.safari", "safari"}),
    frozenset({"org.mozilla.firefox", "firefox"}),
    frozenset({"com.microsoft.teams2", "com.microsoft.teams", "microsoft teams", "teams"}),
    frozenset({"com.tinyspeck.slackmacgap", "slack"}),
    frozenset({"notion.id", "notion"}),
    frozenset({"com.electron.lark", "com.bytedance.lark", "feishu", "lark", "飞书"}),
    frozenset({"com.tencent.xinwechat", "wechat", "微信"}),
    frozenset({"com.alibaba.dingtalkmac", "dingtalk", "钉钉"}),
    frozenset({"us.zoom.xos", "zoom.us", "zoom"}),
    frozenset({"com.apple.finder", "finder", "访达"}),
    frozenset({"com.apple.notes", "notes", "备忘录"}),
    frozenset({"com.apple.preview", "preview", "预览"}),
    frozenset({"com.apple.textedit", "textedit", "文本编辑"}),
    frozenset({"com.apple.ical", "calendar", "日历"}),
    frozenset({"com.microsoft.outlook", "microsoft outlook", "outlook"}),
    frozenset({"com.microsoft.word", "microsoft word"}),
    frozenset({"com.microsoft.excel", "microsoft excel"}),
    frozenset({"com.microsoft.powerpoint", "microsoft powerpoint"}),
    frozenset({"com.microsoft.vscode", "visual studio code", "vscode"}),
)

_CU_APP_ALIAS_INDEX: dict[str, frozenset[str]] = {
    alias: group for group in _CU_APP_ALIAS_GROUPS for alias in group
}


def _cu_app_key(raw: str) -> str:
    s = raw.strip().lower()
    if ("/" in s or "\\" in s) and (s.endswith(".app") or s.endswith(".exe")):
        s = s.replace("\\", "/").rstrip("/").rsplit("/", 1)[-1]
    if s.endswith(".app"):
        s = s[:-4]
    elif s.endswith(".exe"):
        s = s[:-4]
    return s.strip()


def _expand_cu_app_aliases(apps: list[str]) -> set[str]:
    expanded: set[str] = set()
    for a in apps:
        key = _cu_app_key(a)
        if not key:
            continue
        expanded.add(key)
        group = _CU_APP_ALIAS_INDEX.get(key)
        if group:
            expanded.update(group)
    return expanded


def _normalize_cu_domain(raw: Any) -> Optional[str]:
    if not isinstance(raw, str):
        return None
    s = raw.strip().lower().strip(".")
    if not s or s in _CU_WILDCARDS or "*" in s:
        return None
    if "://" in s:
        parsed = urllib.parse.urlsplit(s)
        host = (parsed.hostname or "").lower().rstrip(".")
        return host or None
    if "/" in s:
        s = s.split("/", 1)[0]
    if ":" in s:
        s = s.split(":", 1)[0]
    s = s.lstrip(".")
    if not s or s in _CU_WILDCARDS or "*" in s:
        return None
    return s


def _normalize_cu_app(raw: Any) -> Optional[str]:
    if not isinstance(raw, str):
        return None
    s = raw.strip()
    lower = s.lower()
    if not s or lower in _CU_WILDCARDS or "*" in s:
        return None
    return s


class ComputerUseMatcher(BaseModel):
    """computer_use_run 域/应用范围白名单：严格要求非空具体 allowed_apps/allowed_domains 且 stop_before_submit=True。"""

    model_config = ConfigDict(extra="forbid")

    v: int
    allowed_apps: list[str] = Field(default_factory=list)
    allowed_domains: list[str] = Field(default_factory=list)
    stop_before_submit: Literal[True] = True

    @field_validator("v")
    @classmethod
    def _v1(cls, v: int) -> int:
        if v != 1:
            raise ValueError(f"unknown matcher version: {v}")
        return v

    @model_validator(mode="after")
    def _bounded_scope(self) -> "ComputerUseMatcher":
        norm_apps: list[str] = []
        seen_apps: set[str] = set()
        for raw_app in self.allowed_apps:
            norm = _normalize_cu_app(raw_app)
            if norm is None:
                raise ValueError(f"invalid allowed_apps entry: {raw_app!r}")
            key = norm.lower().removesuffix(".app")
            if key not in seen_apps:
                seen_apps.add(key)
                norm_apps.append(norm)

        norm_domains: list[str] = []
        seen_domains: set[str] = set()
        for raw_domain in self.allowed_domains:
            norm = _normalize_cu_domain(raw_domain)
            if norm is None:
                raise ValueError(f"invalid allowed_domains entry: {raw_domain!r}")
            if norm not in seen_domains:
                seen_domains.add(norm)
                norm_domains.append(norm)

        if not norm_apps and not norm_domains:
            raise ValueError("computer_use matcher requires non-empty allowed_apps or allowed_domains")

        self.allowed_apps = norm_apps
        self.allowed_domains = norm_domains
        return self


def parse_matcher(capability: str, matcher_dict: dict[str, Any]) -> BaseModel:
    """按 capability 把 matcher dict 解析成 typed 模型（非法 → pydantic ValidationError / ValueError）。

    API create 端点用它做入库前校验（非法 422）；:func:`evaluate` 逐规则用它，解析失败即跳过该规则。
    """
    if capability == "exec":
        return ExecMatcher.model_validate(matcher_dict)
    if capability in ("file_read", "file_write"):
        return FileMatcher.model_validate(matcher_dict)
    if capability == "web":
        return WebMatcher.model_validate(matcher_dict)
    if capability == "domain_write":
        return DomainWriteMatcher.model_validate(matcher_dict)
    if capability == "computer_use":
        return ComputerUseMatcher.model_validate(matcher_dict)
    raise ValueError(f"unknown capability: {capability}")


# ---------------------------------------------------------------------------
# 匹配（纯函数）
# ---------------------------------------------------------------------------


def _within_prefix(path: str, prefix: str) -> bool:
    """path 落在 prefix 规范化前缀内（相等或以 ``prefix + sep`` 开头，防 /foo 匹配 /foobar）。"""
    path = os.path.normpath(path)
    prefix = os.path.normpath(prefix)
    return path == prefix or path.startswith(prefix + os.sep)


def _normalize_origin(origin: str) -> Optional[str]:
    """canonical origin（ADR-004 rev3.1 D-fix-4 —— **四个消费处的唯一权威实现**：①规则存储校验
    ②策略匹配 ``_match_web`` 双侧归一 ③``web.py`` redirect 逐跳检查 ④TS/Settings 预览经服务端
    回显）：把 origin / 完整 URL 归一成 ``scheme://host:port``。

    规格：scheme ∈ {http,https} 小写；host 小写 + 去尾点 + IDNA/punycode ASCII 编码
    （``bücher.example`` ≡ ``xn--bcher-kva.example``；纯 ASCII host 原样，与 httpx 编码行为
    对齐）；端口恒显式（缺省按 scheme 补 80/443）；path/query/fragment 丢弃；含 userinfo
    （``user:pass@host``）→ None（拒，与 ``ssrf.validate_url`` 同向）；非 http(s)/缺 host/
    IDNA 编码失败 → None（fail-closed：规则不命中、redirect 中止）。
    """
    if not isinstance(origin, str) or not origin:
        return None
    parsed = urllib.parse.urlsplit(origin if "//" in origin else "//" + origin)
    if parsed.username is not None or parsed.password is not None:
        return None
    scheme = (parsed.scheme or "").lower()
    host = (parsed.hostname or "").lower().rstrip(".")
    if scheme not in ("http", "https") or not host:
        return None
    if not host.isascii():
        try:
            import idna  # httpx 既有依赖（IDNA 2008，与 fetch 侧 httpx.URL 同源编码）

            host = idna.encode(host).decode("ascii")
        except Exception:  # noqa: BLE001 — 不可 IDNA 编码的 host 无法归一 → None（fail-closed）
            return None
    try:
        port = parsed.port
    except ValueError:
        return None
    if port is None:
        port = 443 if scheme == "https" else 80
    return f"{scheme}://{host}:{port}"


def _resolve_argv0(argv0: str, cwd: Optional[str]) -> str:
    """把 argv[0] 解析成 realpath（对齐白名单里存的 argv0_realpath）。

    含分隔符 → 按 cwd/绝对解析后 realpath；裸命令名 → 经**固定 exec PATH** which 查（与子进程实际
    spawn 的 PATH 一致），查不到回退直接 realpath（多半不匹配任何规则 = fail-closed 弹卡）。
    """
    if os.sep in argv0 or (os.altsep and os.altsep in argv0):
        base = argv0 if os.path.isabs(argv0) else os.path.join(cwd or os.getcwd(), argv0)
        return os.path.realpath(base)
    found = shutil.which(argv0, path=FIXED_EXEC_PATH)
    return os.path.realpath(found) if found else os.path.realpath(argv0)


def _match_arg_constraint(
    constraint: Any, value: str, cwd: Optional[str]
) -> bool:
    """受约束位实参匹配（ADR-004 §4.3（二））。通用隐式约束：拒前导 ``-`` 实参（防 flag 注入；
    enum 显式列出的值除外）；pattern 先长度检查再锚定 fullmatch；path_within 按动作 cwd 解析
    realpath 落 ``prefix`` 内（相对实参无 cwd 可解析 → 不匹配，fail-closed）。"""
    if isinstance(constraint, EnumArgConstraint):
        return value in constraint.values
    if not value or value.startswith("-"):
        return False
    if isinstance(constraint, PatternArgConstraint):
        if len(value) > constraint.max_len:
            return False
        try:
            return re.fullmatch(constraint.regex, value) is not None
        except re.error:
            return False
    if isinstance(constraint, PathWithinArgConstraint):
        cand = value if os.path.isabs(value) else (os.path.join(cwd, value) if cwd else None)
        if cand is None:
            return False
        try:
            rp = os.path.realpath(cand)
        except (OSError, ValueError):
            return False
        return _within_prefix(rp, os.path.realpath(constraint.prefix))
    return False


def _match_exec(matcher: ExecMatcher, action: dict[str, Any]) -> bool:
    argv = action.get("argv")
    if not isinstance(argv, list) or not argv or not all(isinstance(a, str) for a in argv):
        return False
    cwd = action.get("cwd")
    if cwd is not None and not isinstance(cwd, str):
        return False
    if _resolve_argv0(argv[0], cwd) != matcher.argv0_realpath:
        return False
    rest = argv[1:]
    if len(rest) != len(matcher.argv_template):  # 长度必须相等，无跨位通配
        return False
    for item, arg in zip(matcher.argv_template, rest):
        if item.pin is not None and item.pin != arg:
            return False
        if item.arg is not None and not _match_arg_constraint(item.arg, arg, cwd):
            return False
        # item.any is True → 该位任意单参通过
    if matcher.cwd_scope is not None:
        if not isinstance(cwd, str) or not cwd:
            return False  # 规则要求 cwd 落域，但动作未给 cwd → 不匹配（fail-closed）
        if not _within_prefix(os.path.realpath(cwd), os.path.realpath(matcher.cwd_scope)):
            return False
    return True


def _match_file(matcher: FileMatcher, action: dict[str, Any]) -> bool:
    path = action.get("path")
    if not isinstance(path, str) or not path:
        return False
    return _within_prefix(os.path.realpath(path), os.path.realpath(matcher.realpath_prefix))


def _match_web(matcher: WebMatcher, action: dict[str, Any]) -> bool:
    given = action.get("origin") or action.get("url")
    if not isinstance(given, str) or not given:
        return False
    gnorm = _normalize_origin(given)
    return gnorm is not None and gnorm == _normalize_origin(matcher.origin)


def _match_domain_write(matcher: DomainWriteMatcher, action: dict[str, Any]) -> bool:
    """工具名 pin 等值（ADR-004 §3.2）：描述符照录完整 input 进审计，匹配只看 ``tool``。"""
    tool = action.get("tool")
    return isinstance(tool, str) and tool == matcher.tool


def _match_computer_use(matcher: ComputerUseMatcher, action: dict[str, Any]) -> bool:
    """computer_use_run 域/应用白名单匹配（仅限 stop_before_submit=True，拒绝空范围或越界请求）。"""
    if action.get("tool") != "computer_use_run":
        return False
    if action.get("stop_before_submit") is not True:
        return False
    raw_apps = action.get("allowed_apps")
    raw_domains = action.get("allowed_domains")
    if raw_apps is None:
        raw_apps = []
    if raw_domains is None:
        raw_domains = []
    if not isinstance(raw_apps, list) or not isinstance(raw_domains, list):
        return False
    if not raw_apps and not raw_domains:
        return False

    if raw_apps:
        if not matcher.allowed_apps:
            return False
        matcher_apps = _expand_cu_app_aliases(matcher.allowed_apps)
        for raw_app in raw_apps:
            norm = _normalize_cu_app(raw_app)
            if norm is None:
                return False
            if _cu_app_key(norm) not in matcher_apps:
                return False

    if raw_domains:
        if not matcher.allowed_domains:
            return False
        for raw_domain in raw_domains:
            host = _normalize_cu_domain(raw_domain)
            if host is None:
                return False
            if not any(host == md or host.endswith("." + md) for md in matcher.allowed_domains):
                return False

    return True


# ---------------------------------------------------------------------------
# 资料库无人值守免卡通道（design §5.3 B）—— 内建规则，不是 policy_rules 行
# ---------------------------------------------------------------------------
#
# 这是本仓唯一一条**抬高无人值守写面**的通道：headless 里 domain_write 恒弹卡 → paused_handoff
# 等人，owner 2026-09-02 拍板允许 agent 无人值守写资料库的 agent-docs/。缓解四件：路径限
# agent-docs/ + 大小上限 + 每次写留全快照可回滚 + 读侧围栏（LIBRARY_FILE）。
#
# 🔴 不变的地板（tests/agent_config/test_policy_library.py 正面钉死）：
#   * my-docs/ 与挂载根（@label/…）、投影区（mail-attachments）、.trash 在 headless 恒弹卡；
#   * library_move / library_delete 永不进本通道（改名 / 删除会断别处记着的路径字符串）；
#   * manual_chat 逐字节不受影响 —— 仍走 per-tool 档（本通道对它直接不生效）。
#
# 🔴 目标路径的判据是**服务端事实**，不是模型给的字符串：`library_write` 的 overwrite 形态只带
# `file_id`（mode 分支在工具的 run 里，不在 schema 里），模型完全可以在同一次调用里再塞一个漂亮的
# `path`。因此规则是「**入参里每一个可寻址的目标**都必须落在 agent-docs/ 下」——`file_id` 经注入的
# 反查回调取当前虚拟路径（模块边界：agent_config 不触 library.db，回调由 API 层注入，先例
# `src/library/resource_resolver.py` 给 matters 的那一个），`path` 按字面判。反查不出 / 没接回调 /
# 回调抛异常一律 ask。这样无论工具 run 里走的是哪个 mode 分支，落盘的那一处都在 agent-docs/ 内。
#
# 调用方（gateway 写工具的 policyEvaluate 缝）要给的 action descriptor：
#   {tool: 'library_append'|'library_write', size_bytes: <本次写入内容的 UTF-8 字节数>,
#    file_id?: <append 恒有 / write 的 overwrite 形态有>, path?: <write 的 create_new 形态有>}
# 缺 size_bytes / 两个目标字段都没有 → ask（未接线恒更窄）。

#: 本通道认的工具名（只追加与写，**不含** move / delete）。
LIBRARY_UNATTENDED_WRITE_TOOLS: frozenset = frozenset({"library_append", "library_write"})
#: 只在这两个无人值守 context mode 生效（manual_chat 不在内）。
LIBRARY_UNATTENDED_MODES: frozenset = frozenset({"cron_headless", "untrusted_trigger"})
#: 单次写入字节上限 —— 与服务端写面同一个常量，不手抄数值。
LIBRARY_UNATTENDED_MAX_BYTES: int = TEXT_WRITE_MAX_BYTES

#: ``file_id`` → 该文件当前的虚拟路径（``<根 slug>/<相对路径>``）；行不存在 / 非 present → None。
LibraryPathResolver = Callable[[int], Optional[str]]


def _library_path_under_agent_docs(path: Any) -> bool:
    """虚拟路径是否指向 ``agent-docs/`` 下的**一个文件**（根目录本身不算）。

    只认逐字的 ``agent-docs`` 首段（大小写敏感 —— 库根在 APFS 上大小写不敏感，收窄一侧总是安全的），
    拒绝绝对路径 / NUL / 含 ``..`` 段的路径；``.`` 段与重复分隔符折叠。挂载根（``@label/…``）与其余
    顶层 slug 因首段不等而天然落在外面。
    """
    if not isinstance(path, str):
        return False
    p = path.strip()
    if not p or "\x00" in p or p.startswith("/"):
        return False
    segments = [s for s in p.split("/") if s and s != "."]
    if any(s == ".." for s in segments):
        return False
    return len(segments) >= 2 and segments[0] == AGENT_DOCS_SLUG


def _library_unattended_auto_allow(
    action: dict[str, Any],
    context_mode: str,
    resolver: Optional[LibraryPathResolver],
) -> bool:
    """本通道是否放行这一次写。任何判不了的情形一律 False（→ ask），见本节头注释。"""
    if context_mode not in LIBRARY_UNATTENDED_MODES:
        return False
    tool = action.get("tool")
    if not isinstance(tool, str) or tool not in LIBRARY_UNATTENDED_WRITE_TOOLS:
        return False
    size = action.get("size_bytes")
    if not isinstance(size, int) or isinstance(size, bool):
        return False
    if size < 0 or size > LIBRARY_UNATTENDED_MAX_BYTES:
        return False

    targets: list[str] = []
    file_id = action.get("file_id")
    if file_id is not None:
        if not isinstance(file_id, int) or isinstance(file_id, bool) or file_id <= 0:
            return False
        if resolver is None:
            return False
        try:
            resolved = resolver(file_id)
        except Exception:  # noqa: BLE001 — 反查失败 → 判不了目标 → ask
            return False
        if not isinstance(resolved, str) or not resolved:
            return False
        targets.append(resolved)
    path = action.get("path")
    if path is not None:
        if not isinstance(path, str):
            return False
        targets.append(path)
    if not targets:
        return False
    return all(_library_path_under_agent_docs(t) for t in targets)


def _match(capability: str, matcher: BaseModel, action: dict[str, Any]) -> bool:
    if capability == "exec" and isinstance(matcher, ExecMatcher):
        return _match_exec(matcher, action)
    if capability in ("file_read", "file_write") and isinstance(matcher, FileMatcher):
        return _match_file(matcher, action)
    if capability == "web" and isinstance(matcher, WebMatcher):
        return _match_web(matcher, action)
    if capability == "domain_write" and isinstance(matcher, DomainWriteMatcher):
        return _match_domain_write(matcher, action)
    if capability == "computer_use" and isinstance(matcher, ComputerUseMatcher):
        return _match_computer_use(matcher, action)
    return False


# ---------------------------------------------------------------------------
# 危险 argv0 判定
# ---------------------------------------------------------------------------


def is_dangerous_argv0(argv0_realpath: str) -> bool:
    """argv0 的 basename 是否属危险名（解释器/shell/包管理器/runner + 版本化 python）。"""
    bn = os.path.basename(argv0_realpath)
    return bn in DANGEROUS_ARGV0_BASENAMES or bool(_PYTHON_VERSIONED.match(bn))


def rule_is_dangerously_wide(matcher_dict: dict[str, Any]) -> bool:
    """exec matcher：argv0 危险 **且** argv_template 含 ``{any:true}`` → 危险宽规则。

    非 exec matcher / 解析失败 → False。入库不拒（owner 可手动放宽），API create/update 用它打
    ``dangerous`` 标志供 UI 红色警告（ADR-001 §6：exec 的最终防线是 HITL + 白名单窄度，非沙箱）。
    """
    try:
        m = ExecMatcher.model_validate(matcher_dict)
    except Exception:  # noqa: BLE001 — 非 exec / 非法 matcher → 非危险宽规则
        return False
    if not is_dangerous_argv0(m.argv0_realpath):
        return False
    return any(item.any is True for item in m.argv_template)


# ---------------------------------------------------------------------------
# headless per-agent exec 规则的形状闸（ADR-004 §4.3（一），codex P1-2 + P1-3）
# ---------------------------------------------------------------------------


def headless_exec_rule_problem(
    store: "AgentConfigStore", matcher: ExecMatcher
) -> Optional[str]:
    """per-agent（headless）exec 规则的 V1 唯一放行形状 = installed-skill pinned-entrypoint。
    返回问题描述（建规 API → 400；evaluate 侧 → skip 该规则，双防线），``None`` = 形状合法。

    要求（ADR-004 §4.3）：
      - argv[1]（``argv_template[0]``）必须 **pin** 绝对路径，realpath 落 skills root 内且出现在
        该 installed skill 的 ``files_json`` 供应链清单（**规则 pin 路径、gate pin 内容** ——
        脚本 hash 由 exec_gate 首跑闸兜底）；argv[0]（解释器）允许危险名。
      - 尾位（``argv_template[1:]``）只允许 ``pin`` 或受约束位（enum/pattern/path_within）；
        **raw ``{any}`` 全模板拒**（headless 无人在环，``--url``/``--shell`` 类高危实参不可通配）。
      - 可选 ``cwd_scope`` 必须 pin 在该 skill 目录内。

    manual/全局规则（agent_id IS NULL）**不经**本闸 —— S2 词汇零改动，两通道分治。
    """
    for i, item in enumerate(matcher.argv_template):
        if item.any is True:
            return (
                f"argv_template[{i}] uses raw {{any}} — headless per-agent exec rules only "
                "allow pinned or typed-constrained positions (enum/pattern/path_within)"
            )
    if not matcher.argv_template or matcher.argv_template[0].pin is None:
        return "argv[1] must be a pinned installed-skill entrypoint path"
    entry = matcher.argv_template[0].pin
    if not os.path.isabs(entry):
        return "argv[1] pin must be an absolute path"
    try:
        from src.skills.pack_fetch import skill_dir, skills_data_root

        skills_root = os.path.realpath(skills_data_root())
    except Exception:  # noqa: BLE001 — skills 根不可得（裸 worktree）⇒ 无可校验的 skill 面
        return "skills root unavailable — cannot validate installed-skill entrypoint"
    rp = os.path.realpath(entry)
    if not rp.startswith(skills_root + os.sep):
        return "argv[1] must resolve inside the managed skills directory"
    first = rp[len(skills_root) + 1:].split(os.sep, 1)[0]
    if not first or first in {".quarantine", ".draft"}:
        return "argv[1] must point into an installed skill directory"
    row = store.get_skill(first)
    import json as _json

    try:
        declared = _json.loads(row.files_json) if row and row.files_json else None
    except (ValueError, TypeError):
        declared = None
    if not isinstance(declared, dict):
        return f"skill {first!r} is not a supply-chain installed skill (no file manifest)"
    skill_root = os.path.realpath(skill_dir(first))
    rel = (
        rp[len(skill_root) + 1:].replace(os.sep, "/")
        if rp.startswith(skill_root + os.sep)
        else None
    )
    if rel is None or rel not in declared:
        return f"argv[1] is not in installed skill {first!r} file manifest"
    if matcher.cwd_scope is not None:
        crp = os.path.realpath(matcher.cwd_scope)
        if not (crp == skill_root or crp.startswith(skill_root + os.sep)):
            return "cwd_scope must stay within the skill directory"
    return None


def exec_entrypoint_skill(matcher: ExecMatcher) -> Optional[str]:
    """headless exec 规则 pinned entrypoint 归属的 installed skill 名 = skills root 下第一段
    目录名（与 :func:`headless_exec_rule_problem` 同一路径解析，S6 W3 rev3.1 §5.2 挂载归属闸
    消费）。无法解析（无 pin / 相对路径 / skills root 不可得 / 不落 root 内 / 隔离区）→ None
    （fail-closed：调用方按「不属任何已挂载 skill」处置）。"""
    if not matcher.argv_template or matcher.argv_template[0].pin is None:
        return None
    entry = matcher.argv_template[0].pin
    if not os.path.isabs(entry):
        return None
    try:
        from src.skills.pack_fetch import skills_data_root

        skills_root = os.path.realpath(skills_data_root())
    except Exception:  # noqa: BLE001 — skills 根不可得 ⇒ 无可归属的 skill 面
        return None
    rp = os.path.realpath(entry)
    if not rp.startswith(skills_root + os.sep):
        return None
    first = rp[len(skills_root) + 1:].split(os.sep, 1)[0]
    if not first or first in {".quarantine", ".draft"}:
        return None
    return first


def _trusted_headless_exec(
    store: "AgentConfigStore",
    matcher: ExecMatcher,
    action_descriptor: dict[str, Any],
) -> bool:
    """P8 fourth headless gate: current package hash + pinned entrypoint + argv snapshot."""
    try:
        from src.skills.flags import skill_creator_enabled

        if not skill_creator_enabled():
            return True
        skill_name = exec_entrypoint_skill(matcher)
        if skill_name is None or not matcher.argv_template or matcher.argv_template[0].pin is None:
            return False
        row = store.get_skill(skill_name)
        if row is None or not row.package_hash:
            return False
        entrypoint = os.path.realpath(matcher.argv_template[0].pin)
        trust = store.find_active_skill_trust(skill_name, row.package_hash, entrypoint)
        if trust is None:
            return False
        pattern = trust.policy.get("argvPattern")
        if pattern is None:
            pattern = trust.policy.get("argv_pattern")
        if pattern is None or pattern == []:
            return True
        argv = action_descriptor.get("argv")
        if not isinstance(argv, list) or not all(isinstance(item, str) for item in argv):
            return False
        if not isinstance(pattern, list) or len(pattern) != len(argv):
            return False
        for expected, actual in zip(pattern, argv):
            if not isinstance(expected, str):
                return False
            if expected.startswith("pattern:"):
                if re.fullmatch(expected[len("pattern:"):], actual) is None:
                    return False
            elif expected != actual:
                return False
        return True
    except Exception:  # noqa: BLE001 — trust read/parse failure is fail-closed
        return False


# ---------------------------------------------------------------------------
# 主动档免卡（无 DB 行）
# ---------------------------------------------------------------------------

#: 主动档下，自定义 agent 无人值守时不出卡、直接执行的写工具：都只动自己的邮箱，且能撤回。
#: 🔴 这是唯一一份清单。发送、日历写、资料库的移动和删除都不在里面，加一个名字就是放开一个工具。
AUTONOMY_UNATTENDED_TOOLS: frozenset = frozenset(
    {"email_flag", "email_archive", "email_pin", "email_resync", "email_draft_reply"}
)


def _autonomy_unattended_auto_allow(
    capability: str,
    action: dict[str, Any],
    context_mode: str,
    agent_tools: Optional[Collection[str]],
) -> bool:
    """``agent_tools`` = 调用方确认处于主动档之后给的、这个 agent 自己可用的工具；None = 不放行。"""
    if capability != "domain_write" or context_mode not in LIBRARY_UNATTENDED_MODES:
        return False
    tool = action.get("tool")
    return (
        agent_tools is not None
        and isinstance(tool, str)
        and tool in AUTONOMY_UNATTENDED_TOOLS
        and tool in agent_tools
    )


# ---------------------------------------------------------------------------
# 评估入口（fail-closed）
# ---------------------------------------------------------------------------


def _skill_gate_forces_ask(store: "AgentConfigStore", action_descriptor: dict[str, Any]) -> bool:
    """W4 前置 gate（ADR-002 §5 顺序不变式，codex P2-7）：exec 动作触及 skill 目录且（任一触达
    文件完整性不符 **或** 无有效首跑记录 **或** 无法识别将执行哪个文件）→ True（强制 ask，
    **不查 PolicyRule**）。

    堵「先装 skill 不跑 → 诱导 owner 批个宽 interpreter 白名单 → skill 脚本命中宽规则免卡」的
    组合链：宽规则再宽也放行不了未首跑/被篡改的 skill 脚本。

    🔴 探测盲区两层收口（team-lead 对抗推演 + W4a review P2-1 探针实证）：probe 的路径判定是启发式
    的，两种盲区形状 evaluate 侧恒 ask ——
    ① **直接形状**（team-lead）``cd <skills>/x && python3 main.py``（cwd 落 skill 目录 + 裸 token
       argv）：``main.py`` 不被 probe → ``touched_files`` 空、``names`` **非空**。gate 对
       「names 非空且零触达文件」恒 ask（动作进入 skill 目录但认不出要跑什么 ⇒ 不可校验）。
    ② **壳包装形状**（review P2-1）``bash -c "cd <skills>/x && python3 main.py"``（cwd=/tmp）：
       shell 命令是**单个 token**，realpath 不落 skills → ``names`` 也空。①的收口兜不住，故加
       ``exec_gate.shell_wrapped_skill_ref`` 文本 belt：危险解释器 + token 文本引用 skills_root
       但 probe 未落地 → 恒 ask。issue #62 起该判定是**单源**，run 端点用同一个函数 409 硬拒。

    **陈述收窄（review P2-1 建议①）**：仅「① 直接盲区形状恒 ask」+「② dangerous-interpreter 文本
    引用 belt 恒 ask」成立；其它编码变体（相对路径 / 变量展开 / base64）evaluate 层**不可判**，
    依赖 manual 恒卡 + owner 审慎建规则。

    纯读判定（落 last_error / 首跑记录是 run 端点的事）；判定自身异常 → True（fail-closed 到 ask）。
    """
    try:
        from src.skills.exec_gate import (
            check_skill_gates,
            probe_skill_exec,
            shell_wrapped_skill_ref,
        )

        argv = action_descriptor.get("argv")
        if not isinstance(argv, list) or not all(isinstance(a, str) for a in argv):
            return False  # 非法 argv 匹配不了任何 exec 规则，正常评估已 fail-closed
        cwd = action_descriptor.get("cwd")
        cwd = cwd if isinstance(cwd, str) and cwd else None
        probe = probe_skill_exec(argv, cwd)
        if probe.touched_files:
            checks = check_skill_gates(store, probe)
            return any(c.tampered or c.needs_first_run for c in checks)
        if probe.names:
            # ① 直接盲区形状（cwd 落 skill 目录 + 裸 token）：不可识别执行对象 ⇒ 恒 ask。
            return True
        # ② 壳包装盲区变体：dangerous 解释器文本引用 skills_root 但 probe 未落地 ⇒ 恒 ask。
        try:
            from src.skills.pack_fetch import skills_data_root

            skills_root = os.path.realpath(skills_data_root())
        except Exception:  # noqa: BLE001 — skills 根不可得（裸 worktree）⇒ 无 skill 概念，正常评估
            return False
        return shell_wrapped_skill_ref(argv, cwd, skills_root) is not None
    except Exception:  # noqa: BLE001 — gate 判定异常 → 保守 ask
        return True


def evaluate(
    store: "AgentConfigStore",
    capability: str,
    action_descriptor: dict[str, Any],
    context_mode: str,
    agent_id: Optional[str] = None,
    mounted_skills: Optional[Collection[str]] = None,
    library_path_resolver: Optional[LibraryPathResolver] = None,
    autonomy_agent_tools: Optional[Collection[str]] = None,
) -> dict[str, Any]:
    """评估一次动作 → ``{"decision": "auto_allow"|"ask", "rule_id": int|None}``。

    候选规则按双键查（ADR-004 §3.3）：``agent_id=None``（manual 消费方现状）→ 只查
    ``agent_id IS NULL``，与 S2 逐字节等价；``agent_id='<id>'``（headless per-agent）→
    ``agent_id = ?`` 严格等值 —— 全局规则永不进 headless 候选，反之亦然（红线①双向物理隔离）。
    context_mode 严格等值绑定不变。命中首条 → auto_allow + bump use_count；无匹配 / 任何异常 /
    未知 capability / 未知 context_mode → ask（**fail-closed**，绝不放行）。

    🔴 W4 顺序不变式（codex P2-7）：exec 动作先过 skill 完整性/首跑前置 gate —— 命中 skill 目录
    且有触达文件被篡改或未首跑 → **在查任何 PolicyRule 之前**直接 ask（种一条能匹配的宽规则也
    放行不了首跑）。

    🔴 per-agent exec 形状复核（ADR-004 §4.3 双防线之二）：headless 候选里的 exec 规则须过
    :func:`headless_exec_rule_problem`（pinned-entrypoint + 无 raw ``{any}``），不符 → skip
    该规则（防手工入库怪行经候选集放行）。

    🔴 per-agent exec 挂载归属闸（S6 W3, rev3.1 §5.2 —— 形状闸之上的第四层纯收窄）：规则
    entrypoint 归属的 installed skill 必须 ∈ ``mounted_skills``（调用方从 agent 行
    tool_policy_json 解析传入，本模块不触 sync_store —— 模块边界）。不在集内 / 集未提供
    （``None`` = 调用方未接线，恒更窄）→ skip 该规则（owner 卸挂载 → 规则静默 dormant）。
    非 exec capability 不消费此参数（builtin skill 工具由 gateway 注册期挂载门控管）。

    🔴 资料库无人值守免卡（P2-L3 B，design §5.3）：``library_append`` / ``library_write`` 写
    ``agent-docs/`` 且大小合规 → auto_allow，**不需要任何 policy_rules 行**（``rule_id`` 恒 None）。
    只在 ``cron_headless`` / ``untrusted_trigger`` 生效；判据与地板见
    :func:`_library_unattended_auto_allow` 那一节的头注释。``library_path_resolver`` 是
    ``file_id`` → 当前虚拟路径的注入回调（模块边界：本模块不触 library.db），不传 = 未接线，
    带 ``file_id`` 的调用恒 ask。

    🔴 主动档免卡：``AUTONOMY_UNATTENDED_TOOLS`` 里的工具在规则都没命中之后放行（``rule_id``
    恒 None，命中了规则的仍记规则 id）。``autonomy_agent_tools`` 由调用方读好传入（本模块不读
    sync_store），不传 = 谨慎档或未接线，不放行。
    """
    ask: dict[str, Any] = {"decision": "ask", "rule_id": None}
    try:
        if capability not in CAPABILITIES or context_mode not in CONTEXT_MODES:
            return ask
        # 内建通道（无 DB 行）先判：它不依赖 store，因此 store 不可用时也不改判，且无人值守写
        # 资料库不必为每次 append 走一趟候选查询。
        if capability == "domain_write" and _library_unattended_auto_allow(
            action_descriptor, context_mode, library_path_resolver
        ):
            return {"decision": "auto_allow", "rule_id": None}
        if capability == "exec" and _skill_gate_forces_ask(store, action_descriptor):
            return ask
        candidates = store.candidate_policy_rules(capability, context_mode, agent_id=agent_id)
        for rule in candidates:
            try:
                matcher = parse_matcher(capability, rule.matcher)
            except Exception:  # noqa: BLE001 — 坏规则跳过，不放行也不崩
                continue
            if agent_id is not None and capability == "exec":
                try:
                    if headless_exec_rule_problem(store, matcher) is not None:
                        continue
                    skill = exec_entrypoint_skill(matcher)
                    if skill is None or mounted_skills is None or skill not in mounted_skills:
                        continue  # 挂载归属闸：未挂载 / 集未接线 → dormant（fail-closed）
                except Exception:  # noqa: BLE001 — 形状复核异常 → skip（fail-closed）
                    continue
            try:
                matched = _match(capability, matcher, action_descriptor)
            except Exception:  # noqa: BLE001 — 匹配异常视为不匹配（fail-closed）
                continue
            if matched:
                if (
                    agent_id is not None
                    and capability == "exec"
                    and not _trusted_headless_exec(store, matcher, action_descriptor)
                ):
                    continue
                try:
                    store.bump_policy_rule_use(rule.id)
                except Exception:  # noqa: BLE001 — 计数失败不影响放行判定
                    pass
                return {"decision": "auto_allow", "rule_id": rule.id}
        if _autonomy_unattended_auto_allow(
            capability, action_descriptor, context_mode, autonomy_agent_tools
        ):
            return {"decision": "auto_allow", "rule_id": None}
        return ask
    except Exception:  # noqa: BLE001 — 顶层兜底：任何异常 → ask
        return {"decision": "ask", "rule_id": None}
