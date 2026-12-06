#!/usr/bin/env bash
# ==============================================================================
# ProcureFlow AI - Production PostgreSQL Restore & Verification Script
# Verifies SHA-256 checksum + archive integrity, creates a pre-restore safety
# snapshot for rollback, restores into PostgreSQL 16, and validates RLS/tables.
#
# Usage:
#   ./docker/restore.sh <path/to/backup.sql.gz> [--yes] [--skip-checksum]
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_FILE="${COMPOSE_FILE:-${SCRIPT_DIR}/docker-compose.yml}"
BACKUP_DIR="${BACKUP_DIR:-${SCRIPT_DIR}/backups}"
POSTGRES_USER="${POSTGRES_USER:-procureflow}"
POSTGRES_DB="${POSTGRES_DB:-procureflow}"

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <backup_file.sql.gz|backup_file.sql> [--yes] [--skip-checksum]" >&2
  exit 1
fi

BACKUP_FILE="$1"
shift

AUTO_CONFIRM=false
SKIP_CHECKSUM=false
for arg in "$@"; do
  case "$arg" in
    --yes|-y)
      AUTO_CONFIRM=true
      ;;
    --skip-checksum)
      SKIP_CHECKSUM=true
      ;;
    *)
      echo "ERROR: Unknown argument: $arg" >&2
      exit 1
      ;;
  esac
done

if [[ ! -f "$BACKUP_FILE" ]]; then
  echo "ERROR: Backup file not found: $BACKUP_FILE" >&2
  exit 1
fi

CHECKSUM_FILE="${BACKUP_FILE}.sha256"

sha256_write() {
  local target_file="$1"
  local checksum_out="$2"
  local dir_name
  local base_name
  dir_name="$(dirname "$target_file")"
  base_name="$(basename "$target_file")"
  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$dir_name" && sha256sum "$base_name" > "$(basename "$checksum_out")")
  elif command -v shasum >/dev/null 2>&1; then
    (cd "$dir_name" && shasum -a 256 "$base_name" > "$(basename "$checksum_out")")
  else
    echo "ERROR: Neither sha256sum nor shasum is installed." >&2
    exit 1
  fi
}

sha256_verify() {
  local checksum_file="$1"
  local dir_name
  local base_checksum
  dir_name="$(dirname "$checksum_file")"
  base_checksum="$(basename "$checksum_file")"
  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$dir_name" && sha256sum -c "$base_checksum")
  elif command -v shasum >/dev/null 2>&1; then
    (cd "$dir_name" && shasum -a 256 -c "$base_checksum")
  else
    echo "ERROR: Neither sha256sum nor shasum is installed." >&2
    exit 1
  fi
}

run_psql() {
  if [[ -n "${DATABASE_URL:-}" ]] && command -v psql >/dev/null 2>&1; then
    psql "$DATABASE_URL" -v ON_ERROR_STOP=1 "$@"
  else
    docker compose -f "$COMPOSE_FILE" exec -T postgres \
      psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 "$@"
  fi
}

run_pg_dump() {
  if [[ -n "${DATABASE_URL:-}" ]] && command -v pg_dump >/dev/null 2>&1; then
    pg_dump "$DATABASE_URL" --format=plain --clean --if-exists --no-owner --no-privileges
  else
    docker compose -f "$COMPOSE_FILE" exec -T postgres \
      pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=plain --clean --if-exists --no-owner --no-privileges
  fi
}

echo "[1/5] Validating backup checksum and archive integrity..."
if [[ "$SKIP_CHECKSUM" == "false" ]]; then
  if [[ ! -f "$CHECKSUM_FILE" ]]; then
    echo "ERROR: Checksum file missing: ${CHECKSUM_FILE}" >&2
    echo "Pass --skip-checksum only if you have independently verified the dump." >&2
    exit 1
  fi
  sha256_verify "$CHECKSUM_FILE"
else
  echo "WARNING: Checksum verification skipped per --skip-checksum."
fi

if [[ "$BACKUP_FILE" == *.gz ]]; then
  gzip -t "$BACKUP_FILE"
fi

if [[ "$AUTO_CONFIRM" == "false" ]]; then
  echo ""
  echo "WARNING: Restoring will overwrite existing objects in database '${POSTGRES_DB}'."
  echo "Backup source: ${BACKUP_FILE}"
  read -r -p "Type RESTORE to continue: " confirm_input
  if [[ "$confirm_input" != "RESTORE" ]]; then
    echo "Restore aborted."
    exit 1
  fi
fi

mkdir -p "$BACKUP_DIR"
ROLLBACK_TS="$(date -u +%Y%m%dT%H%M%SZ)"
ROLLBACK_FILE="${BACKUP_DIR}/pre_restore_${POSTGRES_DB}_${ROLLBACK_TS}.sql.gz"
ROLLBACK_CHECKSUM="${ROLLBACK_FILE}.sha256"

echo "[2/5] Creating pre-restore rollback snapshot: ${ROLLBACK_FILE}..."
run_pg_dump | gzip -9 > "$ROLLBACK_FILE"
gzip -t "$ROLLBACK_FILE"
sha256_write "$ROLLBACK_FILE" "$ROLLBACK_CHECKSUM"

echo "[3/5] Ensuring procureflow_app application role exists..."
run_psql -c "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'procureflow_app') THEN CREATE ROLE procureflow_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE; END IF; END \$\$;"

echo "[4/5] Restoring SQL dump into '${POSTGRES_DB}'..."
if [[ "$BACKUP_FILE" == *.gz ]]; then
  gunzip -c "$BACKUP_FILE" | run_psql
else
  cat "$BACKUP_FILE" | run_psql
fi

echo "[5/5] Running post-restore verification..."
run_psql -c "
  SELECT 'tenants' AS table_name, count(*)::bigint AS row_count FROM tenants
  UNION ALL
  SELECT 'users', count(*)::bigint FROM users
  UNION ALL
  SELECT 'requisitions', count(*)::bigint FROM requisitions
  UNION ALL
  SELECT 'purchase_orders', count(*)::bigint FROM purchase_orders
  UNION ALL
  SELECT 'audit_logs', count(*)::bigint FROM audit_logs;
"

run_psql -c "
  SELECT count(*)::int AS rls_enabled_tables
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity = true;
"

echo ""
echo "Restore completed and verified."
echo ""
echo "========================================================================"
echo "ROLLBACK INSTRUCTIONS (if you need to undo this restore):"
echo "  1. Stop the app container to prevent writes:"
echo "       docker compose -f \"${COMPOSE_FILE}\" stop app"
echo "  2. Restore the pre-restore snapshot created before this run:"
echo "       ./docker/restore.sh \"${ROLLBACK_FILE}\" --yes"
echo "  3. Restart the app container:"
echo "       docker compose -f \"${COMPOSE_FILE}\" start app"
echo "========================================================================"
