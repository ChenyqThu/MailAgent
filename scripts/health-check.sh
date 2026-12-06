#!/usr/bin/env bash
# 可执行服务健康巡检脚本（替代原 /health 与 /debug prose skill）。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DB="${SYNC_STORE_DB_PATH:-$ROOT/data/sync_store.db}"

echo "=== PM2 mail-sync ==="
if command -v pm2 >/dev/null 2>&1; then
  pm2 status mail-sync || true
  echo "=== Recent errors (last 50 lines) ==="
  pm2 logs mail-sync --lines 50 --nostream 2>&1 | grep -iE 'error|critical|exception|traceback' | tail -n 15 || echo "(none)"
else
  echo "pm2 not installed"
fi

echo "=== SQLite queue summary ($DB) ==="
if [[ -f "$DB" ]] && command -v sqlite3 >/dev/null 2>&1; then
  sqlite3 "$DB" "SELECT sync_status, COUNT(*) FROM email_metadata GROUP BY sync_status ORDER BY COUNT(*) DESC;"
  sqlite3 "$DB" "SELECT internal_id, subject, sync_error, retry_count FROM email_metadata WHERE sync_status='dead_letter' LIMIT 10;"
else
  echo "db or sqlite3 unavailable"
fi
