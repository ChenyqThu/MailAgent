# AGENTS.md

MailAgent: macOS email/calendar sync desktop app (`frontend/` Electron + React + TS) and local backend (`src/` Python + FastAPI + SQLite, `site/` Astro docs).

- macOS has no `sudo`; do not run interactive commands.
- Service health check: `./scripts/health-check.sh`
- UI work (new features, polish, migration, copy): read `frontend/DESIGN.md` first and follow it; it is the single UI standard.
- Verify backend changes: `./venv/bin/python -m pytest tests/config tests/agent_eval -q`
- Verify frontend changes: `pnpm --dir frontend typecheck && pnpm --dir frontend lint` and `(cd frontend && ./node_modules/.bin/vitest run <files>)`
