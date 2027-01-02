import { turnJitOff } from "./jit-off";
import { buildLargeIndexes, dropRetiredIndexes, type LargeIndex } from "./large-indexes";
import { createGuardedPostgresClient, resolveDatabaseRuntimeConfig } from "./replicas";

/**
 * What the PostgreSQL an app is configured with needs before the migrations of a deploy:
 * no JIT compiler, and the indexes on large tables, which a migration could only build
 * while nobody saves anything.
 */
export const preparePostgres = async (
  indexes: LargeIndex[] = [],
  retiredIndexes: string[] = [],
): Promise<void> => {
  const config = resolveDatabaseRuntimeConfig();
  // PGlite has one connection: there is nobody else to keep waiting.
  if (config.mode !== "postgres") return;
  const sql = createGuardedPostgresClient(config.primaryUrl, { max: 1 });
  try {
    await turnJitOff(sql);
    await dropRetiredIndexes(sql, { names: retiredIndexes });
    await buildLargeIndexes(sql, { indexes });
  } finally {
    await sql.end();
  }
};
