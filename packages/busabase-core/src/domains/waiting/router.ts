import { implement } from "@orpc/server";
import { busabaseContract } from "busabase-contract/contract/busabase";
import { getDb } from "../../db";
import { listWaiting } from "./logic/waiting";

const os = implement(busabaseContract);

export const waitingRouter = {
  list: os.waiting.list.handler(async ({ input }) => listWaiting(await getDb(), input)),
};
