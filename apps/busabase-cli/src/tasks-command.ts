import type { BusabaseClient } from "busabase-sdk";
import { type Command, Option, type OptionValues } from "commander";
import { CliOutcomeError } from "./errors.js";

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

const usage = (message: string) => new CliOutcomeError("USAGE", message);

/**
 * The day is meant where the user is. A machine set to UTC is almost always a
 * container that knows nothing about them, so it says nothing and the server
 * uses the zone of the last task they created.
 */
const localTimeZone = (): string | undefined => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return !zone || /^(etc\/)?(utc|gmt|uct|zulu|universal)$/i.test(zone) ? undefined : zone;
};

const text = (opts: OptionValues, key: string) => opts[key] as string | undefined;

const briefOf = (opts: OptionValues) => {
  const brief = {
    ...(opts.why === undefined ? {} : { why: text(opts, "why") }),
    ...(opts.materials === undefined ? {} : { materials: text(opts, "materials") }),
    ...(opts.doneWhen === undefined ? {} : { doneWhen: text(opts, "doneWhen") }),
  };
  return Object.keys(brief).length > 0 ? brief : undefined;
};

const addBriefFlags = (cmd: Command) =>
  cmd
    .option("--why <text>", "why it needs doing")
    .option("--materials <text>", "where the material is: links, records, file names")
    .option("--done-when <text>", "what counts as done");

const ONE_TASK_FLAGS = [
  "title",
  "assignee",
  "dueDate",
  "why",
  "materials",
  "doneWhen",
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
  if (!title || !assignee) {
    throw usage("Say what and who: --title and --assignee, or several tasks with --tasks-json.");
  }
  return [
    {
      title,
      assignee,
      brief: briefOf(opts),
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
    .description("Ask a teammate for something, see who has what");

  const create = tasks
    .command("create")
    .description(
      "Ask a teammate to do something. It emails them: first get your user's yes to who, what and which day",
    )
    .option("--title <text>", "what to do, in one sentence that is clear on its own")
    .option("--assignee <person>", "who does it: a member's email, name or id");
  addBriefFlags(create)
    .option("--due-date <YYYY-MM-DD>", "the day it is due")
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
    '[{"title":"Update the site","assignee":"Lin"},{"title":"New poster","assignee":"Zhou","dueDate":"2026-12-31"}]'

OpenAPI: POST /api/v1/tasks
Requires Agent key level: read`,
    )
    .action(
      deps.runAction((client, opts) =>
        client.tasks.create({
          tasks: tasksToCreate(opts, deps),
          groupTitle: text(opts, "groupTitle"),
          timeZone: text(opts, "timeZone") ?? localTimeZone(),
          sourceCommentId: text(opts, "sourceCommentId"),
          idempotencyKey: text(opts, "idempotencyKey"),
          confirmation: text(opts, "confirmation"),
        }),
      ),
    );

  const update = tasks
    .command("update")
    .description("Finish, hand over or change a task")
    .requiredOption("--task-id <id>", "the task")
    .addOption(
      new Option(
        "--status <status>",
        "done: finished. cancelled: no longer needed. open: not finished after all",
      ).choices(["open", "done", "cancelled"]),
    )
    .option("--assignee <person>", "hand it to somebody else: email, name or id")
    .option("--due-date <YYYY-MM-DD>", "the new day")
    .option("--clear-due-date", "no day any more")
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
      "the user said so. Needed for everything but --seen, refused without it",
    )
    .option("--time-zone <zone>", "zone the day is meant in (default: this computer's)")
    .option("--dry-run", "print the request this would send and send nothing");
  deps
    .addGlobalFlags(update)
    .addHelpText(
      "after",
      `
The other person is told, so everything but --seen needs the user's word. To put a prepared
draft into effect use \`tasks approve\`; to ask or answer something, write a comment:
\`comments create --subject-type task --subject-id tsk_1 --body "…"\`.

Examples:
  busabase-cli tasks update --task-id tsk_1 --status done --note "The poster says 39 now" --confirmed-by-user
  busabase-cli tasks update --task-id tsk_1 --due-date 2027-01-04 --confirmed-by-user

OpenAPI: PATCH /api/v1/tasks/{taskId}
Requires Agent key level: read`,
    )
    .action(
      deps.runAction((client, opts) => {
        if (opts.dueDate !== undefined && opts.clearDueDate) {
          throw usage("Pass --due-date or --clear-due-date, not both.");
        }
        const dueDate = opts.clearDueDate ? null : text(opts, "dueDate");
        const input: UpdateInput = {
          taskId: text(opts, "taskId") ?? "",
          status: opts.status as UpdateInput["status"],
          assignee: text(opts, "assignee"),
          dueDate,
          timeZone: text(opts, "timeZone") ?? (dueDate ? localTimeZone() : undefined),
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
        return client.tasks.update({
          ...input,
          ...(opts.confirmedByUser ? { confirmedByUser: true } : {}),
        });
      }),
    );
}
