#!/usr/bin/env node
import {
  BACKGROUND_REFRESH_COMMAND,
  runBackgroundRefresh,
  startBackgroundRefresh,
} from "./background-refresh.js";
import { flushStdio } from "./flush-stdio.js";
import { pkgVersion, type RunObservation, runCli } from "./run.js";
import { takeSkillUpdateNotices } from "./skill-auto-update.js";
import {
  agentUpdateNoticeDue,
  checkForUpdate,
  checkServerVersion,
  markAgentUpdateNoticeShown,
  noticeAudience,
} from "./update-check.js";

const argv = process.argv.slice(2);

if (argv[0] === BACKGROUND_REFRESH_COMMAND) {
  await runBackgroundRefresh(argv.slice(1), pkgVersion());
  process.exit(0);
}

const observed: RunObservation = {};
const exitCode = await runCli(argv, observed);

// Saying when busabase-cli or its agent skills are out of date, in two halves (see
// background-refresh.ts). Here, after the command's output, only cached answers:
// what the last refresh found, a few ms of file reads, never the network. Agents
// run the CLI non-interactively and read stderr, and they are the callers most
// likely to be on a stale global install or an old skill, so this runs without a
// TTY too — only CI and the opt-out env vars silence it. Neither half installs
// anything: the notices name the command, and an agent asks the user before running it.
const cliVersion = pkgVersion();
const [cliNotice, serverNotice, skillNotices] = await Promise.all([
  checkForUpdate("busabase-cli", cliVersion, { interactiveOnly: false, cacheOnly: true }),
  observed.baseUrl
    ? checkServerVersion(observed.baseUrl, cliVersion, { interactiveOnly: false, cacheOnly: true })
    : Promise.resolve(null),
  takeSkillUpdateNotices(),
]);

// stderr only — stdout is the contract a caller's `--output json` parses
// (see apps/busabase/content/spec/cli-agent-ergonomics.md), and a stray
// notice line would corrupt that. The registry notice and the server notice
// give the same advice; one is enough. A person at a terminal sees it on every
// run; an agent is told to ask the user, so it sees it at most once a day.
const updateNotice = cliNotice ?? serverNotice;
if (updateNotice) {
  const audience = noticeAudience();
  if (audience === "person" || (await agentUpdateNoticeDue())) {
    console.error(updateNotice);
    if (audience === "agent") await markAgentUpdateNoticeShown();
  }
}
// Skill notices come from the daily check and are taken once per check, so an agent
// is asked about a new skill version at most once a day too.
for (const notice of skillNotices) console.error(notice);

// The network half, when something is due: a detached process the next command hears from.
await startBackgroundRefresh({ baseUrl: observed.baseUrl, entry: process.argv[1] });

await flushStdio();
if (process.platform === "win32") {
  // On Windows, process.exit() while fetch is still closing its handles can abort Node
  // ("Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)"), so a command that worked
  // reports failure. Let the process end by itself; the unref'd timer only fires if
  // something else, such as a slow DNS lookup, is still holding it open.
  process.exitCode = exitCode;
  setTimeout(() => process.exit(exitCode), 1000).unref();
} else {
  process.exit(exitCode);
}
