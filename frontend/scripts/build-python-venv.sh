#!/usr/bin/env bash
# build-python-venv.sh — 构建可重定位的嵌入式 CPython 后端运行时 (打包 P1-1)。
#
# 为什么用 python-build-standalone 而不是 `python3 -m venv`:
#   普通 venv 把 base 解释器的绝对路径硬编码进 pyvenv.cfg + bin/python 符号链接,
#   拷进 .app (路径变化) 即失效。python-build-standalone 的 install_only 构建是
#   自包含、可重定位的 CPython, 把后端依赖装进它的 site-packages 即可随 .app 分发。
#
# 产物: frontend/resources/python/  (bin/python3.11 + bin/mailagent + lib/site-packages 含 src/)
#   - 经 electron-builder extraResources 注入到 .app/Contents/Resources/python/
#   - 运行时经解释器调用 (python3 bin/mailagent) 绕过 console script 绝对 shebang
#
# 用法: frontend/scripts/build-python-venv.sh [arm64|x64]   (默认 arm64)
set -euo pipefail

ARCH="${1:-arm64}"
PBS_TAG="20260510"            # python-build-standalone release tag
PYVER="3.11.15"
case "$ARCH" in
  arm64) PBS_TRIPLE="aarch64-apple-darwin" ;;
  x64)   PBS_TRIPLE="x86_64-apple-darwin" ;;
  *) echo "[build-python-venv] 未知 arch: $ARCH (支持 arm64|x64)" >&2; exit 2 ;;
esac

FRONTEND_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$FRONTEND_DIR/.." && pwd)"
OUT="$FRONTEND_DIR/resources/python"
CACHE="$FRONTEND_DIR/.cache/pbs"
TARBALL="cpython-${PYVER}+${PBS_TAG}-${PBS_TRIPLE}-install_only.tar.gz"
URL="https://github.com/astral-sh/python-build-standalone/releases/download/${PBS_TAG}/${TARBALL}"

echo "[build-python-venv] arch=$ARCH py=$PYVER out=$OUT"

# 1. 下载 standalone CPython (带缓存)
mkdir -p "$CACHE"
if [ ! -f "$CACHE/$TARBALL" ]; then
  echo "[build-python-venv] 下载 $TARBALL ..."
  curl -fSL --retry 3 -o "$CACHE/$TARBALL.tmp" "$URL"
  mv "$CACHE/$TARBALL.tmp" "$CACHE/$TARBALL"
else
  echo "[build-python-venv] 命中缓存 $CACHE/$TARBALL"
fi

# 2. 解出到 resources/ (tarball 顶层就是 python/)
rm -rf "$OUT"
mkdir -p "$FRONTEND_DIR/resources"
tar -xzf "$CACHE/$TARBALL" -C "$FRONTEND_DIR/resources"
PYBIN="$OUT/bin/python3.11"
[ -x "$PYBIN" ] || { echo "[build-python-venv] 解压后未找到 $PYBIN" >&2; exit 1; }

# 3. 装后端依赖 (E0 WP5 版本锁定: 唯一安装输入 = requirements.lock.txt —— requirements.txt
#    + pyproject [cli,api,memory] extras 的全量传递闭包 == pin, 保证连续两次 provision 逐版本
#    一致。requirements.txt / pyproject 仍是声明「源」, 但改依赖必须重新生成 lock 才进包,
#    生成/更新方法见 lock 文件头。)
echo "[build-python-venv] pip install requirements.lock.txt + . (--no-deps) ..."
"$PYBIN" -m pip install --upgrade pip -q
"$PYBIN" -m pip install -q -r "$REPO_ROOT/requirements.lock.txt"
# 非 editable 安装: 把 src/ (含 src/service.py) 复制进 site-packages, 并生成 bin/mailagent。
# --no-deps: 全部依赖 (含 extras 的) 已由 lock 提供, 项目本体安装不再触发任何解析 —— 否则
# extras 区间可能拉进未锁定版本, 破坏再现性。原 .[cli,api,memory] extras 语义备忘 (lock 已覆盖):
# - api extra (fastapi/uvicorn/pyjwt/httpx) 是 serve-api 远程访问后端必需 ——
#   B+C (554df0b) 把 serve-api 纳入 BackendLifecycleManager, 打包模式会 spawn 它; 不装则
#   .app 内 serve-api 'import fastapi' 崩, 远程访问不可用 (requirements.txt 不含 api 依赖)。
# - memory extra (M1, ~150-250MB: mem0ai/faiss-cpu/fastembed/onnxruntime) = MAILAGENT_MEM0_CAPTURE
#   开时的自动抽取记忆引擎。flag 默认关 → 懒加载红线保证不开时零加载, 但依赖须在包里 (dogfood
#   翻 flag 即用)。bge-small 权重在首次 flag-on 时联网下载到 DATA_ROOT/mem0/fastembed_cache
#   (离线 pre-bake 后置, 首次 dogfood 需网)。
( cd "$REPO_ROOT" && "$PYBIN" -m pip install -q --no-deps "." )
# 清理 setuptools 在仓库根留下的 bdist 产物 (egg-info 已被 .gitignore 忽略, build/ 也忽略但顺手清掉)
rm -rf "$REPO_ROOT/build"

# 3.5 把 pip 生成的 console script (绝对 shebang, 不可重定位) 换成自定位 sh wrapper。
#     pip 生成的 bin/mailagent shebang 写死构建机的 python3.11 绝对路径, 拷进 .app
#     (路径变化) 即失效。改成 #!/bin/sh wrapper: 算出自身目录 → exec 同目录 python3.11
#     跑 CLI 入口, 与 .app 实际落点无关; 且保持前端 execa(mailagentBin, args) 调用约定不变。
cat > "$OUT/bin/mailagent" <<'WRAPPER'
#!/bin/sh
# 自定位 launcher (打包可重定位) —— 由 build-python-venv.sh 生成, 勿手改。
# -B: 禁写 .pyc。签名后的 .app 是 sealed bundle, 运行时往 Resources 写 __pycache__ 会
#   破坏 codesign 签名 (实测 verify 报 "file modified: ...pyc")。
# -P (Python 3.11+): 禁止把 cwd 加入 sys.path。否则 serve 以 cwd=DATA_ROOT 运行时,
#   若该目录 (或调用方 cwd) 含 src/ 目录会遮蔽 bundle site-packages 里的后端 src 包,
#   导致 import 到错误/旧代码 (实测: cwd=老仓库根时 serve 子命令消失)。
HERE="$(cd "$(dirname "$0")" && pwd)"
exec "$HERE/python3.11" -B -P -c "from src.cli.main import app; app(prog_name='mailagent')" "$@"
WRAPPER
chmod +x "$OUT/bin/mailagent"

# 3.6 bin/mailagent-mcp 同款处理 (issue #81): pip 生成的 console script shebang 同样写死
#     构建机 python3.11 绝对路径, 用户照文档跑 `mailagent-mcp` 必报 exit 127 (解释器缺失,
#     极易误判为安装损坏)。换成同款自定位 wrapper; -B/-P 理由同上。
cat > "$OUT/bin/mailagent-mcp" <<'WRAPPER'
#!/bin/sh
# 自定位 launcher (打包可重定位) —— 由 build-python-venv.sh 生成, 勿手改。
# -B / -P: 同 bin/mailagent (sealed bundle 禁写 .pyc; 防 cwd 下 src/ 遮蔽后端包)。
HERE="$(cd "$(dirname "$0")" && pwd)"
exec "$HERE/python3.11" -B -P -c "from src.mcp.mailagent_mcp import main; main()" "$@"
WRAPPER
chmod +x "$OUT/bin/mailagent-mcp"

# 4. 瘦身 (去测试/缓存/不需要的 stdlib 子树)
find "$OUT" -type d -name "__pycache__" -prune -exec rm -rf {} + 2>/dev/null || true
find "$OUT" -type f -name "*.pyc" -delete 2>/dev/null || true
rm -rf "$OUT/lib/python3.11/test" "$OUT/lib/python3.11/idlelib" \
       "$OUT/lib/python3.11/tkinter" "$OUT/lib/python3.11/turtledemo" 2>/dev/null || true
# pip 运行时永不需要 (app 不在运行时装包) — 安全删省 ~7M。setuptools/pkg_resources 保留
# (个别包运行时 import pkg_resources); pygments 保留 (rich traceback 用)。
SP="$OUT/lib/python3.11/site-packages"
rm -rf "$SP/pip" "$SP"/pip-*.dist-info 2>/dev/null || true

# 4.4. (c-1) 清理 site-packages 内测试夹具目录 —— 只删目录名精确等于 tests/test 的子目录,
#     绝不匹配 testing (sqlalchemy.testing / numpy.testing 是公开 API 命名空间, 非纯测试
#     夹具, 见 venv-slim-audit.md §3.1)。实测收益 ~27.5MB。
echo "[build-python-venv] 清理 site-packages tests/ 目录 ..."
SP_BEFORE_KB=$(du -sk "$SP" | cut -f1)
find "$SP" -mindepth 2 -type d \( -name "tests" -o -name "test" \) -prune -exec rm -rf {} + 2>/dev/null || true
SP_AFTER_TESTS_KB=$(du -sk "$SP" | cut -f1)
echo "  tests/ 清理: 省 $(( (SP_BEFORE_KB - SP_AFTER_TESTS_KB) / 1024 ))MB"

# 4.5. (c-2) strip .so/.dylib 调试符号。afterPack.cjs 与 electron-builder 都会对
#      Resources/python 下全部 Mach-O --force 全量重签, strip 造成的签名失效会被覆盖签名
#      吸收, 无需额外处理 (见 venv-slim-audit.md §3.2)。单文件 strip 失败只警告不中断。
echo "[build-python-venv] strip .so/.dylib 调试符号 ..."
STRIP_BEFORE_BYTES=0
STRIP_AFTER_BYTES=0
STRIP_COUNT=0
STRIP_FAIL=0
while IFS= read -r -d '' f; do
  sz_before=$(stat -f%z "$f" 2>/dev/null || echo 0)
  if strip -x "$f" 2>/dev/null; then
    STRIP_COUNT=$((STRIP_COUNT + 1))
  else
    echo "  [警告] strip 失败 (跳过): $f" >&2
    STRIP_FAIL=$((STRIP_FAIL + 1))
  fi
  sz_after=$(stat -f%z "$f" 2>/dev/null || echo "$sz_before")
  STRIP_BEFORE_BYTES=$((STRIP_BEFORE_BYTES + sz_before))
  STRIP_AFTER_BYTES=$((STRIP_AFTER_BYTES + sz_after))
done < <(find "$OUT" -type f \( -name "*.so" -o -name "*.dylib" \) -print0)
echo "  strip 完成: $STRIP_COUNT 文件成功 / $STRIP_FAIL 失败, 省 $(( (STRIP_BEFORE_BYTES - STRIP_AFTER_BYTES) / 1024 / 1024 ))MB"

# 4.6. (a) 生成体积审计快照 (每次 provision 覆写; 本地人工 git diff 审查后 commit, 不加
#      CI 闸 —— 详见 venv-slim-audit.md §4)。落 frontend/scripts/ 下 (resources/python/
#      整体 gitignore, 落在里面永远进不了 repo)。
MANIFEST="$FRONTEND_DIR/scripts/venv-manifest.txt"
echo "[build-python-venv] 生成 $MANIFEST ..."
(
  set +e +o pipefail
  echo "# venv-manifest.txt — 嵌入式 CPython 运行时体积审计快照 (每次 provision 覆写, 由 build-python-venv.sh 生成)"
  echo "generated_at: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "arch: $ARCH"
  echo "pbs_tag: $PBS_TAG"
  echo "pyver: $PYVER"
  echo "total_size: $(du -sh "$OUT" | cut -f1)"
  echo ""
  echo "## site-packages 包体积 top20 (du -sk, 降序)"
  du -sk "$SP"/*/ 2>/dev/null | sort -rn | head -20 | while read -r kb path; do
    printf "  %8dK  %s\n" "$kb" "$(basename "$path")"
  done
  echo ""
  echo "## site-packages tests/test 残量 (预期 ≈0, 不含 testing/)"
  TESTS_RESIDUAL_KB=0
  TESTS_RESIDUAL_N=0
  while IFS= read -r d; do
    k=$(du -sk "$d" 2>/dev/null | cut -f1)
    TESTS_RESIDUAL_KB=$((TESTS_RESIDUAL_KB + ${k:-0}))
    TESTS_RESIDUAL_N=$((TESTS_RESIDUAL_N + 1))
  done < <(find "$SP" -mindepth 2 -type d \( -name "tests" -o -name "test" \) 2>/dev/null)
  echo "  ${TESTS_RESIDUAL_KB}K ($TESTS_RESIDUAL_N 项)"
  echo ""
  echo "## __pycache__ 目录数 (预期 =0)"
  echo "  $(find "$OUT" -type d -name "__pycache__" 2>/dev/null | wc -l | tr -d ' ')"
) > "$MANIFEST" || true
echo "  manifest 已写入 $MANIFEST"

# 5. 自检: 经 wrapper (sh → python3.11 → CLI) 跑通, 验证可重定位调用链。
#    注: src.config 有模块级 config=Config() 单例, import 即需必填字段; 构建环境无
#    .env, 故注入 dummy env 让单例构造成功 (仅自检用, 不写入产物)。
echo "[build-python-venv] 自检 (经 wrapper 跑 mailagent --help) ..."
NOTION_TOKEN=_smoke EMAIL_DATABASE_ID=_smoke USER_EMAIL=smoke@example.com \
  "$OUT/bin/mailagent" --help >/dev/null \
  || { echo "[build-python-venv] 自检失败: mailagent wrapper 调用链不通" >&2; exit 1; }
echo "  wrapper + CLI import 链 OK"

# 5.1 mailagent-mcp wrapper 自检 (issue #81): 不给 key 时 main() 应以 exit 2 拒绝启动;
#     解释器路径坏了是 exit 127, import 链坏了是 exit 1 —— 只认 2 才算调用链通。
echo "[build-python-venv] 自检 (经 wrapper 跑 mailagent-mcp, 无 key 应 exit 2) ..."
set +e
env -u MAILAGENT_AGENT_KEY "$OUT/bin/mailagent-mcp" </dev/null >/dev/null 2>&1
MCP_RC=$?
set -e
[ "$MCP_RC" -eq 2 ] \
  || { echo "[build-python-venv] 自检失败: mailagent-mcp wrapper 调用链不通 (exit $MCP_RC)" >&2; exit 1; }
echo "  mailagent-mcp wrapper OK"

echo "[build-python-venv] 完成: $OUT ($(du -sh "$OUT" | cut -f1))"
