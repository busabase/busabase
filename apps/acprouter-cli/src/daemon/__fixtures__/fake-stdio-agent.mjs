// A minimal, honest ACP agent over stdio — the "real child process" half of
// `bridge-agent.integration.test.ts` (tier 2 in task #8's verification
// plan). Deliberately hand-rolled JSON-RPC rather than importing the SDK:
// this fixture stands in for a real `npx @agentclientprotocol/claude-agent-acp`
// process, and the point is proving `bridge-agent.ts`'s spawn + stdio-relay
// plumbing works against SOME real OS process speaking real newline-delimited
// JSON-RPC, without the cost/nondeterminism of a real LLM call (that's tier
// 3, done separately against the actual installed `claude` CLI).

import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const rl = createInterface({ input: process.stdin, terminal: false });
const statePath = join(process.cwd(), ".fake-stdio-session.json");
const eventsPath = join(process.cwd(), ".fake-stdio-events.jsonl");
// `--unique-sessions`: every process owns its own conversation id, and
// `session/load` adopts whichever id it is asked for, so one bridge can keep
// many of these at once (the session-lifecycle tests count them).
const uniqueSessions = process.argv.includes("--unique-sessions");
let sessionId = uniqueSessions ? `sess_fake_${process.pid}` : "sess_fake_stdio_1";
let turns = 0;
let agentEnded = false;
let policy = "default";
let mode = "default";
const policies = process.argv.includes("--policies");
const policyId = process.argv.includes("--codex-mode") ? "mode" : "permission_mode";
function save() {
  writeFileSync(statePath, JSON.stringify({ sessionId, turns, policy, mode }));
}
function configOptions() {
  return policies
    ? [
        {
          id: policyId,
          name: "Permission mode",
          category: "mode",
          type: "select",
          currentValue: policy,
          options: [
            { value: "default", name: "Default" },
            { value: "full", name: "Full access" },
          ],
        },
      ]
    : [];
}
function record(method, params) {
  appendFileSync(eventsPath, `${JSON.stringify({ method, params, pid: process.pid })}\n`);
}
record("spawn", {
  hostEnv: process.env.FAKE_HOST_ACCESS ?? null,
  machineEnv: process.env.FAKE_MACHINE_ONLY ?? null,
});
// `--grandchild`: like `npx` → adapter → the agent's own server, this process
// starts a long-lived child of its own, which must not outlive it.
if (process.argv.includes("--grandchild")) {
  const grandchild = spawn("sleep", ["600"], { stdio: "ignore" });
  record("grandchild", { grandchildPid: grandchild.pid });
}

function sessionResponse(params) {
  return {
    modes: {
      currentModeId: mode,
      availableModes: [
        { id: "default", name: "Default" },
        ...(policies ? [{ id: "full", name: "Full access" }] : []),
      ],
    },
    configOptions: configOptions(),
    _meta: {
      receivedCwd: params.cwd,
      receivedAdditionalDirectories: params.additionalDirectories,
      receivedMcpServers: params.mcpServers,
      childPid: process.pid,
    },
  };
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

let nextRequestId = 9000;
let cancelTurn = () => {};
const pending = new Map();

function requestClient(method, params, cancelOnFile) {
  return new Promise((resolve) => {
    const id = nextRequestId++;
    let cancellationTimer;
    pending.set(id, (response) => {
      clearInterval(cancellationTimer);
      resolve(response);
    });
    send({ jsonrpc: "2.0", id, method, params });
    if (cancelOnFile) {
      cancellationTimer = setInterval(() => {
        if (!existsSync(join(process.cwd(), cancelOnFile))) return;
        clearInterval(cancellationTimer);
        notifyClient("$/cancel_request", { requestId: id });
        record("native-request-cancelled", { requestId: id, method });
      }, 10);
      cancellationTimer.unref?.();
    }
  });
}

function notifyClient(method, params) {
  send({ jsonrpc: "2.0", method, params });
}

rl.on("line", async (line) => {
  const text = line.trim();
  if (!text) return;
  const message = JSON.parse(text);

  // A response to one of OUR outgoing requests (e.g. session/request_permission) —
  // JSON-RPC responses carry no `method`, only `id` plus `result`/`error`.
  if (message.method === undefined && message.id !== undefined) {
    const resolve = pending.get(message.id);
    if (resolve) {
      pending.delete(message.id);
      resolve(message);
    }
    return;
  }

  if (message.method === "initialize") {
    record(message.method, message.params);
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: 1,
        // `promptCapabilities` is deliberately partial — `audio` omitted —
        // so the bridge test can prove the SPAWNED agent's real answer is
        // what reaches the Router, rather than something invented or
        // defaulted along the way.
        agentCapabilities: {
          ...(process.argv.includes("--http-mcp") ? { mcpCapabilities: { http: true } } : {}),
          loadSession:
            !process.argv.includes("--no-load") && !process.argv.includes("--resume-only"),
          // `--resume-only`: like an agent that reattaches via `session/resume` only.
          ...(process.argv.includes("--resume-only")
            ? { sessionCapabilities: { resume: {} } }
            : {}),
          promptCapabilities: { image: true, embeddedContext: true },
        },
        authMethods: [],
      },
    });
    return;
  }

  if (message.method === "session/new") {
    record(message.method, message.params);
    turns = 0;
    save();
    // Echoes back exactly what THIS process received in the request, so the
    // test can assert what `bridge-agent.ts` actually forwarded — not what
    // it claims to forward — for the two other Router-controlled,
    // filesystem-scope-expanding fields (invariant 2's extension, see
    // `bridge-agent.ts`'s doc comment on `mcpServers`/`additionalDirectories`).
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        sessionId,
        ...sessionResponse(message.params),
      },
    });
    return;
  }

  if (message.method === "session/load" || message.method === "session/resume") {
    record(message.method, message.params);
    if (uniqueSessions) {
      sessionId = message.params.sessionId;
      send({ jsonrpc: "2.0", id: message.id, result: sessionResponse(message.params) });
      return;
    }
    if (!existsSync(statePath) || message.params.sessionId !== sessionId) {
      send({ jsonrpc: "2.0", id: message.id, error: { code: -32602, message: "unknown session" } });
      return;
    }
    const saved = JSON.parse(readFileSync(statePath, "utf8"));
    turns = saved.turns;
    policy = saved.policy ?? "default";
    mode = saved.mode ?? "default";
    const response = sessionResponse(message.params);
    if (process.argv.includes("--load-notify-default")) {
      mode = "default";
      policy = "default";
      save();
      notifyClient("session/update", {
        sessionId,
        update: { sessionUpdate: "current_mode_update", currentModeId: mode },
      });
      notifyClient("session/update", {
        sessionId,
        update: { sessionUpdate: "config_option_update", configOptions: configOptions() },
      });
    }
    send({ jsonrpc: "2.0", id: message.id, result: response });
    return;
  }

  if (message.method === "session/set_config_option" || message.method === "session/set_mode") {
    record(message.method, message.params);
    const value =
      message.method === "session/set_mode" ? message.params.modeId : message.params.value;
    if (
      !policies ||
      message.params.sessionId !== sessionId ||
      !["default", "full"].includes(value) ||
      (message.method === "session/set_config_option" && message.params.configId !== policyId)
    ) {
      send({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32602, message: "unsupported policy" },
      });
      return;
    }
    if (process.argv.includes("--reject-policy")) {
      send({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: "Policy locked" } });
      return;
    }
    if (process.argv.includes("--hold-config")) {
      await new Promise((resolve) => {
        const timer = setInterval(() => {
          if (!existsSync(join(process.cwd(), ".fake-config-release"))) return;
          clearInterval(timer);
          resolve();
        }, 10);
      });
    }
    if (message.method === "session/set_mode") {
      mode = process.argv.includes("--mode-notify-default") ? "default" : value;
      if (process.argv.includes("--mode-notify-default")) {
        notifyClient("session/update", {
          sessionId,
          update: { sessionUpdate: "current_mode_update", currentModeId: mode },
        });
      }
      save();
      send({ jsonrpc: "2.0", id: message.id, result: {} });
    } else {
      policy = value;
      const confirmed = configOptions();
      if (process.argv.includes("--config-notify-default")) {
        policy = "default";
        notifyClient("session/update", {
          sessionId,
          update: { sessionUpdate: "config_option_update", configOptions: configOptions() },
        });
      }
      save();
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: { configOptions: confirmed, _meta: { receivedParams: message.params } },
      });
    }
    return;
  }

  if (message.method === "session/cancel") {
    record(message.method, message.params);
    cancelTurn();
    return;
  }

  if (message.method === "session/prompt") {
    record(message.method, message.params);
    const { sessionId } = message.params;
    turns += 1;
    save();
    const text = message.params.prompt[0]?.text;
    if (text === "usage-limit") {
      const error = {
        code: -32003,
        message: "You've hit your usage limit.",
        data: { poolId: "p" },
      };
      send({ jsonrpc: "2.0", id: message.id, error });
      return;
    }
    if (text === "crash") process.exit(1);
    agentEnded ||= text === "agent-ended";
    if (agentEnded) {
      // Word for word what claude-agent-acp 0.67 sends once Claude Code itself is gone.
      const error = {
        code: -32603,
        message: "Internal error",
        data: { details: "Session not found" },
      };
      send({ jsonrpc: "2.0", id: message.id, error });
      return;
    }
    // Like an agent allowed to write only inside its own working folder (Codex
    // workspace-write, Claude Code accept-edits): it reads a channel's input
    // and writes a generated file for `[send:]`, but refuses any path outside cwd.
    const channelTask = message.params.prompt
      .map((content) => (content.text?.startsWith("channel-files ") ? content.text : null))
      .find(Boolean);
    if (channelTask) {
      const { input, outputDirectory } = JSON.parse(channelTask.slice("channel-files ".length));
      const workspace = `${realpathSync(process.cwd())}/`;
      const inside = (target) => realpathSync(target).startsWith(workspace);
      if (!inside(input) || !inside(outputDirectory)) {
        record("channel-files-refused", { input, outputDirectory });
      } else {
        writeFileSync(
          join(outputDirectory, "result.txt"),
          `processed: ${readFileSync(input, "utf8")}`,
        );
        record("channel-files-written", { input, outputDirectory });
      }
    }
    // Like Claude Code's background-task runner: a tool shell that outlives the
    // turn, and that the agent's own interrupt never stops.
    const shellPrompt = message.params.prompt.find((content) =>
      ["background-shell", "background-shell-then-wait"].includes(content.text),
    );
    if (shellPrompt) {
      const shell = spawn("/bin/sh", ["-c", "sleep 300; echo done"], { stdio: "ignore" });
      record("tool-shell", { shellPid: shell.pid });
      if (shellPrompt.text === "background-shell-then-wait")
        await new Promise((resolve) => {
          cancelTurn = resolve;
        });
      cancelTurn = () => {};
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          stopReason: shellPrompt.text === "background-shell-then-wait" ? "cancelled" : "end_turn",
        },
      });
      return;
    }
    const cancellationPrompt = message.params.prompt.find((content) =>
      ["cancel-parallel-forms", "cancel-parallel-permissions"].includes(content.text),
    );
    if (cancellationPrompt) {
      const isForm = cancellationPrompt.text === "cancel-parallel-forms";
      const replies = await Promise.all(
        ["first", "sibling"].map((name) =>
          requestClient(
            isForm ? "elicitation/create" : "session/request_permission",
            isForm
              ? {
                  sessionId,
                  mode: "form",
                  message: `Question ${name}`,
                  requestedSchema: {
                    type: "object",
                    properties: { answer: { type: "string" } },
                    required: ["answer"],
                  },
                  _meta: { original: name },
                }
              : {
                  sessionId,
                  toolCall: { toolCallId: name, title: name, status: "pending" },
                  options: [{ optionId: `allow-${name}`, name: "Allow once", kind: "allow_once" }],
                  _meta: { original: name },
                },
            name === "first" ? ".fake-cancel-first-request" : undefined,
          ),
        ),
      );
      record("native-parallel-cancellation-responses", { replies });
    }
    if (message.params.prompt.some((content) => content.text === "form-questions")) {
      const replies = await Promise.all(
        ["first", "second"].map((field) =>
          requestClient("elicitation/create", {
            sessionId,
            mode: "form",
            message: `Fill ${field}`,
            requestedSchema: {
              type: "object",
              properties: { answer: { type: "string", title: field } },
              required: ["answer"],
            },
            _meta: { original: field },
          }),
        ),
      );
      record("elicitation-responses", { replies });
    }
    if (message.params.prompt.some((content) => content.text === "wait-for-reconnect")) {
      await new Promise((resolve) => {
        const timer = setInterval(() => {
          if (!existsSync(join(process.cwd(), ".fake-stdio-release"))) return;
          clearInterval(timer);
          resolve();
        }, 10);
      });
    }
    if (message.params.prompt.some((content) => content.text === "wait-while-disconnected")) {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    // Mid-turn permission round trip — the exact shape task #8 has to prove
    // survives two hops (this process -> bridge-agent's inner connection ->
    // the outer Router-facing connection), mirroring
    // `acp-ws-stream.integration.test.ts`'s fakeAgent.
    await requestClient("session/request_permission", {
      sessionId,
      toolCall: { toolCallId: "tc_fake_1", title: "reply", kind: "execute", status: "pending" },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    });
    if (message.params.prompt.some((content) => content.text === "update-config")) {
      notifyClient("session/update", {
        sessionId,
        update: { sessionUpdate: "current_mode_update", currentModeId: "updated-mode" },
      });
      notifyClient("session/update", {
        sessionId,
        update: {
          sessionUpdate: "config_option_update",
          configOptions: [{ id: "confirm", name: "Confirm", type: "boolean", currentValue: true }],
        },
      });
    }
    const chunks = message.params.prompt.some(
      (content) => content.text === "wait-while-disconnected",
    )
      ? 3
      : 1;
    for (let chunk = 0; chunk < chunks; chunk += 1) {
      notifyClient("session/update", {
        sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "PONG" } },
      });
    }
    if (chunks === 3) {
      // This round trip follows every offline notification on the same
      // stdio stream. Its rejection proves the bridge consumed all chunks
      // before the test reconnects the Router.
      await requestClient("session/request_permission", {
        sessionId,
        toolCall: {
          toolCallId: "tc_offline_barrier",
          title: "offline barrier",
          kind: "execute",
          status: "pending",
        },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      });
      record("offline-turn-complete");
    }
    send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
    return;
  }
});
