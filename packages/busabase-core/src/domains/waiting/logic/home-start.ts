import "server-only";

import { listPersonalTasks } from "../../personal-tasks/logic/personal-tasks";
import { listTasks } from "../../tasks/logic/tasks";
import { type NextDaysStart, nextDaysAnywhereInput } from "../../tasks/utils/next-days";
import { type HomeStart, unassignedInput, waitingHereInput } from "../utils/waiting-view";
import type { Db } from "./types";
import { listWaiting } from "./waiting";

const loadNextDays = async (db: Db): Promise<NextDaysStart> => {
  const days = nextDaysAnywhereInput(new Date());
  const [space, personal] = await Promise.all([
    listTasks(db, { ...days, person: "me" }),
    listPersonalTasks(db, days),
  ]);
  return { from: days.from, to: days.to, space, personal };
};

/**
 * The lists Home opens with, read along with the page so that nothing on it moves
 * down. Asked exactly as Home asks them; a page without them still opens, and one
 * without the days keeps the rest: a browser that asks for all of it again would
 * do so when the database can take it least.
 */
export const loadHomeStart = async (db: Db): Promise<HomeStart | null> => {
  const failed = (what: string) => (error: unknown) => {
    console.error(`[Home] Could not read ahead ${what}:`, error);
    return null;
  };
  const [lists, days] = await Promise.all([
    Promise.all([listWaiting(db, waitingHereInput()), listTasks(db, unassignedInput())]).catch(
      failed("what waits for the reader"),
    ),
    loadNextDays(db).catch(failed("the next seven days")),
  ]);
  return lists && { waiting: lists[0], unassigned: lists[1], days };
};
