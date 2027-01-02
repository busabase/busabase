import type { AgentSessionModeOptionVO } from "busabase-contract/domains/agents/types";

type Mode = Pick<AgentSessionModeOptionVO, "currentValue" | "options">;

/** What a cloud agent is moved to: it works in its own sandbox, so nobody has to watch it. */
const isFullAccess = (option: Mode["options"][number]): boolean =>
  /^(full([ -]?access)?|bypassPermissions|danger-full-access)$/i.test(option.value) ||
  /^full( access)?$/i.test(option.name.trim());

/** Every spelling agents use for "run anything without asking", wider than the one above. */
const neverAsks = (option: Mode["options"][number]): boolean =>
  isFullAccess(option) ||
  /full[ _-]?access|bypass|yolo|autopilot|skip[ _-]?permissions|allow[ _-]?all/i.test(
    `${option.value} ${option.name}`,
  );

/** Modes that change files, or run commands, on a model's judgement instead of the person's. */
const skipsSomeQuestions = (option: Mode["options"][number]): boolean =>
  /\bauto|accept[ _-]?edits/i.test(`${option.value} ${option.name}`);

/** Modes that ask before changing something, the closest to an agent's normal behaviour first. */
const ASKING_MODES = [
  /^(default|manual|normal|approve|ask|suggest|on-request)$/i,
  // Codex. On a person's own computer Busabase's service has it ask first in this mode too.
  /^workspace-write$/i,
  /^read[ _-]?only$/i,
];
/** Better than never asking, for an agent that has none of the above. */
const PARTLY_ASKING_MODES = [/^(agent|auto)$/i, /^plan$/i];

/**
 * The permission mode a conversation should be moved to when it starts, or when it is reopened
 * on someone's own computer (`chosen` is the mode it had). `null` leaves it where the agent is.
 *
 * On someone's own computer the agent can reach their files and run commands, while the message
 * that starts it may quote text other people wrote. So it is never raised there, and a mode that
 * changes files or runs commands without asking is brought back to one that asks. The person can
 * still pick another mode inside the conversation, and that choice is kept when it is reopened.
 */
export function startingPermissionMode(
  mode: Mode,
  { ownComputer, chosen }: { ownComputer: boolean; chosen?: string },
): string | null {
  if (!ownComputer) {
    const full = mode.options.find(isFullAccess);
    return full && full.value !== mode.currentValue ? full.value : null;
  }
  // Reopened: an agent whose process ended starts from the computer's own settings again.
  if (chosen && mode.options.some((option) => option.value === chosen))
    return chosen === mode.currentValue ? null : chosen;
  const current = mode.options.find((option) => option.value === mode.currentValue);
  if (!current || !(neverAsks(current) || skipsSomeQuestions(current))) return null;
  const candidates = [...ASKING_MODES, ...(neverAsks(current) ? PARTLY_ASKING_MODES : [])];
  for (const asks of candidates) {
    const option = mode.options.find(
      (candidate) =>
        !neverAsks(candidate) && (asks.test(candidate.value) || asks.test(candidate.name.trim())),
    );
    if (option) return option.value;
  }
  return null;
}

/** Whether the agent is now in a mode that runs anything without asking. */
export const isNeverAsking = (mode: Mode): boolean =>
  mode.options.some((option) => option.value === mode.currentValue && neverAsks(option));
