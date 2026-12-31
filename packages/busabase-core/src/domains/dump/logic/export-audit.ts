import "server-only";

import { getDb } from "../../../db";
import { insertHourlyAuditEvent } from "../../../logic/audit-writer";

/**
 * Somebody copied the space out, whatever each person may see of it.
 *
 * Written before the first row leaves, and not swallowed when it fails: this is
 * the only trace of it. A backup asks table by table and starts over after a
 * dropped connection, so it is written down once an hour, not once a table.
 */
export const recordDataExport = async (): Promise<void> =>
  insertHourlyAuditEvent(await getDb(), { action: "space.data_exported" });
