import type { RecordVO } from "busabase-contract/types";
import { useLinkedRecords } from "busabase-core/dashboard/use-linked-records";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";

interface LinkedRecordsValue {
  byId: ReadonlyMap<string, RecordVO>;
  isPending: boolean;
}

const LinkedRecordsContext = createContext<LinkedRecordsValue | null>(null);

function useLoadedLinkedRecords(ids: readonly string[], enabled: boolean): LinkedRecordsValue {
  const api = useBusabaseOrpc();
  // The same loader as the web grid: one `records.getMany` per 100 ids, older
  // servers fall back to per-id reads, and every loaded record is seeded into its
  // `records.get` cache so tapping a chip opens the record without a second wait.
  const { records, isPending } = useLinkedRecords({
    ids,
    orpc: api?.orpc,
    enabled: enabled && Boolean(api) && ids.length > 0,
  });
  return useMemo(
    () => ({ byId: new Map(records.map((record) => [record.id, record])), isPending }),
    [records, isPending],
  );
}

/**
 * Loads every linked record a screen shows (a table page, one record's fields)
 * in one batch, so each relation cell below reads titles from memory.
 */
export function LinkedRecordsProvider({
  ids,
  children,
}: {
  ids: readonly string[];
  children: ReactNode;
}) {
  const value = useLoadedLinkedRecords(ids, true);
  return <LinkedRecordsContext.Provider value={value}>{children}</LinkedRecordsContext.Provider>;
}

/**
 * The linked records for one relation cell: from the screen's provider when
 * there is one, otherwise loaded for this cell alone (e.g. a change-request diff).
 */
export function useLinkedRecordsFor(ids: readonly string[]): LinkedRecordsValue {
  const shared = useContext(LinkedRecordsContext);
  const own = useLoadedLinkedRecords(ids, shared === null);
  return shared ?? own;
}
