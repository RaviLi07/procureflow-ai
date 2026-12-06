import { ensureMigrated } from "./client";

async function main() {
  await ensureMigrated();
  console.log("ProcureFlow AI migrations applied successfully.");
  process.exit(0);
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
