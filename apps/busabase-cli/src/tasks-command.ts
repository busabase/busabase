import { readFileSync } from "node:fs";
import type { BusabaseClient } from "busabase-sdk";
import { type Command, Option, type OptionValues } from "commander";
import { CliOutcomeError } from "./errors.js";
import { lostFirstDay } from "./task-days.js";
import { explainNoJoining, lostJoining } from "./task-joining.js";

/**
 * `tasks create` and `tasks update`: asking people to do something, and changing
 * it afterwards. Written by hand because the common case, one person and one
 * thing, should take plain flags instead of a JSON array. The other `tasks`
 * commands are generated from the contract.
 *
 * Not to be confused with `task-command.ts`, which renders the shared command
 * catalog (`busabase-contract/tasks`) and has nothing to do with people.
 */

type CreateInput = Parameters<BusabaseClient["tasks"]["create"]>[0];
type CreateItem = CreateInput["tasks"][number];
type UpdateInput = Parameters<BusabaseClient["tasks"]["update"]>[0];

export interface PeopleTaskCommandDeps {
  readonly addGlobalFlags: (cmd: Command) => Command;
  readonly parseJsonValue: (raw: string, flagName: string) => unknown;
  readonly runAction: (
    handler: (client: BusabaseClient, opts: OptionValues) => Promise<unknown>,
  ) => (opts: OptionValues, cmd: Command) => Promise<void>;
}

export const usage = (message: string) => new CliOutcomeError("USAGE", message);

/**
 * The day is meant where the user is. A machine set to UTC is almost always a
 * container that knows nothing about them, so it says nothing and the server
 * uses the zone of the last task they created.
 */
export const localTimeZone = (): string | undefined => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return !zone || /^(etc\/)?(utc|gmt|uct|zulu|universal)$/i.test(zone) ? undefined : zone;
};

export const text = (opts: OptionValues, key: string) => opts[key] as string | undefined;

/** The first and the last day a change asks for: null takes one off, undefined leaves it. */
export const changedDays = (opts: OptionValues) => {
  const read = (key: "startDate" | "dueDate", clear: string, flag: string) => {
    if (!opts[clear]) return text(opts, key);
    if (opts[key] === undefined) return null;
    throw usage(`Pass --${flag} or --clear-${flag}, not both.`);
  };
  return {
    startDate: read("startDate", "clearStartDate", "start-date"),
    dueDate: read("dueDate", "clearDueDate", "due-date"),
  };
};

const BRIEF_PARTS = [
  ["why", "why"],
  ["materials", "materials"],
  ["doneWhen", "done-when"],
] as const;

/** Each part as written in its flag or in a file. */
const briefOf = (opts: OptionValues) => {
  const brief: Partial<Record<(typeof BRIEF_PARTS)[number][0], string>> = {};
  for (const [key, flag] of BRIEF_PARTS) {
    const file = text(opts, `${key}File`);
    if (file !== undefined && opts[key] !== undefined) {
      throw usage(`Pass --${flag} or --${flag}-file, not both.`);
    }
    const words = file === undefined ? text(opts, key) : readFileSync(file, "utf8");
    if (words !== undefined) brief[key] = words;
  }
  return Object.keys(brief).length > 0 ? brief : undefined;
};

const addBriefFlags = (cmd: Command) =>
  cmd
    .option("--why <text>", "why it needs doing (Markdown)")
    .option(
      "--materials <text>",
      "what they need for it: steps, links, records, file names, pictures (Markdown)",
    )
    .option("--done-when <text>", "what counts as done (Markdown)")
    .option("--why-file <path>", "read --why from a Markdown file")
    .option("--materials-file <path>", "read --materials from a Markdown file")
    .option("--done-when-file <path>", "read --done-when from a Markdown file");

const ONE_TASK_FLAGS = [
  "title",
  "assignee",
  "team",
  "startDate",
  "dueDate",
  "why",
  "materials",
  "doneWhen",
  "whyFile",
  "materialsFile",
  "doneWhenFile",
  "visibility",
  "nodeId",
  "recordId",
] as const;

const tasksToCreate = (opts: OptionValues, deps: PeopleTaskCommandDeps): CreateItem[] => {
  if (opts.tasksJson !== undefined) {
    const mixed = ONE_TASK_FLAGS.filter((key) => opts[key] !== undefined);
    if (mixed.length > 0) {
      throw usage("Put everything into --tasks-json, or describe one task with flags. Not both.");
    }
    const tasks = deps.parseJsonValue(text(opts, "tasksJson") ?? "", "tasks-json");
    if (!Array.isArray(tasks)) throw usage("--tasks-json must be a JSON array of tasks.");
    return tasks as CreateItem[];
  }
  const title = text(opts, "title");
  const assignee = text(opts, "assignee");
  const team = text(opts, "team");
  if (!title) throw usage("Say what to do with --title, or give several tasks with --tasks-json.");
  if (assignee && team) throw usage("Pass --assignee or --team, not both.");
  return [
    {
      title,
      assignee,
      team,
      brief: briefOf(opts),
      startDate: text(opts, "startDate"),
      dueDate: text(opts, "dueDate"),
      visibility: opts.visibility as CreateItem["visibility"],
      nodeId: text(opts, "nodeId"),
      recordId: text(opts, "recordId"),
    },
  ];
};

export function registerPeopleTaskCommands(program: Command, deps: PeopleTaskCommandDeps): void {
  const tasks = program
    .command("tasks")
    .description("Have a teammate or a group do something, and see who has what");

  const create = tasks
    .command("create")
    .description("Ask a teammate to do something. It emails them: get your user's yes first")
    .option("--title <text>", "what to do, in one sentence that is clear on its own")
    .option("--assignee <person>", "who does it: a member's email, name or id")
    .option(
      "--team <group>",
      "or a group: everybody in it is told, and whoever takes it first has it. With neither, nobody is told and it is listed until somebody takes it",
    );
  addBriefFlags(create)
    .option("--due-date <YYYY-MM-DD>", "the day it is due")
    .option("--start-date <YYYY-MM-DD>", "the first day, when it takes several until --due-date")
    .addOption(
      new Option(
        "--visibility <who>",
        "public (default): everybody who can open the content it is on, or every member. involved: only the two people in it, plus space admins",
      ).choices(["public", "involved"]),
    )
    .option(
      "--node-id <id>",
      "the content it is about. Look it up first, so they can open it from the task",
    )
    .option("--record-id <id>", "the record it is about")
    .option("--tasks-json <json|@file>", "several at once, instead of the flags above")
    .option("--group-title <text>", "what several tasks are for, for example `Price change`")
    .option("--time-zone <zone>", "zone the day is meant in (default: this computer's)")
    .option("--source-comment-id <id>", "the comment these tasks came from")
    .option(
      "--personal-task-id <id>",
      "the user's own reminder that somebody else does now: it ends as they are asked",
    )
    .option("--idempotency-key <key>", "a retry with the same key creates nothing twice")
    .option(
      "--confirmation <code>",
      "only after the user's yes. Leave it out first: that sends nothing, says what to show them and gives this code",
    )
    .option("--dry-run", "print the request this would send and send nothing");
  deps
    .addGlobalFlags(create)
    .addHelpText(
      "after",
      `
Every person named gets an email at once. Ask the user first, in ONE question: who,
what and by when. Two people fit the name? Ask which one, and use the email.

Examples:
  busabase-cli tasks create --title "Print the new price on the poster" \\
    --assignee zhou@example.com --due-date 2026-12-31 --done-when "It says 39"
  busabase-cli tasks create --group-title "Price change" --tasks-json \\
    '[{"title":"Update the site","assignee":"Lin"},{"title":"New poster","team":"Design","dueDate":"2026-12-31"}]'

--why, --materials and --done-when are Markdown and shown formatted: lists, tables and
\`- [ ]\` checklists. A fenced mermaid block is drawn as a diagram and a fenced svg block as a
picture, so branches, hand-overs and causes need no image file. Put these in a file, because in
quotes the shell would run the backticks. In steps.md, for example:

  \`\`\`mermaid
  flowchart LR
    accTitle: From the order to the table
    A[Order] --> B{Paid?} -- yes --> C[Kitchen] --> D[Table]
    B -- no --> E[Ask the guest]
  \`\`\`

  busabase-cli tasks create --title "Set up the new till" --assignee Lin \\
    --why-file why.md --materials-file steps.md --done-when "One real order went through"

To send a file along, whatever it is, run \`busabase-cli assets upload --file offer.pdf\` first, then
write [offer.pdf](/api/assets/<assetId>/raw), or ![the shelf](/api/assets/<assetId>/raw) for a photo or a
screenshot. Whoever sees the task can open it. Comments take files the same way.

A reminder for the user alone is not a task: \`personal-tasks create\`.

OpenAPI: POST /api/v1/tasks
Requires Agent key level: read`,
    )
    .action(
      deps.runAction(async (client, opts) => {
        const tasks = tasksToCreate(opts, deps);
        const created = await client.tasks.create({
          tasks,
          groupTitle: text(opts, "groupTitle"),
          timeZone: text(opts, "timeZone") ?? localTimeZone(),
          sourceCommentId: text(opts, "sourceCommentId"),
          personalTaskId: text(opts, "personalTaskId"),
          idempotencyKey: text(opts, "idempotencyKey"),
          confirmation: text(opts, "confirmation"),
        });
        const first = tasks.find(({ startDate }) => startDate)?.startDate;
        const lost = lostFirstDay(first, created.tasks);
        if (lost) console.error(lost);
        return created;
      }),
    );

  const update = tasks
    .command("update")
    .description("Finish, take, join, hand over or change a task")
    .requiredOption("--task-id <id>", "the task")
    .addOption(
      new Option(
        "--status <status>",
        "done: finished. cancelled: no longer needed. open: not finished after all",
      ).choices(["open", "done", "cancelled"]),
    )
    .option("--take", "your user takes it: nobody has it yet, and from now on it is theirs")
    .option("--join", "your user does it together with whoever has it, who keeps it")
    .option("--leave", "your user is out of a task they joined")
    .option(
      "--assignee <person>",
      "hand it to somebody else or to the next person: email, name or id",
    )
    .option("--team <group>", "hand it to a group: whoever takes it first has it")
    .option("--clear-assignee", "nobody has it any more, and anybody may take it")
    .option("--due-date <YYYY-MM-DD>", "the new day")
    .option("--clear-due-date", "no day any more")
    .option("--start-date <YYYY-MM-DD>", "the new first day, when it takes several")
    .option("--clear-start-date", "it takes one day only")
    .addOption(
      new Option(
        "--visibility <who>",
        "involved: limit it to the two people in it. This cannot be undone",
      ).choices(["involved"]),
    )
    .option("--title <text>", "what to do");
  addBriefFlags(update)
    .option("--note <text>", "a sentence for the other person, added to the conversation")
    .option("--seen", "the user knows about it now, because you told them")
    .option("--discard-drafts", "finish it although its drafts are unused: they are thrown away")
    .option(
      "--confirmed-by-user",
      "the user said so. Needed for everything but --seen and handing it over, refused without it",
    )
    .option(
      "--confirmation <code>",
      "for --assignee and --team, only after the user's yes. Leave it out first: that changes nothing, says what to show them and gives this code",
    )
    .option("--time-zone <zone>", "zone the day is meant in (default: this computer's)")
    .option("--dry-run", "print the request this would send and send nothing");
  deps
    .addGlobalFlags(update)
    .addHelpText(
      "after",
      `
The other person is told, so everything but --seen needs the user's word. Handing it to a person
or a group emails them, like \`tasks create\`: the first try answers with a code. To put a prepared
draft into effect use \`tasks approve\`; to ask or answer something, write a comment:
\`comments create --subject-type task --subject-id tsk_1 --body "…"\`.

Several people can do a task one after the other: each joins (--join), and whoever's turn it is
hands it to the next one (--assignee). Everybody in it may finish it.

Examples:
  busabase-cli tasks update --task-id tsk_1 --take --confirmed-by-user
  busabase-cli tasks update --task-id tsk_1 --join --confirmed-by-user
  busabase-cli tasks update --task-id tsk_1 --status done --note "The poster says 39 now" --confirmed-by-user
  busabase-cli tasks update --task-id tsk_1 --due-date 2027-01-04 --confirmed-by-user
  busabase-cli tasks update --task-id tsk_1 --assignee zhou@example.com --confirmation <code>

OpenAPI: PATCH /api/v1/tasks/{taskId}
Requires Agent key level: read`,
    )
    .action(
      deps.runAction(async (client, opts) => {
        const people = [opts.assignee, opts.team, opts.clearAssignee, opts.take];
        if (people.filter((value) => value !== undefined).length > 1) {
          throw usage("Pass one of --take, --assignee, --team and --clear-assignee.");
        }
        const days = changedDays(opts);
        const input: UpdateInput = {
          taskId: text(opts, "taskId") ?? "",
          status: opts.status as UpdateInput["status"],
          assignee: opts.clearAssignee ? null : text(opts, "assignee"),
          team: text(opts, "team"),
          take: opts.take ? true : undefined,
          join: opts.join ? true : undefined,
          leave: opts.leave ? true : undefined,
          ...days,
          timeZone: text(opts, "timeZone") ?? (days.dueDate ? localTimeZone() : undefined),
          visibility: opts.visibility as UpdateInput["visibility"],
          title: text(opts, "title"),
          brief: briefOf(opts),
          note: text(opts, "note"),
          seen: opts.seen ? true : undefined,
          discardDrafts: opts.discardDrafts as boolean | undefined,
        };
        const { taskId: _taskId, timeZone: _timeZone, ...changes } = input;
        if (Object.values(changes).every((value) => value === undefined)) {
          throw usage("Say what to change. See --help for the flags.");
        }
        const isJoining = Boolean(input.join || input.leave);
        const updated = await client.tasks
          .update({
            ...input,
            ...(opts.confirmedByUser ? { confirmedByUser: true } : {}),
            ...(opts.confirmation ? { confirmation: text(opts, "confirmation") } : {}),
          })
          .catch((error: unknown) => {
            throw isJoining ? explainNoJoining(error) : error;
          });
        for (const lost of [
          lostFirstDay(input.startDate, [updated]),
          isJoining ? lostJoining(updated) : null,
        ]) {
          if (lost) console.error(lost);
        }
        return updated;
      }),
    );
}
