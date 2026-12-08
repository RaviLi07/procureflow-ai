import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite, type PgliteDatabase } from "drizzle-orm/pglite";
import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { sql } from "drizzle-orm";
import fs from "node:fs";
import path from "node:path";
import * as schema from "./schema";
import type { RoleKey } from "@/lib/contracts/enums";

export type AppDatabase = PgliteDatabase<typeof schema> | NodePgDatabase<typeof schema>;

export interface TenantDbContext {
  tenantId: string;
  role: RoleKey;
  supplierId?: string | null;
}

const globalForDb = globalThis as unknown as {
  __procureflowDb?: AppDatabase;
  __procureflowPglite?: PGlite;
  __procureflowPool?: Pool;
  __procureflowMigrated?: boolean;
  __procureflowMigrationPromise?: Promise<AppDatabase>;
  __procureflowPgliteQueue?: Promise<unknown>;
};

function runSerializedPglite<T>(task: () => Promise<T>): Promise<T> {
  const prev = globalForDb.__procureflowPgliteQueue ?? Promise.resolve();
  const next = prev.then(task, task);
  globalForDb.__procureflowPgliteQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function resolveDataDir(): string {
  const configured = process.env.PGLITE_DATA_DIR;
  if (configured === "memory://") return "memory://";
  const dir = path.resolve(process.cwd(), configured || ".data/pglite");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getDbMode(): "postgres" | "pglite" {
  return process.env.DB_MODE === "postgres" && process.env.DATABASE_URL ? "postgres" : "pglite";
}

export async function getRawExecutor(): Promise<{
  exec: (query: string) => Promise<void>;
  db: AppDatabase;
}> {
  if (getDbMode() === "postgres") {
    if (!globalForDb.__procureflowPool) {
      globalForDb.__procureflowPool = new Pool({
        connectionString: process.env.DATABASE_URL,
        max: 20,
      });
    }
    if (!globalForDb.__procureflowDb) {
      globalForDb.__procureflowDb = drizzlePg(globalForDb.__procureflowPool, { schema });
    }
    return {
      exec: async (query: string) => {
        await globalForDb.__procureflowPool!.query(query);
      },
      db: globalForDb.__procureflowDb,
    };
  }

  if (!globalForDb.__procureflowPglite) {
    const dataDir = resolveDataDir();
    globalForDb.__procureflowPglite =
      dataDir === "memory://" ? new PGlite() : new PGlite(dataDir);
    await globalForDb.__procureflowPglite.waitReady;
  }
  if (!globalForDb.__procureflowDb) {
    globalForDb.__procureflowDb = drizzlePglite(globalForDb.__procureflowPglite, { schema });
  }
  return {
    exec: async (query: string) => {
      await globalForDb.__procureflowPglite!.exec(query);
    },
    db: globalForDb.__procureflowDb,
  };
}

export async function ensureMigrated(): Promise<AppDatabase> {
  if (globalForDb.__procureflowMigrated && globalForDb.__procureflowDb) {
    return globalForDb.__procureflowDb;
  }

  if (!globalForDb.__procureflowMigrationPromise) {
    globalForDb.__procureflowMigrationPromise = (async () => {
      const { exec, db } = await getRawExecutor();
      if (!globalForDb.__procureflowMigrated) {
        let alreadyApplied = false;
        try {
          const check = await db.execute(
            sql`SELECT (to_regclass('public.tenants') IS NOT NULL AND EXISTS(SELECT 1 FROM pg_proc WHERE proname = 'app_next_doc_number')) AS ready`
          );
          const rows = (check as unknown as { rows?: Array<{ ready: boolean }> }).rows ?? [];
          alreadyApplied = Boolean(rows[0]?.ready);
        } catch {
          alreadyApplied = false;
        }

        if (!alreadyApplied) {
          const migrationsDir = path.resolve(process.cwd(), "src/server/db/migrations");
          const files = fs
            .readdirSync(migrationsDir)
            .filter((f) => f.endsWith(".sql"))
            .sort();
          for (const file of files) {
            const content = fs.readFileSync(path.join(migrationsDir, file), "utf8");
            await exec(content);
          }
        }
        globalForDb.__procureflowMigrated = true;
      }
      return db;
    })().catch((err) => {
      globalForDb.__procureflowMigrationPromise = undefined;
      throw err;
    });
  }

  return globalForDb.__procureflowMigrationPromise;
}

export async function resetDbSingletonForTests(): Promise<void> {
  if (globalForDb.__procureflowPglite) {
    await globalForDb.__procureflowPglite.close();
  }
  if (globalForDb.__procureflowPool) {
    await globalForDb.__procureflowPool.end();
  }
  globalForDb.__procureflowDb = undefined;
  globalForDb.__procureflowPglite = undefined;
  globalForDb.__procureflowPool = undefined;
  globalForDb.__procureflowMigrated = false;
  globalForDb.__procureflowMigrationPromise = undefined;
  globalForDb.__procureflowPgliteQueue = undefined;
}

export async function withSystemDb<T>(fn: (tx: AppDatabase) => Promise<T>): Promise<T> {
  const execTx = async () => {
    const db = await ensureMigrated();
    return (db as PgliteDatabase<typeof schema>).transaction(async (tx) => {
      return fn(tx as unknown as AppDatabase);
    });
  };

  if (getDbMode() === "pglite") {
    return runSerializedPglite(execTx);
  }
  return execTx();
}

export async function withTenantContext<T>(
  ctx: TenantDbContext,
  fn: (tx: AppDatabase) => Promise<T>
): Promise<T> {
  const execTx = async () => {
    const db = await ensureMigrated();
    return (db as PgliteDatabase<typeof schema>).transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL ROLE procureflow_app`);
      await tx.execute(
        sql`SELECT
          set_config('app.current_tenant_id', ${ctx.tenantId}, true),
          set_config('app.current_role', ${ctx.role}, true),
          set_config('app.current_supplier_id', ${ctx.supplierId ?? ""}, true)`
      );
      return fn(tx as unknown as AppDatabase);
    });
  };

  if (getDbMode() === "pglite") {
    return runSerializedPglite(execTx);
  }
  return execTx();
}
