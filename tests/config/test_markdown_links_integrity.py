"""静态不变量闸: README 与官网公开文档链接完整性校验。

防止删除/重构仓库文档后在 README.md 或 site/src/content/docs/** 留下 404 死链、
占位链接 (https://github.com/) 或已删除 docs/reference/** 幽灵引用。
"""

from __future__ import annotations

import re
import subprocess
from pathlib import Path
from typing import Iterable, Sequence
from urllib.parse import unquote

REPO_ROOT = Path(__file__).resolve().parents[2]
SITE_DOCS_ROOT = REPO_ROOT / "site" / "src" / "content" / "docs"

_FENCE_RE = re.compile(r"^\s*(`{3,}|~{3,})")
_CODE_WRAP_LINK_RE = re.compile(r"`[^`\n]*\[[^`\n]*\]\([^`\n]*\)[^`\n]*`")
_INLINE_LINK_RE = re.compile(r"!?\[([^\]]*)\]\(([^)]+)\)")
_REF_DEF_RE = re.compile(r"^\s*\[([^\]]+)\]:\s*(\S+)")
_HTML_HREF_RE = re.compile(r"""<a\s+[^>]*href=["']([^"']+)["']""", re.IGNORECASE)
_GH_SELF_RE = re.compile(
    r"^https?://github\.com/ChenyqThu/MailAgent/(blob|tree)/([^/]+)/(.*)$",
    re.IGNORECASE,
)
_DOCS_REF_RE = re.compile(r"\bdocs/reference(?:/|\b)")


def _iter_repo_markdown_files(repo_root: Path) -> list[Path]:
    files: list[Path] = []
    for name in ("README.md", "CLAUDE.md", "AGENTS.md"):
        candidate = repo_root / name
        if candidate.is_file():
            files.append(candidate)
    docs_root = repo_root / "site" / "src" / "content" / "docs"
    if docs_root.is_dir():
        files.extend(
            sorted(p for p in docs_root.rglob("*") if p.is_file() and p.suffix in {".md", ".mdx"})
        )
    return files


def _clean_link_target(raw: str) -> tuple[str, bool]:
    stripped = raw.strip()
    if stripped.startswith("<") and ">" in stripped:
        inner = stripped[1 : stripped.index(">")].strip()
    else:
        inner = stripped.split()[0] if stripped else ""
    path_only = inner.split("#", 1)[0].split("?", 1)[0].strip()
    had_trailing_slash = path_only.endswith("/")
    return unquote(path_only), had_trailing_slash


def _git_ignored_set(repo_root: Path, rel_paths: Iterable[str]) -> set[str]:
    unique = sorted({p for p in rel_paths if p})
    if not unique or not (repo_root / ".git").exists():
        return set()
    proc = subprocess.run(
        ["git", "check-ignore", "--stdin"],
        cwd=repo_root,
        input="\n".join(unique) + "\n",
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode not in (0, 1):
        return set()
    return {line.strip() for line in proc.stdout.splitlines() if line.strip()}


def _route_exists(docs_root: Path, site_dir: Path, route: str) -> bool:
    cleaned = route.strip("/")
    if cleaned in ("", "en"):
        return True
    slugs = [cleaned]
    if cleaned.startswith("en/"):
        slugs.append(cleaned[3:])
    for slug in slugs:
        for candidate in (
            docs_root / f"{slug}.md",
            docs_root / f"{slug}.mdx",
            docs_root / slug / "index.md",
            docs_root / slug / "index.mdx",
            site_dir / "public" / slug,
        ):
            if candidate.exists():
                return True
    return False


def _dir_has_non_ignored_file(repo_root: Path, directory: Path, ignored: set[str]) -> bool:
    for item in directory.rglob("*"):
        if not item.is_file():
            continue
        rel = item.resolve().relative_to(repo_root.resolve()).as_posix()
        if rel not in ignored:
            return True
    return False


def _extract_non_fenced_links(text: str) -> tuple[list[tuple[int, str]], list[tuple[int, str]]]:
    """Return ([(lineno, raw_target), ...], [(lineno, line), ...]) outside fenced code blocks."""
    links: list[tuple[int, str]] = []
    plain_lines: list[tuple[int, str]] = []
    fence_char: str | None = None
    fence_len = 0

    for lineno, line in enumerate(text.splitlines(), 1):
        fence_match = _FENCE_RE.match(line)
        if fence_match:
            marker = fence_match.group(1)
            if fence_char is None:
                fence_char = marker[0]
                fence_len = len(marker)
                continue
            if marker[0] == fence_char and len(marker) >= fence_len:
                fence_char = None
                fence_len = 0
                continue
        if fence_char is not None:
            continue

        plain_lines.append((lineno, line))
        scrubbed = _CODE_WRAP_LINK_RE.sub("", line)
        for m in _INLINE_LINK_RE.finditer(scrubbed):
            links.append((lineno, m.group(2)))
        ref_match = _REF_DEF_RE.match(scrubbed)
        if ref_match:
            links.append((lineno, ref_match.group(2)))
        for m in _HTML_HREF_RE.finditer(scrubbed):
            links.append((lineno, m.group(1)))

    return links, plain_lines


def validate_markdown_files(
    repo_root: Path,
    files: Sequence[Path],
    *,
    docs_root: Path | None = None,
    ban_docs_reference: bool = True,
) -> list[str]:
    """Validate local/self-repo links and docs/reference remnants in given markdown files."""
    resolved_root = repo_root.resolve()
    resolved_docs = docs_root.resolve() if docs_root is not None else None
    site_dir = resolved_docs.parents[2] if resolved_docs is not None else resolved_root / "site"

    parsed: list[tuple[Path, str, list[tuple[int, str]], list[tuple[int, str]]]] = []
    candidate_repo_rels: set[str] = set()

    for md_file in files:
        rel_file = md_file.resolve().relative_to(resolved_root).as_posix()
        text = md_file.read_text(encoding="utf-8")
        links, plain_lines = _extract_non_fenced_links(text)
        parsed.append((md_file, rel_file, links, plain_lines))

        for _, raw in links:
            url, _ = _clean_link_target(raw)
            gh = _GH_SELF_RE.match(url)
            if gh:
                subpath = gh.group(3).rstrip("/")
                target = (resolved_root / subpath).resolve()
                if target.is_relative_to(resolved_root):
                    candidate_repo_rels.add(target.relative_to(resolved_root).as_posix())
                    if target.is_dir():
                        for child in target.rglob("*"):
                            if child.is_file():
                                candidate_repo_rels.add(
                                    child.resolve().relative_to(resolved_root).as_posix()
                                )
            elif url and not url.startswith(("http://", "https://", "mailto:", "tel:", "#", "/")):
                target = (md_file.parent / url).resolve()
                if target.is_relative_to(resolved_root):
                    candidate_repo_rels.add(target.relative_to(resolved_root).as_posix())
                    if target.is_dir():
                        for child in target.rglob("*"):
                            if child.is_file():
                                candidate_repo_rels.add(
                                    child.resolve().relative_to(resolved_root).as_posix()
                                )

    ignored = _git_ignored_set(resolved_root, candidate_repo_rels)
    errors: list[str] = []

    for md_file, rel_file, links, plain_lines in parsed:
        in_site_docs = (
            resolved_docs is not None and md_file.resolve().is_relative_to(resolved_docs)
        )
        if ban_docs_reference and (rel_file == "README.md" or in_site_docs):
            for lineno, line in plain_lines:
                if _DOCS_REF_RE.search(line):
                    errors.append(
                        f"{rel_file}:{lineno}: references deleted docs/reference path: {line.strip()}"
                    )

        for lineno, raw in links:
            url, had_trailing_slash = _clean_link_target(raw)
            if not url or url.startswith(("mailto:", "tel:", "#")):
                continue

            if url.rstrip("/").lower() in ("https://github.com", "http://github.com"):
                errors.append(
                    f"{rel_file}:{lineno}: bare placeholder GitHub URL ({raw.strip()})"
                )
                continue

            gh = _GH_SELF_RE.match(url)
            if gh:
                kind, branch, raw_subpath = gh.group(1).lower(), gh.group(2), gh.group(3)
                if branch != "main":
                    errors.append(
                        f"{rel_file}:{lineno}: GitHub self-link must target branch 'main', got {branch!r} ({raw.strip()})"
                    )
                    continue
                subpath = raw_subpath.rstrip("/")
                target = (resolved_root / subpath).resolve()
                if not target.is_relative_to(resolved_root):
                    errors.append(f"{rel_file}:{lineno}: escapes repo root: {raw.strip()}")
                    continue
                rel_target = target.relative_to(resolved_root).as_posix()
                if rel_target in ignored:
                    errors.append(
                        f"{rel_file}:{lineno}: GitHub self-link targets gitignored path {rel_target}"
                    )
                elif kind == "blob":
                    if not target.is_file():
                        errors.append(
                            f"{rel_file}:{lineno}: dead GitHub blob/main link -> missing file {subpath}"
                        )
                elif kind == "tree":
                    if not target.is_dir() or not _dir_has_non_ignored_file(
                        resolved_root, target, ignored
                    ):
                        errors.append(
                            f"{rel_file}:{lineno}: dead GitHub tree/main link -> missing/empty dir {subpath}"
                        )
                continue

            if url.startswith(("http://", "https://")):
                continue

            if url.startswith("/"):
                if in_site_docs and resolved_docs is not None:
                    if not _route_exists(resolved_docs, site_dir, url):
                        errors.append(
                            f"{rel_file}:{lineno}: dead site internal route {url!r}"
                        )
                else:
                    errors.append(
                        f"{rel_file}:{lineno}: root-relative path {url!r} is invalid outside site docs"
                    )
                continue

            target = (md_file.parent / url).resolve()
            if not target.is_relative_to(resolved_root):
                errors.append(f"{rel_file}:{lineno}: relative link escapes repo root: {url!r}")
                continue
            rel_target = target.relative_to(resolved_root).as_posix()
            if rel_target in ignored:
                errors.append(
                    f"{rel_file}:{lineno}: relative link targets gitignored path {rel_target}"
                )
            elif had_trailing_slash:
                if not target.is_dir() or not _dir_has_non_ignored_file(
                    resolved_root, target, ignored
                ):
                    errors.append(
                        f"{rel_file}:{lineno}: dead directory link -> {rel_target}/"
                    )
            elif not target.exists():
                errors.append(
                    f"{rel_file}:{lineno}: dead relative link -> missing {rel_target}"
                )

    return errors


def test_markdown_links_integrity() -> None:
    files = _iter_repo_markdown_files(REPO_ROOT)
    assert files, "expected README.md / site docs markdown files"
    errors = validate_markdown_files(REPO_ROOT, files, docs_root=SITE_DOCS_ROOT)
    assert not errors, (
        f"Found {len(errors)} markdown link / docs/reference integrity violation(s):\n  "
        + "\n  ".join(errors)
    )


def test_no_residual_docs_reference_directory() -> None:
    docs_ref = REPO_ROOT / "docs" / "reference"
    residual = sorted(str(p.relative_to(REPO_ROOT)) for p in docs_ref.rglob("*") if p.is_file()) if docs_ref.exists() else []
    assert not residual, f"Residual files under docs/reference/ must be cleaned up: {residual}"


def test_link_validator_catches_synthetic_violations(tmp_path: Path) -> None:
    docs_dir = tmp_path / "site" / "src" / "content" / "docs" / "101"
    docs_dir.mkdir(parents=True)
    (tmp_path / "LICENSE").write_text("GPL", encoding="utf-8")
    (docs_dir / "ok.md").write_text("# OK\n", encoding="utf-8")
    (tmp_path / "README.md").write_text(
        "[good](./LICENSE)\n[bad](./MISSING.md)\n",
        encoding="utf-8",
    )
    (docs_dir / "page.md").write_text(
        "[stub](https://github.com/)\n"
        "[bad-gh](https://github.com/ChenyqThu/MailAgent/blob/main/NO_SUCH.md)\n"
        "[bad-route](/101/no-such-page/)\n"
        "[good-route](/101/ok/)\n"
        "```\n[ignored-in-fence](./MISSING_IN_FENCE.md)\n```\n",
        encoding="utf-8",
    )

    errors = validate_markdown_files(
        tmp_path,
        [tmp_path / "README.md", docs_dir / "page.md"],
        docs_root=tmp_path / "site" / "src" / "content" / "docs",
    )
    assert len(errors) == 4
    joined = "\n".join(errors)
    assert "MISSING.md" in joined
    assert "bare placeholder GitHub URL" in joined
    assert "NO_SUCH.md" in joined
    assert "/101/no-such-page/" in joined
    assert "MISSING_IN_FENCE.md" not in joined
