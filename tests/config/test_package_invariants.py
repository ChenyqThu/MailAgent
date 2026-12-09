"""仓库配置不变量闸: 锁定包名、禁止不兼容插件及 Claude hooks 路径存在性。"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]


def test_frontend_package_name_locked() -> None:
    pkg = json.loads((REPO_ROOT / "frontend" / "package.json").read_text(encoding="utf-8"))
    assert pkg.get("name") == "mailagent-frontend", (
        "frontend/package.json name must stay 'mailagent-frontend' because Electron userData path depends on it"
    )


def test_site_does_not_depend_on_astrojs_tailwind() -> None:
    site_pkg_path = REPO_ROOT / "site" / "package.json"
    if not site_pkg_path.exists():
        return
    pkg = json.loads(site_pkg_path.read_text(encoding="utf-8"))
    deps = {**pkg.get("dependencies", {}), **pkg.get("devDependencies", {})}
    assert "@astrojs/tailwind" not in deps, (
        "site/ uses Astro 6 + Tailwind v3 via PostCSS; @astrojs/tailwind is incompatible"
    )


def test_claude_settings_hooks_exist_and_are_tracked() -> None:
    settings_path = REPO_ROOT / ".claude" / "settings.json"
    if not settings_path.exists():
        return
    cfg = json.loads(settings_path.read_text(encoding="utf-8"))
    tracked = set(
        subprocess.check_output(["git", "ls-files", ".claude"], cwd=REPO_ROOT, text=True).splitlines()
    )
    missing: list[str] = []
    untracked: list[str] = []
    for event_hooks in cfg.get("hooks", {}).values():
        for matcher_entry in event_hooks:
            for hook in matcher_entry.get("hooks", []):
                cmd = hook.get("command", "")
                for token in cmd.replace('"', "").split():
                    cleaned = token.replace("$CLAUDE_PROJECT_DIR/", "")
                    if cleaned.startswith(".claude/hooks/"):
                        if not (REPO_ROOT / cleaned).is_file():
                            missing.append(cleaned)
                        elif cleaned not in tracked:
                            untracked.append(cleaned)

    assert not missing, f".claude/settings.json references missing hook files: {missing}"
    assert not untracked, f".claude/settings.json references untracked hook files: {untracked}"


def test_packaging_preflight_repo_invariants() -> None:
    proc = subprocess.run(
        [
            "node",
            str(REPO_ROOT / "frontend" / "scripts" / "packaging-preflight.mjs"),
            "--check-repo",
        ],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, (
        f"packaging-preflight --check-repo failed:\n{proc.stdout}\n{proc.stderr}"
    )
