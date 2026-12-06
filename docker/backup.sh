#!/usr/bin/env bash
# ==============================================================================
# ProcureFlow AI - Production PostgreSQL Backup Script
# Creates a timestamped gzipped pg_dump archive with SHA-256 checksum
# verification and optional retention pruning.
#
# Usage:
#   ./docker/backup.sh
#   BACKUP_DIR=/var/backups/procureflow RETENTION_DAYS=30 ./docker/backup.sh
#   DATABASE_URL="postgresql://..." ./docker/backup.sh
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_FILE="${COMPOSE_FILE:-${SCRIPT_DIR}/docker-compose.yml}"
BACKUP_DIR="${BACKUP_DIR:-${SCRIPT_DIR}/backups}"
POSTGRES_USER="${POSTGRES_USER:-procureflow}"
POSTGRES_DB="${POSTGRES_DB:-procureflow}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_FILE="${BACKUP_DIR}/procureflow_${POSTGRES_DB}_${TIMESTAMP}.sql.gz"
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

mkdir -p "$BACKUP_DIR"

echo "[1/4] Starting PostgreSQL backup at ${TIMESTAMP}..."
if [[ -n "${DATABASE_URL:-}" ]] && command -v pg_dump >/dev/null 2>&1; then
  pg_dump "$DATABASE_URL" \
    --format=plain \
    --clean \
    --if-exists \
    --no-owner \
    --no-privileges \
    | gzip -9 > "$BACKUP_FILE"
else
  if ! command -v docker >/dev/null 2>&1; then
    echo "ERROR: Neither local pg_dump (with DATABASE_URL) nor docker is available." >&2
    exit 1
  fi
  docker compose -f "$COMPOSE_FILE" exec -T postgres \
    pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
      --format=plain \
      --clean \
      --if-exists \
      --no-owner \
      --no-privileges \
    | gzip -9 > "$BACKUP_FILE"
fi

echo "[2/4] Verifying gzip archive integrity..."
gzip -t "$BACKUP_FILE"

echo "[3/4] Generating and verifying SHA-256 checksum..."
sha256_write "$BACKUP_FILE" "$CHECKSUM_FILE"
sha256_verify "$CHECKSUM_FILE"

if [[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]] && [[ "$RETENTION_DAYS" -gt 0 ]]; then
  echo "[4/4] Pruning backups older than ${RETENTION_DAYS} days in ${BACKUP_DIR}..."
  find "$BACKUP_DIR" -maxdepth 1 -type f \( -name "procureflow_*.sql.gz" -o -name "procureflow_*.sql.gz.sha256" \) -mtime +"$RETENTION_DAYS" -delete
else
  echo "[4/4] Retention pruning skipped (RETENTION_DAYS=${RETENTION_DAYS})."
fi

BACKUP_SIZE="$(du -h "$BACKUP_FILE" | awk '{print $1}')"
echo ""
echo "Backup completed successfully."
echo "  Archive  : ${BACKUP_FILE} (${BACKUP_SIZE})"
echo "  Checksum : ${CHECKSUM_FILE}"
echo "  Restore  : ./docker/restore.sh \"${BACKUP_FILE}\""
