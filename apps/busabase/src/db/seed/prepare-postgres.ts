import { LARGE_INDEXES, RETIRED_INDEXES } from "busabase-core/db/large-indexes";
import { preparePostgres } from "openlib/db/prepare-postgres";

/** First step of `db:migrate:deploy`. */
preparePostgres(LARGE_INDEXES, RETIRED_INDEXES).catch((error) => {
  console.error("[Busabase] PostgreSQL is not ready for the migrations", error);
  process.exitCode = 1;
});
