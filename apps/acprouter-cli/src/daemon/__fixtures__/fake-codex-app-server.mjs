import { spawn } from "node:child_process";
import { once } from "node:events";
import readline from "node:readline";

const mode = process.argv[2] ?? "complete-first";
const terminals = new Map();
const terminated = [];
const approvals = new Map();
let heldTermination;
let heldNativeInterrupt;
let extraStarted = false;
const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
function item(threadId, turnId, itemId, processId, status = "inProgress", method = "item/started") {
  write({
    method,
    params: { threadId, turnId, item: { type: "commandExecution", id: itemId, processId, status } },
  });
}
function start(threadId, turnId, itemId, processId) {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  terminals.set(processId, { threadId, turnId, itemId, processId, child });
  child.once("close", () => terminals.delete(processId));
  item(threadId, turnId, itemId, mode === "null-process" ? null : processId);
}
const rows = (threadId) =>
  [...terminals.values()]
    .filter((terminal) => terminal.threadId === threadId)
    .map(({ itemId, processId }) => ({ itemId, processId }));
async function terminate(message) {
  const terminal = terminals.get(message.params.processId);
  if (mode === "false-termination") return write({ id: message.id, result: { terminated: false } });
  if (!terminal || terminal.threadId !== message.params.threadId)
    return write({ id: message.id, result: { terminated: false } });
  terminated.push({ threadId: terminal.threadId, processId: terminal.processId });
  terminal.child.kill();
  await once(terminal.child, "close");
  if (mode === "late-item" && !extraStarted) {
    extraStarted = true;
    start("a", "turn-a", "item-late", "process-late");
  }
  write({ id: message.id, result: { terminated: true } });
}
const lines = readline.createInterface({ input: process.stdin });
lines.on(
  "line",
  (line) =>
    void (async () => {
      const message = JSON.parse(line);
      const params = message.params ?? {};
      if (message.method === "config/read")
        return write({
          id: message.id,
          result: {
            config: { mcp_servers: { notes: { url: "https://notes.test/mcp" }, busabase: {} } },
            layers: [
              { config: { mcp_servers: { work: { url: "https://BUSABASE.com/api/mcp" } } } },
              { config: {} },
            ],
          },
        });
      if (message.method === "initialize")
        return write({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion: params.protocolVersion,
            agentCapabilities: {},
            _meta: {
              proxyConfigured: /codex-app-server\.(?:mjs|cmd)$/.test(process.env.CODEX_PATH ?? ""),
              explicitBackendPreserved:
                process.env.ACPROUTER_CODEX_REAL_PATH === "/task-owned/native-codex",
              proxyNodeConfigured: process.env.ACPROUTER_CODEX_PROXY_NODE === process.execPath,
            },
          },
        });
      if (!message.method && approvals.has(message.id)) {
        const listRequest = approvals.get(message.id);
        approvals.delete(message.id);
        write({
          id: listRequest.id,
          result: { data: rows(listRequest.params.threadId), nextCursor: null },
        });
        return;
      }
      if (message.method === "test/seed") {
        start("a", "older-turn", "item-old", "process-old");
        write({
          method: "turn/completed",
          params: { threadId: "a", turn: { id: "older-turn", status: "completed" } },
        });
        start("b", "turn-b", "item-sibling", "process-sibling");
        start("a", "turn-a", "item-current", "process-current");
        if (mode === "failed-item")
          item("a", "turn-a", "item-current", "process-current", "failed", "item/completed");
        return write({ id: message.id, result: {} });
      }
      if (message.method === "turn/interrupt") {
        if (mode === "late-native-completion-first" || mode === "late-native-reply-first") {
          heldNativeInterrupt = message;
          return;
        }
        if (mode === "interrupt-error")
          return write({ id: message.id, error: { code: -32000, message: "Already idle" } });
        if (mode === "completed-race") {
          write({ id: message.id, result: {} });
          return write({
            method: "turn/completed",
            params: { threadId: params.threadId, turn: { id: params.turnId, status: "completed" } },
          });
        }
        if (mode === "failed-race") {
          write({
            method: "turn/completed",
            params: { threadId: params.threadId, turn: { id: params.turnId, status: "failed" } },
          });
          return write({ id: message.id, result: {} });
        }
        const completed = {
          method: "turn/completed",
          params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } },
        };
        if (mode === "reply-first") {
          write({ id: message.id, result: {} });
          write(completed);
        } else {
          write(completed);
          write({ id: message.id, result: {} });
        }
        return;
      }
      if (message.method === "thread/backgroundTerminals/list") {
        if (mode === "unsupported")
          return write({ id: message.id, error: { code: -32601, message: "Unsupported" } });
        if (mode === "timeout") return;
        write({ method: "test/list-observed", params: {} });
        if (mode === "id-routing" && !extraStarted) {
          extraStarted = true;
          approvals.set(message.id, message);
          return write({ id: message.id, method: "test/approval", params: { scope: "a" } });
        }
        return write({ id: message.id, result: { data: rows(params.threadId), nextCursor: null } });
      }
      if (message.method === "thread/backgroundTerminals/terminate") {
        if (mode === "held") {
          heldTermination = message;
          return;
        }
        return terminate(message);
      }
      if (message.method === "test/release") {
        if (heldTermination) await terminate(heldTermination);
        return write({ id: message.id, result: {} });
      }
      if (message.method === "test/release-native" && heldNativeInterrupt) {
        const completed = {
          method: "turn/completed",
          params: {
            threadId: heldNativeInterrupt.params.threadId,
            turn: { id: heldNativeInterrupt.params.turnId, status: "interrupted" },
          },
        };
        if (mode === "late-native-reply-first") {
          write({ id: heldNativeInterrupt.id, result: {} });
          write(completed);
        } else {
          write(completed);
          write({ id: heldNativeInterrupt.id, result: {} });
        }
        heldNativeInterrupt = undefined;
        return write({ id: message.id, result: {} });
      }
      if (message.method === "test/inspect")
        return write({ id: message.id, result: { active: [...terminals.keys()], terminated } });
      if (message.method === "test/late-item") {
        start("a", "turn-a", "item-after-stop", "process-after-stop");
        return write({ id: message.id, result: {} });
      }
      if (message.method === "turn/start")
        return write({ id: message.id, result: { threadId: params.threadId, sameSession: true } });
      write({ id: message.id, result: params });
    })().catch(() => process.exit(2)),
);
lines.once("close", () => {
  for (const terminal of terminals.values()) terminal.child.kill();
});
