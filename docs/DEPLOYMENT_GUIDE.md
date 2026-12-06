# ProcureFlow AI — Deployment & Operations Guide

This guide covers deploying ProcureFlow AI in **Local / Staging Mode (embedded PGlite)** and **Production Mode (Docker Compose + PostgreSQL 16)**, along with migrations, seeding, backup/restore verification, and rollback procedures.

---

## 1. Prerequisites

| Environment | Required Software |
| --- | --- |
| **Local / Staging (PGlite)** | Node.js `22.x`, npm `10+` |
| **Production (Docker Compose)** | Docker Engine `24+`, Docker Compose `v2+`, `bash`, `gzip`, `sha256sum` (or `shasum`) |

---

## 2. Environment Variables Reference

Copy [`.env.example`](../.env.example) to `.env` before starting:

| Variable | Default / Example | Required in Prod | Description |
| --- | --- | :-: | --- |
| `DB_MODE` | `pglite` (local) / `postgres` (prod) | Yes | Selects `@electric-sql/pglite` or `pg` (`PostgreSQL 16`) in `src/server/db/client.ts` |
| `PGLITE_DATA_DIR` | `./.data/pglite` | No | Filesystem directory for PGlite (`memory://` for ephemeral tests) |
| `DATABASE_URL` | `postgresql://procureflow:...@postgres:5432/procureflow` | Yes (`postgres`) | PostgreSQL connection string used when `DB_MODE=postgres` |
| `SESSION_SECRET` | `openssl rand -hex 32` (>= 16 chars) | **Yes** | HS256 JWT signing key; production throws `500` if unset or `< 16` chars |
| `CSRF_SECRET` | `openssl rand -hex 32` | **Yes** | Dedicated secret for CSRF token configuration |
| `NODE_ENV` | `development` / `production` | Yes | Enables `Secure` cookies and enforces production `SESSION_SECRET` |
| `APP_URL` | `http://localhost:3000` | Yes | Public base URL of the deployment |
| `RATE_LIMIT_WINDOW_MS` | `60000` | No | Sliding-window duration (ms) for auth rate limiting |
| `RATE_LIMIT_MAX_REQUESTS` | `120` | No | Max requests per window configuration |
| `OPENAI_API_KEY` | *(empty)* | No | Optional external LLM key; if unset, Copilot uses deterministic RBAC query engine |
| `GEMINI_API_KEY` | *(empty)* | No | Optional Gemini key; if unset, Copilot uses deterministic RBAC query engine |
| `POSTGRES_USER` | `procureflow` | Compose | PostgreSQL database user for `docker/docker-compose.yml` |
| `POSTGRES_PASSWORD` | *(strong password)* | Compose | PostgreSQL password for `docker/docker-compose.yml` |
| `POSTGRES_DB` | `procureflow` | Compose | PostgreSQL database name for `docker/docker-compose.yml` |
| `POSTGRES_PORT` | `5432` | No | Host port exposed for PostgreSQL |
| `APP_PORT` | `3000` | No | Host port exposed for Next.js application |

Generate strong production secrets before deploying:
```bash
openssl rand -hex 32   # Use output for SESSION_SECRET
openssl rand -hex 32   # Use output for CSRF_SECRET
openssl rand -hex 24   # Use output for POSTGRES_PASSWORD
```

---

## 3. Mode 1: Local / Staging Mode (Embedded PGlite)

Embedded PGlite runs PostgreSQL inside Node.js without external database containers, making it ideal for local development, staging previews, and CI verification.

1. **Configure `.env`**:
   ```bash
   cp .env.example .env
   ```
   Ensure `DB_MODE=pglite` and `PGLITE_DATA_DIR=./.data/pglite`.

2. **Install dependencies and apply SQL migrations**:
   ```bash
   npm ci
   npm run db:migrate
   ```

3. **Seed demo tenants, roles, users, and master data** *(optional for staging pilots)*:
   ```bash
   npm run db:seed
   ```

4. **Start the application**:
   ```bash
   # Development server with hot reload
   npm run dev

   # OR Production-like local staging build
   npm run build
   npm run start
   ```

5. **Run verification checks**:
   ```bash
   npm run typecheck
   npm test
   curl -s http://localhost:3000/api/v1/health
   ```

---

## 4. Mode 2: Production Mode (Docker Compose + PostgreSQL 16)

The production stack in [`docker/docker-compose.yml`](../docker/docker-compose.yml) runs:
- **`postgres`** (`postgres:16-alpine`) with persistent named volume `procureflow_pgdata`, `./backups:/backups` mount, and `pg_isready` healthcheck.
- **`app`** (multi-stage Node 22 Alpine image from [`docker/Dockerfile`](../docker/Dockerfile)) running as non-root user `nextjs` (`uid 1001`) on port `3000`, waiting for `postgres` to report `service_healthy`, with a built-in `HEALTHCHECK` against `GET /api/v1/health`.

### Step-by-Step Production Deployment

1. **Prepare `.env` in `docker/` (or export variables in shell)**:
   ```bash
   cat <<'EOF' > docker/.env
   POSTGRES_USER=procureflow
   POSTGRES_PASSWORD=REPLACE_WITH_STRONG_RANDOM_PASSWORD
   POSTGRES_DB=procureflow
   POSTGRES_PORT=5432
   APP_PORT=3000
   APP_URL=https://procureflow.yourcompany.com
   SESSION_SECRET=REPLACE_WITH_64_CHAR_HEX_SECRET
   CSRF_SECRET=REPLACE_WITH_64_CHAR_HEX_SECRET
   EOF
   ```

2. **Build and start the stack**:
   ```bash
   docker compose -f docker/docker-compose.yml --env-file docker/.env up -d --build
   ```

3. **Verify container health**:
   ```bash
   docker compose -f docker/docker-compose.yml ps
   curl -fsS http://localhost:3000/api/v1/health
   ```
   Expected response (`dbMode: "postgres"`):
   ```json
   {
     "success": true,
     "data": {
       "status": "healthy",
       "service": "procureflow-ai",
       "dbMode": "postgres",
       "timestamp": "..."
     }
   }
   ```

4. **Run database migrations explicitly** *(also auto-executed idempotently by `ensureMigrated()`)*:
   ```bash
   docker compose -f docker/docker-compose.yml exec app npm run db:migrate
   ```

5. **Optionally seed pilot demo tenants (`AlphaCorp` & `BetaIndustries`)**:
   > **Warning:** Only run `db:seed` in pilot/demo environments, or rotate/disable demo accounts immediately in production.
   ```bash
   docker compose -f docker/docker-compose.yml exec app npm run db:seed
   ```

---

## 5. Backup & Restore Procedures

### 5.1 Automated Backup ([`docker/backup.sh`](../docker/backup.sh))
`backup.sh` creates a timestamped gzipped `pg_dump` (`--clean --if-exists --no-owner --no-privileges`), verifies gzip integrity (`gzip -t`), generates and validates a `.sha256` checksum file, and prunes backups older than `RETENTION_DAYS` (default `14`).

```bash
chmod +x docker/backup.sh docker/restore.sh
./docker/backup.sh
```
Custom retention or destination directory:
```bash
BACKUP_DIR=/var/backups/procureflow RETENTION_DAYS=30 ./docker/backup.sh
```
Output files:
- `docker/backups/procureflow_procureflow_YYYYMMDDTHHMMSSZ.sql.gz`
- `docker/backups/procureflow_procureflow_YYYYMMDDTHHMMSSZ.sql.gz.sha256`

Schedule daily backups via host `cron`:
```cron
0 2 * * * cd /opt/procureflow-ai && ./docker/backup.sh >> /var/log/procureflow-backup.log 2>&1
```

### 5.2 Verified Restore ([`docker/restore.sh`](../docker/restore.sh))
`restore.sh` performs:
1. **Pre-flight SHA-256 checksum & gzip verification** (aborts immediately on mismatch).
2. **Pre-restore safety snapshot** (`pre_restore_<db>_<timestamp>.sql.gz` + `.sha256`) before overwriting data.
3. **Role guard** ensuring `procureflow_app` exists.
4. **Transactional SQL restore** (`psql -v ON_ERROR_STOP=1`).
5. **Post-restore verification** querying row counts (`tenants`, `users`, `requisitions`, `purchase_orders`, `audit_logs`) and confirming RLS-enabled tables in `pg_class`.

```bash
# Interactive confirmation (prompts for "RESTORE")
./docker/restore.sh docker/backups/procureflow_procureflow_20261206T020000Z.sql.gz

# Non-interactive automation
./docker/restore.sh docker/backups/procureflow_procureflow_20261206T020000Z.sql.gz --yes
```

---

## 6. Rollback Procedure

### 6.1 Database Rollback (Undo a Failed Restore or Bad Migration)
Every run of `docker/restore.sh` automatically saves a pre-restore snapshot before modifying the database. To roll back:
1. Stop the application container so no new writes occur:
   ```bash
   docker compose -f docker/docker-compose.yml stop app
   ```
2. Restore the pre-restore snapshot printed by `restore.sh` (or your previous verified backup):
   ```bash
   ./docker/restore.sh docker/backups/pre_restore_procureflow_<TIMESTAMP>.sql.gz --yes
   ```
3. Start the application container and verify `/api/v1/health`:
   ```bash
   docker compose -f docker/docker-compose.yml start app
   curl -fsS http://localhost:3000/api/v1/health
   ```

### 6.2 Application Release Rollback
1. Tag stable release images prior to upgrades (`docker tag procureflow-app:latest procureflow-app:prev-stable`).
2. If a new deployment fails healthchecks:
   ```bash
   git checkout <previous-known-good-commit>
   docker compose -f docker/docker-compose.yml --env-file docker/.env up -d --build app
   curl -fsS http://localhost:3000/api/v1/health
   ```
3. If schema changes were applied during the failed release, combine with **Section 6.1** using the backup taken immediately before deployment.
