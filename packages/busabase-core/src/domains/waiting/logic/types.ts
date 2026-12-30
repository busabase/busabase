import type { WaitingItemVO } from "busabase-contract/domains/waiting/types";
import type { getDb } from "../../../db";

export type Db = Awaited<ReturnType<typeof getDb>>;

/** What a kind adds once a thing is shown; the rest comes from its entry and its space. */
export type WaitingText = Omit<
  WaitingItemVO,
  "kind" | "id" | "since" | "space" | "url" | "quiet" | "endsAt"
> & {
  /** Only for what runs out by itself. */
  endsAt?: string | null;
  /** Only when it does not open inside its space. */
  url?: string | null;
};

/** Looks up the rest. Only called for what is shown, with all of its kind at once. */
export type Describe<Item> = (db: Db, ids: readonly string[]) => Promise<ReadonlyMap<string, Item>>;

/** One thing, as much of it as is needed to count and order them. */
export interface WaitingEntry<Item = WaitingText> {
  kind: string;
  id: string;
  /** Who is behind it; null when nobody is. */
  personId: string | null;
  since: Date;
  /** Due today or before, or somebody is stuck already. */
  urgent: boolean;
  /** Under `youWaitFor`: the last thing that happened, when that is later than `since`. */
  lastEventAt?: Date | null;
  /** The task it was made for, which must not be listed next to it. */
  taskId?: string | null;
  describe: Describe<Item>;
}

/** The three lists, as one kind contributes to them. */
export interface WaitingLists<Entry = WaitingEntry> {
  needsYou: Entry[];
  youWaitFor: Entry[];
  answered: Entry[];
  /** Changes the caller may approve and nobody has. Told, and not counted as theirs. */
  openReviews?: number;
}

export const DAY_MS = 24 * 60 * 60_000;

/** Things of one kind looked at per call; a count is exact up to this many. */
export const MAX_PER_KIND = 200;
