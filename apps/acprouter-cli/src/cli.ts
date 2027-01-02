#!/usr/bin/env node
import { Command } from "commander";
import { runAgentsLs } from "./commands/agents-ls";
import { runConnect, runStart } from "./commands/connect";
import { runDoctor } from "./commands/doctor";
import { runInstall, runUninstall } from "./commands/install";
import { runLogs } from "./commands/logs";
import { runRestart } from "./commands/restart";
import { runStatus } from "./commands/status";
import { runStop } from "./commands/stop";
import { runUpdate } from "./commands/update";
import { runWait } from "./commands/wait";
import { RUN_BRIDGE_COMMAND } from "./daemon/local-daemon";
import { runBridgeProcess } from "./daemon/runner";
import { resolveCliVersion } from "./version";

// Handled before Commander ever parses argv: this must never appear in
// --help, and must never go through user-facing option validation. See
// `RUN_BRIDGE_COMMAND`'s docstring for why the bridge process is the CLI
// re-invoking itself rather than a separately-resolved runner file.
if (process.argv[2] === RUN_BRIDGE_COMMAND) {
  runBridgeProcess(process.argv[3] === "--foreground");
} else {
  const program = new Command();
  program
    .name("acprouter")
    .description("ACP Router local bridge — put this machine's agents on the network")
    .version(resolveCliVersion())
    .addHelpText(
      "after",
      `
First connection
  Run the connect command from your Router dashboard.

Already enrolled
  acprouter install           Install a reboot-persistent user service
  acprouter start             Resume the saved connection
  acprouter wait --timeout 30 Wait for the Router WebSocket
  acprouter doctor            Diagnose a connection problem
  acprouter logs -f           Watch the bridge log
  acprouter update --check    Compare CLI versions without installing`,
    );

  program
    .command("connect")
    .description("Connect this machine's agents to a Router (safe to re-run)")
    .option("--server <url>", "Router URL")
    .option("--token <token>", "one-time enrollment token")
    .option("--dir <path>", "working directory for bridged agents (default: current directory)")
    .option("--foreground", "run in the foreground instead of detaching")
    .option("--json", "output as JSON")
    .option("--home <path>", "acprouter home directory (default: ~/.acprouter)")
    .action(runConnect);

  program
    .command("install")
    .description("Install and start a reboot-persistent native user service")
    .option("--json", "output as JSON")
    .option("--home <path>", "acprouter home directory")
    .action(runInstall);

  program
    .command("uninstall")
    .description("Remove the native service and preserve the enrollment")
    .option("--json", "output as JSON")
    .option("--home <path>", "acprouter home directory")
    .action(runUninstall);

  program
    .command("start")
    .description("Start the bridge using the saved enrollment")
    .option("--foreground", "run in the foreground instead of detaching")
    .option("--json", "output as JSON")
    .option("--home <path>", "acprouter home directory")
    .action(runStart);

  program
    .command("wait")
    .description("Wait for a fresh heartbeat reporting a connected Router WebSocket")
    .option("--timeout <seconds>", "maximum time to wait", "30")
    .option("--json", "output as JSON")
    .option("--home <path>", "acprouter home directory")
    .action(runWait);

  program
    .command("doctor")
    .description("Check enrollment, bridge, Router connection and agent without changing them")
    .option("--json", "output as JSON")
    .option("--home <path>", "acprouter home directory")
    .action(runDoctor);

  program
    .command("update")
    .description("Update the installed CLI to the latest version without restarting the bridge")
    .option("--check", "compare the installed and latest versions without installing")
    .option("--json", "output as JSON")
    .action(runUpdate);

  program
    .command("status")
    .description("Show process status, Router connection and versions")
    .option("--json", "output as JSON")
    .option("--home <path>", "acprouter home directory")
    .action(runStatus);

  program
    .command("restart")
    .description("Restart the bridge")
    .option("--json", "output as JSON")
    .option("--home <path>", "acprouter home directory")
    .option("--timeout <seconds>", "graceful-stop timeout before failing")
    .option("--force", "escalate to SIGKILL if graceful stop times out")
    .action(runRestart);

  program
    .command("stop")
    .description("Stop the bridge")
    .option("--json", "output as JSON")
    .option("--home <path>", "acprouter home directory")
    .option("--timeout <seconds>", "graceful-stop timeout before failing")
    .option("--force", "escalate to SIGKILL if graceful stop times out")
    .option("--kill-timeout <seconds>", "wait after SIGKILL before failing")
    .action(runStop);

  program
    .command("logs")
    .description("Show recent bridge logs")
    .option("-n, --lines <n>", "number of recent lines to show (default: 30)")
    .option("-f, --follow", "keep printing new bridge log lines until interrupted")
    .option("--json", "print one JSON object per line")
    .option("--home <path>", "acprouter home directory")
    .action(runLogs);

  const agents = program.command("agents").description("Inspect this machine's agents");
  agents
    .command("ls")
    .alias("list")
    .description("List agents detected on this machine")
    .option("--json", "output as JSON")
    .option("--home <path>", "acprouter home directory")
    .action(runAgentsLs);

  await program.parseAsync(process.argv);
}
