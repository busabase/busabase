import { implement } from "@orpc/server";
import { busabaseContract } from "busabase-contract/contract/busabase";
import { getDb } from "../../db";
import {
  createPersonalTask,
  listPersonalTasks,
  removePersonalTask,
  updatePersonalTask,
} from "./logic/personal-tasks";

const os = implement(busabaseContract).personalTasks;

export const personalTasksRouter = {
  list: os.list.handler(async ({ input }) => listPersonalTasks(await getDb(), input)),
  create: os.create.handler(async ({ input }) => createPersonalTask(await getDb(), input)),
  update: os.update.handler(async ({ input }) => updatePersonalTask(await getDb(), input)),
  remove: os.remove.handler(async ({ input }) => removePersonalTask(await getDb(), input)),
};
