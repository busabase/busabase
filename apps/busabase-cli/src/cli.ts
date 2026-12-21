#!/usr/bin/env node
import {
  BACKGROUND_REFRESH_COMMAND,
  runBackgroundRefresh,
  startBackgroundRefresh,
} from "./background-refresh.js";
import { flushStdio } from "./flush-stdio.js";
import { pkgVersion, type RunObservation, runCli } from "./run.js";
import { takeSkillAutoUpdateNotices } from "./skill-auto-update.js";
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

// Keeping busabase-cli and its agent skills current, in two halves (see
// background-refresh.ts). Here, after the command's output, only cached answers:
// what the last refresh found, a few ms of file reads, never the network. Agents
// run the CLI non-interactively and read stderr, and they are the callers most
// likely to be on a stale global install or an old skill, so this runs without a
// TTY too — only CI and the opt-out env vars silence it.
const cliVersion = pkgVersion();
const [cliNotice, serverNotice, skillNotices] = await Promise.all([
  checkForUpdate("busabase-cli", cliVersion, { interactiveOnly: false, cacheOnly: true }),
  observed.baseUrl
    ? checkServerVersion(observed.baseUrl, cliVersion, { interactiveOnly: false, cacheOnly: true })
    : Promise.resolve(null),
  takeSkillAutoUpdateNotices(),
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
for (const notice of skillNotices) console.error(notice);

// The network half, when something is due: a detached process the next command hears from.
await startBackgroundRefresh({ baseUrl: observed.baseUrl, entry: process.argv[1] });

await flushStdio();
process.exit(exitCode);
