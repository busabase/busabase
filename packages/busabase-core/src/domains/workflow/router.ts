import { implement } from "@orpc/server";
import { busabaseContract } from "busabase-contract/contract/busabase";
import {
  cancelQueuedStoredWorkflowRuns,
  cancelStoredWorkflowRun,
  decideStoredWorkflowRun,
  getStoredWorkflowRun,
  listStoredWorkflowRuns,
  listWaitingStoredWorkflowRuns,
  resumeElapsedStoredWorkflowRuns,
  resumeStoredWorkflowRun,
  retryStoredWorkflowRun,
  startStoredWorkflowRun,
} from "./logic/run-service";
import {
  createSchedule,
  listSchedules,
  pauseSchedule,
  resumeSchedule,
  updateSchedule,
} from "./logic/schedules";

const os = implement(busabaseContract);

export const workflowRouter = {
  start: os.workflows.start.handler(({ input }) => startStoredWorkflowRun(input)),
  get: os.workflows.get.handler(({ input }) => getStoredWorkflowRun(input.runId)),
  list: os.workflows.list.handler(({ input }) => listStoredWorkflowRuns(input)),
  waiting: os.workflows.waiting.handler(({ input }) => listWaitingStoredWorkflowRuns(input)),
  resume: os.workflows.resume.handler(({ input }) => resumeStoredWorkflowRun(input)),
  decide: os.workflows.decide.handler(({ input }) => decideStoredWorkflowRun(input)),
  cancel: os.workflows.cancel.handler(({ input }) => cancelStoredWorkflowRun(input)),
  retry: os.workflows.retry.handler(({ input }) => retryStoredWorkflowRun(input)),
  cancelQueued: os.workflows.cancelQueued.handler(({ input }) =>
    cancelQueuedStoredWorkflowRuns(input),
  ),
  resumeElapsed: os.workflows.resumeElapsed.handler(() => resumeElapsedStoredWorkflowRuns()),
};

/** Schedules: workflows that run on a timer, and the form for the one-step kind. */
export const scheduleRouter = {
  list: os.schedules.list.handler(() => listSchedules()),
  create: os.schedules.create.handler(({ input }) => createSchedule(input)),
  update: os.schedules.update.handler(({ input }) => updateSchedule(input)),
  pause: os.schedules.pause.handler(({ input }) => pauseSchedule(input)),
  resume: os.schedules.resume.handler(({ input }) => resumeSchedule(input)),
};
