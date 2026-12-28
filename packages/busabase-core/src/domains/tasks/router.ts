import { implement } from "@orpc/server";
import { busabaseContract } from "busabase-contract/contract/busabase";
import { getDb } from "../../db";
import { approveTask } from "./logic/approve";
import { claimTask } from "./logic/claim";
import { createTasks } from "./logic/create";
import { getTask, listTasks } from "./logic/tasks";
import { updateTask } from "./logic/update";

const os = implement(busabaseContract).tasks;

export const tasksRouter = {
  list: os.list.handler(async ({ input }) => listTasks(await getDb(), input)),
  get: os.get.handler(async ({ input }) => getTask(await getDb(), input)),
  create: os.create.handler(async ({ input }) => createTasks(await getDb(), input)),
  update: os.update.handler(async ({ input }) => updateTask(await getDb(), input)),
  claim: os.claim.handler(async ({ input }) => claimTask(await getDb(), input)),
  approve: os.approve.handler(async ({ input }) => approveTask(await getDb(), input)),
};
