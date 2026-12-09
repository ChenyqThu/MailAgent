#!/usr/bin/env bash
# 从 db_safety.py 生成的 VACUUM INTO 滚动备份恢复损坏的 SQLite 数据库。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA_ROOT=""
STEM="sync_store"
BACKUP_FILE=""
LIST_ONLY=0
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage: scripts/restore-db-backup.sh [options]

Options:
  --data-root <DIR>   Override DATA_ROOT (default: $MAILAGENT_DATA_ROOT, repo root if
                      data/backups exists, or ~/Library/Application Support/mailagent-frontend)
  --stem <NAME>       Database stem: sync_store (default), agent_config, or ai_chat
  --backup <FILE>     Specific backup .db path (default: newest <stem>-*.db in data/backups/)
  --list              List available backups and exit
  --dry-run           Verify backup PRAGMA quick_check and print plan without modifying files
  -h, --help          Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --data-root)
      DATA_ROOT="${2:-}"
      shift 2
      ;;
    --stem)
      STEM="${2:-}"
      shift 2
      ;;
    --backup)
      BACKUP_FILE="${2:-}"
      shift 2
      ;;
    --list)
      LIST_ONLY=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

case "$STEM" in
  sync_store|agent_config|ai_chat) ;;
  *)
    echo "Unsupported --stem '$STEM' (expected sync_store, agent_config, or ai_chat)" >&2
    exit 2
    ;;
esac

if [[ -z "$DATA_ROOT" ]]; then
  if [[ -n "${MAILAGENT_DATA_ROOT:-}" ]]; then
    DATA_ROOT="$MAILAGENT_DATA_ROOT"
  elif [[ -d "$ROOT/data/backups" ]]; then
    DATA_ROOT="$ROOT"
  else
    DATA_ROOT="$HOME/Library/Application Support/mailagent-frontend"
  fi
fi

DATA_DIR="$DATA_ROOT/data"
BACKUPS_DIR="$DATA_DIR/backups"
TARGET_DB="$DATA_DIR/${STEM}.db"
MARKER_FILE="$DATA_DIR/db_integrity_failure.json"

if [[ "$LIST_ONLY" -eq 1 ]]; then
  if [[ ! -d "$BACKUPS_DIR" ]]; then
    echo "No backups directory at: $BACKUPS_DIR"
    exit 0
  fi
  echo "Backups in $BACKUPS_DIR (stem=$STEM):"
  found="$(find "$BACKUPS_DIR" -maxdepth 1 -type f -name "${STEM}-*.db" | sort -r || true)"
  if [[ -z "$found" ]]; then
    echo "  (none)"
  else
    while IFS= read -r item; do
      ls -lh "$item"
    done <<< "$found"
  fi
  exit 0
fi

if ! command -v sqlite3 >/dev/null 2>&1; then
  echo "sqlite3 command not found on PATH" >&2
  exit 1
fi

if [[ -z "$BACKUP_FILE" ]]; then
  if [[ ! -d "$BACKUPS_DIR" ]]; then
    echo "Backups directory not found: $BACKUPS_DIR" >&2
    exit 1
  fi
  BACKUP_FILE="$(find "$BACKUPS_DIR" -maxdepth 1 -type f -name "${STEM}-*.db" | sort -r | head -n 1 || true)"
fi

if [[ -z "$BACKUP_FILE" || ! -f "$BACKUP_FILE" ]]; then
  echo "No backup file found for stem '$STEM' under $BACKUPS_DIR" >&2
  exit 1
fi

if [[ -e "$TARGET_DB" ]] && command -v lsof >/dev/null 2>&1; then
  if lsof "$TARGET_DB" >/dev/null 2>&1; then
    echo "Refusing to restore while $TARGET_DB is open by a running process." >&2
    echo "Quit MailAgent.app or run 'pm2 stop mail-sync' first." >&2
    exit 1
  fi
fi

BACKUP_CHECK="$(sqlite3 "$BACKUP_FILE" "PRAGMA quick_check")"
if [[ "$BACKUP_CHECK" != "ok" ]]; then
  echo "Backup failed PRAGMA quick_check ($BACKUP_FILE): $BACKUP_CHECK" >&2
  exit 1
fi

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "[dry-run] data_root=$DATA_ROOT"
  echo "[dry-run] backup=$BACKUP_FILE (PRAGMA quick_check=ok)"
  echo "[dry-run] target=$TARGET_DB"
  echo "[dry-run] would archive existing target DB, remove stale -wal/-shm, copy backup, verify quick_check, and clear $MARKER_FILE if all critical DBs pass"
  exit 0
fi

mkdir -p "$DATA_DIR"
if [[ -e "$TARGET_DB" ]]; then
  CORRUPT_ARCHIVE="${TARGET_DB}.corrupt.$(date +%Y%m%d-%H%M%S)"
  mv "$TARGET_DB" "$CORRUPT_ARCHIVE"
  echo "Archived existing DB -> $CORRUPT_ARCHIVE"
fi

# VACUUM INTO produces a standalone non-WAL snapshot; stale WAL/SHM from the corrupt DB must be removed.
rm -f "${TARGET_DB}-wal" "${TARGET_DB}-shm"

TMP_RESTORE="${TARGET_DB}.restoring.$$"
cp "$BACKUP_FILE" "$TMP_RESTORE"
mv -f "$TMP_RESTORE" "$TARGET_DB"

TARGET_CHECK="$(sqlite3 "$TARGET_DB" "PRAGMA quick_check")"
if [[ "$TARGET_CHECK" != "ok" ]]; then
  echo "Restored DB failed PRAGMA quick_check: $TARGET_CHECK" >&2
  exit 1
fi

if [[ -f "$MARKER_FILE" ]]; then
  all_ok=1
  for stem in sync_store agent_config ai_chat; do
    candidate="$DATA_DIR/${stem}.db"
    if [[ -f "$candidate" ]]; then
      if [[ "$(sqlite3 "$candidate" "PRAGMA quick_check" 2>/dev/null || echo failed)" != "ok" ]]; then
        all_ok=0
        echo "Warning: $candidate still fails PRAGMA quick_check; keeping $MARKER_FILE" >&2
      fi
    fi
  done
  if [[ "$all_ok" -eq 1 ]]; then
    rm -f "$MARKER_FILE"
    echo "Cleared integrity marker -> $MARKER_FILE"
  fi
fi

echo "Restored $TARGET_DB from $BACKUP_FILE (PRAGMA quick_check=ok)"
