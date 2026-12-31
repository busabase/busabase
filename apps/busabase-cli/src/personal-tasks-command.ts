import type { BusabaseClient } from "busabase-sdk";
import { type Command, Option } from "commander";
import {
  changedDays,
  localTimeZone,
  type PeopleTaskCommandDeps,
  text,
  usage,
} from "./tasks-command.js";

/**
 * `personal-tasks create` and `personal-tasks update`: what the user wants to be
 * reminded of. Written by hand so that the day is meant where they are and what
 * it is about takes a plain flag. `list` and `remove` come from the contract.
 */

type CreateInput = Parameters<BusabaseClient["personalTasks"]["create"]>[0];
type UpdateInput = Parameters<BusabaseClient["personalTasks"]["update"]>[0];

const LINKS = { nodeId: "nodeId", recordId: "recordId", afterTaskId: "taskId" } as const;

export function registerPersonalTaskCommands(program: Command, deps: PeopleTaskCommandDeps): void {
  const personalTasks = program
    .command("personal-tasks")
    .description("What your user wants to be reminded of. Nobody else can see it");

  const create = personalTasks
    .command("create")
    .description("Remind your user. Nobody else is told")
    .requiredOption("--title <text>", "what to do")
    .option("--note <text>", "anything they will need then, in Markdown")
    .option(
      "--due-date <YYYY-MM-DD>",
      "the day to remind them (default: today, or when the task it follows ends)",
    )
    .option("--start-date <YYYY-MM-DD>", "the first day, when it takes several until --due-date")
    .option("--after-task-id <id>", "remind them when this task is finished or called off")
    .option("--node-id <id>", "the content it is about")
    .option("--record-id <id>", "the record it is about")
    .option("--time-zone <zone>", "zone the day is meant in (default: this computer's)")
    .option("--idempotency-key <key>", "a retry with the same key creates nothing twice")
    .option("--dry-run", "print the request this would send and send nothing");
  deps
    .addGlobalFlags(create)
    .addHelpText(
      "after",
      `
To ask somebody else for something, use \`tasks create\`.

Examples:
  busabase-cli personal-tasks create --title "Pay the printer" --due-date 2027-01-08
  busabase-cli personal-tasks create --title "Tell the shops" --after-task-id tsk_1

OpenAPI: POST /api/v1/personal-tasks
Requires Agent key level: read`,
    )
    .action(
      deps.runAction((client, opts) => {
        const links = Object.entries(LINKS).flatMap(([flag, key]) =>
          opts[flag] === undefined ? [] : [{ [key]: text(opts, flag) }],
        );
        if (links.length > 1) {
          throw usage("Pass one of --node-id, --record-id and --after-task-id.");
        }
        return client.personalTasks.create({
          title: text(opts, "title") ?? "",
          note: text(opts, "note"),
          startDate: text(opts, "startDate"),
          dueDate: text(opts, "dueDate"),
          timeZone: text(opts, "timeZone") ?? localTimeZone(),
          link: links[0] as CreateInput["link"],
          idempotencyKey: text(opts, "idempotencyKey"),
        });
      }),
    );

  const update = personalTasks
    .command("update")
    .description("Finish or change a reminder")
    .requiredOption("--personal-task-id <id>", "the reminder")
    .addOption(
      new Option("--status <status>", "done: finished. open: not finished after all").choices([
        "done",
        "open",
      ]),
    )
    .option("--title <text>", "what to do")
    .option("--note <text>", "anything they will need then, in Markdown")
    .option("--due-date <YYYY-MM-DD>", "the new day")
    .option("--clear-due-date", "no day any more")
    .option("--start-date <YYYY-MM-DD>", "the new first day, when it takes several")
    .option("--clear-start-date", "it takes one day only")
    .option("--time-zone <zone>", "zone the day is meant in (default: this computer's)")
    .option("--dry-run", "print the request this would send and send nothing");
  deps
    .addGlobalFlags(update)
    .addHelpText(
      "after",
      `
Examples:
  busabase-cli personal-tasks update --personal-task-id ptk_1 --status done
  busabase-cli personal-tasks update --personal-task-id ptk_1 --due-date 2027-01-12

OpenAPI: PATCH /api/v1/personal-tasks/{personalTaskId}
Requires Agent key level: read`,
    )
    .action(
      deps.runAction((client, opts) => {
        const days = changedDays(opts);
        const changes: Omit<UpdateInput, "personalTaskId"> = {
          done: opts.status === undefined ? undefined : opts.status === "done",
          title: text(opts, "title"),
          note: text(opts, "note"),
          ...days,
        };
        if (Object.values(changes).every((value) => value === undefined)) {
          throw usage("Say what to change. See --help for the flags.");
        }
        return client.personalTasks.update({
          personalTaskId: text(opts, "personalTaskId") ?? "",
          ...changes,
          timeZone: text(opts, "timeZone") ?? (days.dueDate ? localTimeZone() : undefined),
        });
      }),
    );
}
