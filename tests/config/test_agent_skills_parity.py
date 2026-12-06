"""一致性闸：.claude/skills/ 下保留的项目级 Skill 必须完整同步到 .agents/skills/。

Antigravity 与 Codex 从 `.agents/skills/` 发现项目级 Skill，Claude Code 从 `.claude/skills/` 发现。
动态校验所有受 git 追踪的项目级 Skill：凡任一侧存在且属项目自建 Skill，双边必须存在且 SKILL.md 逐字节一致。
"""

from __future__ import annotations

import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
CLAUDE_SKILLS_DIR = REPO_ROOT / ".claude" / "skills"
AGENTS_SKILLS_DIR = REPO_ROOT / ".agents" / "skills"

# 项目级自建运维/工程 Skill 候选全集；仅对当前仍在仓库中保留的项做双边一致校验。
PROJECT_OWNED_SKILL_CANDIDATES = frozenset(
    {
        "agent-eval",
        "db-migration",
        "debug",
        "deploy",
        "health",
        "release",
        "sprint-handoff",
    }
)


def _tracked_skill_dirs(base_rel: str) -> set[str]:
    out = subprocess.check_output(
        ["git", "ls-files", base_rel], cwd=REPO_ROOT, text=True
    ).splitlines()
    names: set[str] = set()
    prefix = base_rel.rstrip("/") + "/"
    for p in out:
        if p.startswith(prefix):
            parts = p[len(prefix) :].split("/")
            if len(parts) >= 2:
                names.add(parts[0])
    return names


def test_every_claude_skill_exists_in_agents_skills() -> None:
    claude_names = _tracked_skill_dirs(".claude/skills")
    agents_names = _tracked_skill_dirs(".agents/skills")
    missing = sorted(claude_names - agents_names)
    assert missing == [], (
        f".claude/skills 中存在未同步到 .agents/skills 的技能: {missing}。"
        "请同步对应 SKILL.md 到 .agents/skills/<name>/。"
    )


def test_present_project_owned_skills_match_byte_for_byte() -> None:
    claude_names = _tracked_skill_dirs(".claude/skills")
    agents_names = _tracked_skill_dirs(".agents/skills")
    present_owned = sorted((claude_names | agents_names) & PROJECT_OWNED_SKILL_CANDIDATES)
    for name in present_owned:
        claude_skill = CLAUDE_SKILLS_DIR / name / "SKILL.md"
        agents_skill = AGENTS_SKILLS_DIR / name / "SKILL.md"
        assert claude_skill.is_file(), f"缺少 .claude/skills/{name}/SKILL.md"
        assert agents_skill.is_file(), f"缺少 .agents/skills/{name}/SKILL.md"
        assert agents_skill.read_text(encoding="utf-8") == claude_skill.read_text(
            encoding="utf-8"
        ), f".agents/skills/{name}/SKILL.md 与 .claude/skills/{name}/SKILL.md 内容漂移"
