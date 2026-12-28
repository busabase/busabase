import type { WaitingItemVO } from "busabase-contract/domains/waiting/types";
import type { getDb } from "../../../db";

export type Db = Awaited<ReturnType<typeof getDb>>;

/** One waiting thing, as much of it as is needed to count and order them. */
export interface WaitingEntry {
  kind: string;
  id: string;
  /** Who is behind it. */
  authorId: string;
  since: Date;
  /** Due today or before. */
  urgent: boolean;
  /** Looks up the rest. Only called for what is shown, with all of its kind at once. */
  describe: (db: Db, ids: readonly string[]) => Promise<ReadonlyMap<string, WaitingItemVO>>;
}
