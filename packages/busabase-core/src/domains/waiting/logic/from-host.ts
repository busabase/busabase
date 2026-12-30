import "server-only";

/**
 * What only the host knows about: who asks for access or wants to join, who
 * invited them, and what of theirs broke or is about to run out.
 */

import type { BusabaseHostWaitingItem } from "../../../context";
import type { WaitingEntry, WaitingText } from "./types";

export const toEntries = (items: readonly BusabaseHostWaitingItem[]): WaitingEntry[] => {
  const byId = new Map(items.map((item) => [item.id, item]));
  const describe: WaitingEntry["describe"] = async (_db, ids) =>
    new Map(
      ids.flatMap((id): [string, WaitingText][] => {
        const item = byId.get(id);
        if (!item) return [];
        const { agentMay, askFirst, endsAt, from, href, place, text, url, what } = item;
        return [
          [
            id,
            {
              what,
              from,
              via: null,
              text,
              place,
              dueAt: endsAt?.toISOString().slice(0, 10) ?? null,
              endsAt: endsAt?.toISOString() ?? null,
              href,
              url,
              agentMay,
              askFirst,
              comment: null,
              task: null,
            },
          ],
        ];
      }),
    );
  return items.map(({ from, id, kind, since, urgent = false }) => ({
    kind,
    id,
    personId: from?.id ?? null,
    since,
    urgent,
    describe,
  }));
};
