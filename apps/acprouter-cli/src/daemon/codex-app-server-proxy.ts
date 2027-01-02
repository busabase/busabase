import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { Readable, Writable } from "node:stream";

/**
 * Set by a host next to the MCP server it gives a session: which of the computer's own Codex
 * connections (regular expression on name or address) that server stands in for.
 */
export const CODEX_REPLACED_MCP_ENV = "ACPROUTER_CODEX_REPLACED_MCP";
/**
 * Set to `1` by a host whose conversations are started from somewhere else: Codex asks before it
 * runs a command or changes a file, also inside its own sandbox. Its adapter offers no such mode.
 */
export const CODEX_ASK_FIRST_ENV = "ACPROUTER_CODEX_ASK_FIRST";
/** Codex's own policy for that. It takes it for a conversation, no longer from its settings. */
const ASK_FIRST_POLICY = "untrusted";

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;
type RpcId = string | number;
interface TurnProcesses {
  items: Set<string>;
  completedItems: Set<string>;
  processes: Set<string>;
  itemProcesses: Map<string, string>;
}
interface InterruptedTurn {
  threadId: string;
  turnId: string;
  processes: TurnProcesses;
  replies: Buffer[];
  acknowledged: boolean;
  completed: boolean;
  cleaning: boolean;
  dirty: boolean;
  bypassed: boolean;
  unverified: boolean;
  timer?: ReturnType<typeof setTimeout>;
}
interface Terminal {
  itemId: string;
  processId: string;
}

/** Preserve the adapter's own bundled Codex resolution when CODEX_PATH was absent. */
export function resolveCodexBackend(env: NodeJS.ProcessEnv, args: string[]) {
  const explicit = env.ACPROUTER_CODEX_REAL_PATH;
  if (explicit) return { command: explicit, args };
  for (const directory of (env.PATH ?? "").split(path.delimiter)) {
    const packageFile = path.resolve(
      directory,
      "..",
      "@agentclientprotocol/codex-acp/package.json",
    );
    try {
      const pkg = JSON.parse(readFileSync(packageFile, "utf8")) as { name?: string };
      if (pkg.name !== "@agentclientprotocol/codex-acp") continue;
      const bundled = createRequire(packageFile).resolve("@openai/codex/bin/codex.js");
      return { command: process.execPath, args: [bundled, ...args] };
    } catch {
      // npx adds several bin directories; only the adapter installation owns this dependency.
    }
  }
  throw new Error(
    "Cannot resolve the pinned ACP adapter's bundled Codex; refusing a global fallback.",
  );
}

// codex-acp 2.17 adds this override when the workspace has no permission
// settings. Let Codex resolve its own reviewer (normally the user) and any
// managed restrictions. An explicit mode goes through thread/settings/update.
function hasAdapterReviewDefault(params: Record<string, unknown>): boolean {
  const config = record(params.config);
  return (
    params.approvalsReviewer === "auto_review" &&
    !("approvalPolicy" in params || "sandbox" in params || "permissions" in params) &&
    !!config &&
    ![
      "approvals_reviewer",
      "approval_policy",
      "sandbox_mode",
      "sandbox_workspace_write",
      "default_permissions",
    ].some((key) => key in config)
  );
}

/**
 * What a conversation has until a mode is picked in it, and every mode where the person answers
 * instead of a reviewer model. Codex keeps the policy with the conversation when it is reopened.
 */
const shouldAskFirst = (method: unknown, params: Record<string, unknown>): boolean =>
  params.approvalPolicy === undefined
    ? method === "thread/start"
    : params.approvalPolicy === "on-request" && params.approvalsReviewer !== "auto_review";

/** Names of the MCP servers this computer's own Codex settings define that match the pattern. */
function configuredMcpServers(result: Record<string, unknown> | undefined, match: RegExp) {
  const layers = Array.isArray(result?.layers) ? result.layers : [];
  return [result, ...layers].flatMap((layer) =>
    Object.entries(record(record(record(layer)?.config)?.mcp_servers) ?? {})
      .filter(([name, server]) => match.test(name) || match.test(text(record(server)?.url) ?? ""))
      .map(([name]) => name),
  );
}

/**
 * Preserve native stdio while finishing only the interrupted turn's terminal processes.
 * As in Paseo, failed command items may still own running PTYs; only completed items retire them.
 * Reference: getpaseo/paseo@56e1eb334fc0acf2bc537cd9a0cafc966c4cb3cf,
 * packages/server/src/server/agent/providers/codex-app-server-agent.ts:5865–6000.
 */
export function proxyCodexAppServer(
  backend: ChildProcessWithoutNullStreams,
  input: Readable,
  output: Writable,
  options: {
    cleanupTimeoutMs?: number;
    maxFrameBytes?: number;
    onCleanupWarning?: () => void;
    /**
     * The host gave this conversation its own connection to a service. Matching connections from
     * the computer's own Codex settings (by name or address) are switched off for the
     * conversation, so Codex cannot reach the service with the person's own, wider access. Their
     * settings file is never written.
     */
    replacedMcpServers?: RegExp;
    /** See CODEX_ASK_FIRST_ENV. Picking "Auto review" or "Full access" still loosens it. */
    askFirst?: boolean;
  } = {},
): Promise<number> {
  const cleanupTimeoutMs = options.cleanupTimeoutMs ?? 8000;
  const maxFrameBytes = options.maxFrameBytes ?? 32 * 1024 * 1024;
  const turns = new Map<string, TurnProcesses>();
  const interrupted = new Map<string, InterruptedTurn>();
  const interruptRequests = new Map<RpcId, InterruptedTurn>();
  const privateRequests = new Map<
    string,
    { state: InterruptedTurn; resolve(value: unknown): void; reject(error: Error): void }
  >();
  const retiredRequests = new Set<string>();
  const replaced = new Set<string>();
  const settingsReads = new Set<RpcId>();
  const namespace = `acprouter-stop-${crypto.randomUUID()}`;
  let sequence = 0;
  let failed = false;
  const key = (threadId: string, turnId: string) => JSON.stringify([threadId, turnId]);
  return new Promise<number>((resolve, reject) => {
    const flush = (state: InterruptedTurn) => {
      if (state.timer) clearTimeout(state.timer);
      state.timer = undefined;
      for (const frame of state.replies.splice(0)) output.write(frame);
    };
    const prune = () => {
      for (const [id, state] of interrupted) {
        if (interrupted.size <= 64) break;
        if (state.timer || state.cleaning || [...interruptRequests.values()].includes(state))
          continue;
        interrupted.delete(id);
        turns.delete(id);
      }
    };
    const bypass = (state: InterruptedTurn) => {
      state.bypassed = true;
      state.cleaning = false;
      for (const [id, request] of privateRequests) {
        if (request.state !== state) continue;
        privateRequests.delete(id);
        retiredRequests.add(id);
        request.reject(new Error("Native turn completed without interrupted cleanup."));
      }
      flush(state);
      interrupted.delete(key(state.threadId, state.turnId));
      turns.delete(key(state.threadId, state.turnId));
    };
    const unverified = (state: InterruptedTurn) => {
      if (state.unverified || state.bypassed || failed) return;
      state.unverified = true;
      state.cleaning = false;
      for (const [id, request] of privateRequests) {
        if (request.state !== state) continue;
        privateRequests.delete(id);
        retiredRequests.add(id);
        request.reject(new Error("Native cleanup attempt ended."));
      }
      while (retiredRequests.size > 128)
        retiredRequests.delete(retiredRequests.values().next().value as string);
      // Preserve the native result and SDK. Cleanup support is best-effort, not
      // a reason to kill an unrelated terminal or synthesize a successful stop.
      (
        options.onCleanupWarning ??
        (() =>
          console.error(
            "[acprouter] Codex background cleanup unverified; native session remains connected.",
          ))
      )();
      flush(state);
      prune();
    };
    const fail = () => {
      if (failed) return;
      failed = true;
      const error = new Error("Native Codex transport failed.");
      for (const state of interrupted.values()) if (state.timer) clearTimeout(state.timer);
      for (const request of privateRequests.values()) request.reject(error);
      privateRequests.clear();
      backend.stdin.end();
      reject(error);
    };
    const send = (state: InterruptedTurn, method: string, params: Record<string, unknown>) =>
      new Promise<unknown>((accept, decline) => {
        if (failed || state.unverified || state.bypassed)
          return decline(new Error("Native cleanup attempt ended."));
        const id = `${namespace}:${++sequence}`;
        privateRequests.set(id, { state, resolve: accept, reject: decline });
        backend.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
      });
    const list = async (state: InterruptedTurn): Promise<Terminal[]> => {
      const terminals: Terminal[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      for (let page = 0; page < 16; page++) {
        const result = record(
          await send(state, "thread/backgroundTerminals/list", {
            threadId: state.threadId,
            limit: 100,
            ...(cursor ? { cursor } : {}),
          }),
        );
        if (!result || !Array.isArray(result.data)) throw new Error("Invalid terminal list.");
        for (const raw of result.data) {
          const item = record(raw);
          const itemId = text(item?.itemId);
          const processId = text(item?.processId);
          if (!itemId || !processId) throw new Error("Invalid terminal identity.");
          terminals.push({ itemId, processId });
        }
        if (result.nextCursor === null) return terminals;
        cursor = text(result.nextCursor);
        if (!cursor || seen.has(cursor)) throw new Error("Invalid terminal pagination.");
        seen.add(cursor);
      }
      throw new Error("Terminal pagination exceeded the bounded stop budget.");
    };
    const arm = (state: InterruptedTurn) => {
      if (!state.timer) {
        state.timer = setTimeout(() => unverified(state), cleanupTimeoutMs);
        state.timer.unref?.();
      }
    };
    const clean = async (state: InterruptedTurn) => {
      const owned = (terminal: Terminal) =>
        !state.processes.completedItems.has(terminal.itemId) &&
        (state.processes.items.has(terminal.itemId) ||
          state.processes.processes.has(terminal.processId));
      for (let sweep = 0; sweep < 4; sweep++) {
        if (state.unverified || state.bypassed) return;
        state.dirty = false;
        const candidates = (await list(state)).filter(owned);
        if (state.unverified || state.bypassed) return;
        const requested = new Set<string>();
        for (const terminal of candidates) {
          if (requested.has(terminal.processId)) continue;
          requested.add(terminal.processId);
          const result = record(
            await send(state, "thread/backgroundTerminals/terminate", {
              threadId: state.threadId,
              processId: terminal.processId,
            }),
          );
          if (typeof result?.terminated !== "boolean")
            throw new Error("Invalid termination response.");
        }
        const remaining = (await list(state)).filter(owned);
        if (!remaining.length && !state.dirty) {
          for (const terminal of candidates) state.processes.processes.delete(terminal.processId);
          return;
        }
        // PTY exits and late native item notifications may settle on the next tick.
        await new Promise((settle) => setTimeout(settle, 25));
      }
      throw new Error("Interrupted command processes remain running.");
    };
    const schedule = (state: InterruptedTurn) => {
      if (
        state.cleaning ||
        !state.completed ||
        !state.acknowledged ||
        state.bypassed ||
        state.unverified ||
        failed
      )
        return;
      state.cleaning = true;
      arm(state);
      void clean(state)
        .then(() => {
          if (failed || state.bypassed || state.unverified) return;
          state.cleaning = false;
          flush(state);
          prune();
        })
        .catch(() => unverified(state));
    };
    const parse = (frame: Buffer) => {
      try {
        return record(JSON.parse(frame.toString("utf8")));
      } catch {
        return undefined;
      }
    };
    const frames = (stream: Readable, receive: (frame: Buffer) => void) => {
      let pending = Buffer.alloc(0);
      stream.on("data", (chunk: Buffer) => {
        pending = Buffer.concat([pending, Buffer.from(chunk)]);
        let end = pending.indexOf(10);
        while (end >= 0) {
          const frame = pending.subarray(0, end + 1);
          pending = pending.subarray(end + 1);
          if (frame.length > maxFrameBytes) return fail();
          receive(frame);
          end = pending.indexOf(10);
        }
        if (pending.length > maxFrameBytes) fail();
      });
      stream.on("end", () => {
        if (pending.length) receive(pending);
      });
      stream.on("error", fail);
    };
    frames(input, (frame) => {
      if (failed) return;
      const message = parse(frame);
      const params = record(message?.params);
      if (message?.method === "thread/start" && params && hasAdapterReviewDefault(params)) {
        delete params.approvalsReviewer;
        frame = Buffer.from(`${JSON.stringify(message)}\n`);
      }
      if (options.askFirst && params && shouldAskFirst(message?.method, params)) {
        params.approvalPolicy = ASK_FIRST_POLICY;
        frame = Buffer.from(`${JSON.stringify(message)}\n`);
      }
      // The adapter always reads the settings before it starts or reopens a thread.
      if (options.replacedMcpServers && message?.method === "config/read")
        settingsReads.add(message.id as RpcId);
      if (
        replaced.size > 0 &&
        params &&
        (message?.method === "thread/start" ||
          message?.method === "thread/resume" ||
          message?.method === "thread/fork")
      ) {
        const config = record(params.config);
        const requested = record(config?.mcp_servers);
        const off = [...replaced].filter((name) => !(requested && name in requested));
        params.config = {
          ...config,
          mcp_servers: {
            ...requested,
            ...Object.fromEntries(off.map((name) => [name, { enabled: false }])),
          },
        };
        frame = Buffer.from(`${JSON.stringify(message)}\n`);
      }
      const threadId = text(params?.threadId);
      const turnId = text(params?.turnId);
      if (
        message?.method === "turn/interrupt" &&
        threadId &&
        turnId &&
        (typeof message.id === "number" || typeof message.id === "string")
      ) {
        const id = key(threadId, turnId);
        const processes = turns.get(id) ?? {
          items: new Set<string>(),
          completedItems: new Set<string>(),
          processes: new Set<string>(),
          itemProcesses: new Map<string, string>(),
        };
        turns.set(id, processes);
        const state = interrupted.get(id) ?? {
          threadId,
          turnId,
          processes,
          replies: [],
          acknowledged: false,
          completed: false,
          cleaning: false,
          dirty: false,
          bypassed: false,
          unverified: false,
        };
        interrupted.set(id, state);
        interruptRequests.set(message.id, state);
        arm(state);
      }
      if (!backend.stdin.write(frame)) input.pause();
    });
    frames(backend.stdout, (frame) => {
      if (failed) return;
      const message = parse(frame);
      if (!message?.method && typeof message?.id === "string" && retiredRequests.delete(message.id))
        return;
      // Opposite-direction JSON-RPC requests may legally share an id with our requests.
      if (!message?.method && typeof message?.id === "string" && privateRequests.has(message.id)) {
        const request = privateRequests.get(message.id);
        privateRequests.delete(message.id);
        if (message.error) request?.reject(new Error("Native terminal operation failed."));
        else request?.resolve(message.result);
        return;
      }
      if (
        options.replacedMcpServers &&
        !message?.method &&
        settingsReads.delete(message?.id as RpcId)
      )
        for (const name of configuredMcpServers(
          record(message?.result),
          options.replacedMcpServers,
        ))
          replaced.add(name);
      const params = record(message?.params);
      const item = record(params?.item);
      const threadId = text(params?.threadId);
      const turnId = text(params?.turnId);
      if (
        threadId &&
        turnId &&
        item?.type === "commandExecution" &&
        text(item.id) &&
        (message?.method === "item/started" || message?.method === "item/completed")
      ) {
        const id = key(threadId, turnId);
        const existing = turns.get(id);
        // A background completion can follow its already-retired model turn.
        if (message.method === "item/completed" && !existing) {
          if (!output.write(frame)) backend.stdout.pause();
          return;
        }
        const processes = existing ?? {
          items: new Set<string>(),
          completedItems: new Set<string>(),
          processes: new Set<string>(),
          itemProcesses: new Map<string, string>(),
        };
        turns.set(id, processes);
        const processId = text(item.processId) ?? processes.itemProcesses.get(item.id as string);
        if (processId) processes.itemProcesses.set(item.id as string, processId);
        if (item.status === "completed") {
          processes.completedItems.add(item.id as string);
          processes.items.delete(item.id as string);
          if (processId) processes.processes.delete(processId);
        } else {
          processes.items.add(item.id as string);
          if (processId) processes.processes.add(processId);
          const state = interrupted.get(id);
          if (state) {
            state.dirty = true;
            schedule(state);
          }
        }
      }
      const completed = record(params?.turn);
      const completedId = text(completed?.id);
      if (message?.method === "turn/completed" && threadId && completedId) {
        const id = key(threadId, completedId);
        const state = interrupted.get(id);
        if (state && completed?.status === "interrupted") {
          if (state.unverified) {
            if (!output.write(frame)) backend.stdout.pause();
            return;
          }
          state.completed = true;
          state.replies.push(frame);
          schedule(state);
          return;
        }
        if (state) bypass(state);
        if (!state) turns.delete(id);
      }
      if (
        !message?.method &&
        (typeof message?.id === "number" || typeof message?.id === "string")
      ) {
        const state = interruptRequests.get(message.id);
        if (state) {
          interruptRequests.delete(message.id);
          if (message.error || state.bypassed || state.unverified) {
            if (message.error) bypass(state);
            if (!output.write(frame)) backend.stdout.pause();
            return;
          }
          state.acknowledged = true;
          state.replies.push(frame);
          schedule(state);
          return;
        }
      }
      if (!output.write(frame)) backend.stdout.pause();
    });
    backend.stdin.on("drain", () => input.resume());
    output.on("drain", () => backend.stdout.resume());
    backend.stdin.on("error", fail);
    input.on("end", () => backend.stdin.end());
    backend.once("error", fail);
    backend.once("close", (code) => {
      if (failed) return;
      if ([...interrupted.values()].some((state) => state.timer)) return fail();
      resolve(code ?? 1);
    });
  });
}

export async function runCodexAppServerProxy(): Promise<number> {
  const args = process.argv.slice(2);
  const env = { ...process.env };
  const askFirst = env[CODEX_ASK_FIRST_ENV] === "1";
  delete env[CODEX_ASK_FIRST_ENV];
  const backend = resolveCodexBackend(process.env, args);
  if (env.ACPROUTER_CODEX_REAL_PATH) env.CODEX_PATH = env.ACPROUTER_CODEX_REAL_PATH;
  else delete env.CODEX_PATH;
  delete env.ACPROUTER_CODEX_REAL_PATH;
  delete env.ACPROUTER_CODEX_PROXY_NODE;
  const replaced = env[CODEX_REPLACED_MCP_ENV];
  delete env[CODEX_REPLACED_MCP_ENV];
  const shell = process.platform === "win32" && backend.command !== process.execPath;
  const child = spawn(shell ? `"${backend.command}"` : backend.command, backend.args, {
    env,
    stdio: ["pipe", "pipe", "pipe"],
    ...(shell ? { shell: true } : {}),
  });
  child.stderr.pipe(process.stderr);
  try {
    if (args[0] !== "app-server") {
      process.stdin.pipe(child.stdin);
      child.stdout.pipe(process.stdout);
      return await new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? 1));
      });
    }
    return await proxyCodexAppServer(child, process.stdin, process.stdout, {
      replacedMcpServers: replaced ? new RegExp(replaced, "i") : undefined,
      askFirst,
    });
  } finally {
    // Resource cleanup on transport failure is not a successful stop fallback.
    if (child.exitCode === null && !child.killed) child.kill();
    // Codex is gone, and our open stdin would keep this process: its adapter would wait for ever.
    process.stdin.destroy();
  }
}
