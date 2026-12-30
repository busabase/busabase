/**
 * Joining a task on a server where only two people can be in one. The CLI and the
 * server ship separately: such a server drops `join` and `leave` without a word,
 * and its tasks name no `participants` at all.
 */
import { CliOutcomeError } from "./errors.js";

const UPGRADE =
  "This server cannot let somebody join or leave a task yet. Your user can write in the task instead (`comments create --subject-type task`). Joining takes an upgrade of the Busabase server.";

/** Nothing else was asked for, so the older server found nothing to change. */
export const explainNoJoining = (error: unknown): unknown =>
  (error as { message?: unknown } | null)?.message === "Say what to change"
    ? new CliOutcomeError("ERROR", UPGRADE)
    : error;

/** What to say after the rest of the change was saved. */
export const lostJoining = (task: unknown): string | null =>
  typeof task === "object" && task !== null && !("participants" in task)
    ? `[busabase-cli] The rest was saved, but nobody joined or left. ${UPGRADE}`
    : null;
