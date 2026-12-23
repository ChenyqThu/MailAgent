"""后端写给人和模型看的「设置 → 大类 → 页名」必须是设置里真有的页。

页改名或搬家时，这些句子没有类型检查兜着，会把人指到不存在的地方。网关侧的同一道闸是
frontend/tests/ai-gateway/settings_paths.test.ts。
"""
from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LOCALES = ROOT / "frontend/src/shared/i18n/locales"

# 「系统设置 → …」「System Settings → …」说的是 macOS；「读设置 → …」是流程描述。
_PATH_RE = re.compile(r"(?<!系统)(?<!读)设置 → .*|(?<!System )Settings → .*")


def _valid_paths() -> tuple[str, ...]:
    paths = []
    for locale, root in (("zh-CN", "设置"), ("en-US", "Settings")):
        settings = json.loads((LOCALES / locale / "settings.json").read_text("utf-8"))["settings"]
        for tab, pages in settings["pages"].items():
            paths += [f"{root} → {settings['tabs'][tab]} → {page['title']}" for page in pages.values()]
    return tuple(paths)


def _written_paths() -> list[tuple[str, str]]:
    return [
        (f"{path.relative_to(ROOT)}:{number}", match.group(0))
        for pattern in ("*.py", "*.md")
        for path in sorted((ROOT / "src").rglob(pattern))
        for number, line in enumerate(path.read_text("utf-8").splitlines(), 1)
        for match in _PATH_RE.finditer(line)
    ]


def test_every_written_settings_path_exists():
    written = _written_paths()
    assert written, "src/ 里一处设置位置都没扫到 —— 匹配规则坏了"
    valid = _valid_paths()
    assert [item for item in written if not item[1].startswith(valid)] == []
