import { spawn } from "node:child_process";
import { Transform, type TransformCallback } from "node:stream";
import { CONNECTION_ENV_PREFIXES } from "busabase-sdk";
import { CliOutcomeError } from "./errors.js";

/**
 * `busabase-cli vault run --name NAME -- <command>` — run a command with named
 * Vault values in its environment, without printing them.
 *
 * The point is that the values never pass through anything an LLM reads. An
 * agent writes the command with names only; the values go straight from the
 * server into the child's environment; the child's stdout/stderr are relayed
 * with every secret replaced by `<concealed>` (variables stay readable).
 * Nothing is written to disk.
 * Modelled on 1Password's `op run`.
 *
 * What it cannot do: stop a command that deliberately writes a value to a file
 * or sends it somewhere. Concealment only catches a value that is printed.
 */

export const VAULT_CONCEALED = "<concealed>";

/** Same rule as the server's Vault item key. */
const VAULT_NAME = /^[A-Z_][A-Z0-9_]*$/;
/** Same rule for the environment variable a value is injected as. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Matches the server's limit for one request. */
export const VAULT_RUN_MAX_NAMES = 20;

export interface VaultNameMapping {
  /** The Vault item name requested from the server. */
  name: string;
  /** The environment variable it is injected as in the child. */
  env: string;
}

export type VaultSource = "personal" | "workspace" | "api_key";

export type VaultKind = "secret" | "variable";

export interface NamedRuntimeResult {
  values: Record<string, string>;
  sources: Record<string, VaultSource>;
  /** Absent from an older server; then every value is treated as a secret. */
  kinds?: Record<string, VaultKind>;
}

/**
 * The values to conceal in the child's output: every secret. A variable (a
 * region, a port, a base URL) is configuration, not a credential, and is left
 * readable: concealing a short value such as `us` or `1` would rewrite every
 * occurrence of it in ordinary output. A value whose kind the server did not
 * say is treated as a secret.
 */
export const valuesToConceal = (result: NamedRuntimeResult): string[] =>
  Object.entries(result.values)
    .filter(([name]) => result.kinds?.[name] !== "variable")
    .map(([, value]) => value);

/** `NAME` or `NAME:ENV_VAR`, repeatable; at least one, at most 20 distinct names. */
export function parseVaultNames(raw: readonly string[] | undefined): VaultNameMapping[] {
  const entries = (raw ?? []).flatMap((value) =>
    value
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean),
  );
  if (entries.length === 0) {
    throw new CliOutcomeError(
      "USAGE",
      "vault run needs at least one --name. Example: busabase-cli vault run --name OPENAI_API_KEY -- node task.js",
    );
  }
  const mappings: VaultNameMapping[] = [];
  const envs = new Set<string>();
  for (const entry of entries) {
    const [name = "", env = name, ...extra] = entry.split(":");
    if (extra.length > 0 || !VAULT_NAME.test(name)) {
      throw new CliOutcomeError(
        "USAGE",
        `Invalid --name "${entry}". Use the Vault name (uppercase letters, numbers, underscores), optionally as NAME:ENV_VAR.`,
      );
    }
    if (!ENV_NAME.test(env)) {
      throw new CliOutcomeError("USAGE", `Invalid environment variable name in --name "${entry}".`);
    }
    if (envs.has(env)) {
      throw new CliOutcomeError("USAGE", `Environment variable ${env} is set by two --name flags.`);
    }
    envs.add(env);
    mappings.push({ name, env });
  }
  const names = new Set(mappings.map((mapping) => mapping.name));
  if (names.size > VAULT_RUN_MAX_NAMES) {
    throw new CliOutcomeError(
      "USAGE",
      `vault run reads at most ${VAULT_RUN_MAX_NAMES} names per command; ${names.size} were given.`,
    );
  }
  return mappings;
}

/** The distinct Vault names to request, in first-seen order. */
export const requestedNames = (mappings: readonly VaultNameMapping[]): string[] => [
  ...new Set(mappings.map((mapping) => mapping.name)),
];

/**
 * The child's environment: the caller's, minus the credentials that can fetch the
 * values, plus the named values. Both products' variables go, because either can be
 * the one in use. This keeps the key out of anything that prints or uploads its
 * environment (a crash report, `env` in a debug log). It is not a sandbox: the child
 * runs as the same user and can still read the saved credential file, so a
 * `busabase-cli` started inside it signs in as the caller.
 */
export function childEnvironment(
  base: NodeJS.ProcessEnv,
  mappings: readonly VaultNameMapping[],
  values: Record<string, string>,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const prefix of CONNECTION_ENV_PREFIXES) {
    delete env[`${prefix}_API_KEY`];
    delete env[`${prefix}_REFRESH_TOKEN`];
  }
  for (const mapping of mappings) {
    const value = values[mapping.name];
    if (value === undefined) {
      throw new CliOutcomeError("ERROR", `The server did not return ${mapping.name}.`);
    }
    env[mapping.env] = value;
  }
  return env;
}

/** One line per value, names and scopes only — never a value. */
export function describeSources(
  mappings: readonly VaultNameMapping[],
  sources: Record<string, VaultSource>,
): string {
  const label: Record<VaultSource, string> = {
    api_key: "Agent key",
    workspace: "Space",
    personal: "personal",
  };
  return mappings
    .map((mapping) => {
      const source = sources[mapping.name];
      const target =
        mapping.env === mapping.name ? mapping.name : `${mapping.env} ← ${mapping.name}`;
      return `[busabase-cli] vault: ${target} (from ${source ? label[source] : "unknown"} Vault)`;
    })
    .join("\n");
}

/**
 * Replaces every occurrence of the given secrets in a byte stream with
 * `<concealed>`, including one that is split across two chunks.
 *
 * Only a chunk's tail that could be the START of a secret is held back until
 * the next chunk (or the end of the stream), so a value cut in half by the pipe
 * is still whole when it is matched, while ordinary output is relayed at once.
 * Longer secrets are matched first so one that contains another is concealed
 * in full.
 */
export class ConcealStream extends Transform {
  private readonly secrets: Buffer[];
  private pending: Buffer = Buffer.alloc(0);
  private static readonly replacement = Buffer.from(VAULT_CONCEALED);

  constructor(secrets: readonly string[]) {
    super();
    this.secrets = [...new Set(secrets)]
      .filter((secret) => secret.length > 0)
      .map((secret) => Buffer.from(secret))
      .sort((a, b) => b.length - a.length);
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    const buffer = Buffer.concat([this.pending, chunk]);
    const { output, rest } = this.conceal(buffer, false);
    this.pending = rest;
    if (output.length > 0) this.push(output);
    done();
  }

  override _flush(done: TransformCallback): void {
    const { output } = this.conceal(this.pending, true);
    this.pending = Buffer.alloc(0);
    if (output.length > 0) this.push(output);
    done();
  }

  private conceal(buffer: Buffer, final: boolean): { output: Buffer; rest: Buffer } {
    if (this.secrets.length === 0) return { output: buffer, rest: Buffer.alloc(0) };
    const parts: Buffer[] = [];
    let index = 0;
    let copiedFrom = 0;
    while (index < buffer.length) {
      const match = this.secrets.find(
        (secret) =>
          index + secret.length <= buffer.length &&
          buffer.compare(secret, 0, secret.length, index, index + secret.length) === 0,
      );
      if (match) {
        parts.push(buffer.subarray(copiedFrom, index), ConcealStream.replacement);
        index += match.length;
        copiedFrom = index;
        continue;
      }
      if (!final && this.couldStartSecret(buffer, index)) break;
      index += 1;
    }
    parts.push(buffer.subarray(copiedFrom, index));
    return { output: Buffer.concat(parts), rest: buffer.subarray(index) };
  }

  /** The rest of `buffer` from `index` is a proper prefix of some secret. */
  private couldStartSecret(buffer: Buffer, index: number): boolean {
    const remaining = buffer.length - index;
    return this.secrets.some(
      (secret) =>
        secret.length > remaining &&
        buffer.compare(secret, 0, remaining, index, buffer.length) === 0,
    );
  }
}

export interface RunWithValuesOptions {
  command: string;
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  secrets: readonly string[];
  /** Relay targets; default to this process's stdout/stderr. */
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
}

const SIGNAL_EXIT_BASE = 128;
const SIGNAL_NUMBERS: Partial<Record<NodeJS.Signals, number>> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGQUIT: 3,
  SIGKILL: 9,
  SIGTERM: 15,
};

/**
 * Run the child with `env`, relaying its output through `ConcealStream`, and
 * resolve with its exit code (128 + signal number when it was killed). stdin is
 * inherited so interactive commands still work. Ctrl-C and termination are
 * forwarded to the child rather than leaving it orphaned.
 */
export async function runWithValues(options: RunWithValuesOptions): Promise<number> {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const child = spawn(options.command, [...options.args], {
    env: options.env,
    stdio: ["inherit", "pipe", "pipe"],
  });
  // Not `child.killed`: Node sets it as soon as ANY signal was sent, so after a
  // Ctrl-C the child ignored, a later SIGTERM would never reach it. Forward
  // every signal until the child has actually exited.
  const forward = (signal: NodeJS.Signals) => () => {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal);
  };
  const handlers = (["SIGINT", "SIGTERM", "SIGHUP"] as const).map(
    (signal) => [signal, forward(signal)] as const,
  );
  for (const [signal, handler] of handlers) process.on(signal, handler);

  const relayed = (source: NodeJS.ReadableStream, target: NodeJS.WritableStream) =>
    new Promise<void>((resolve) => {
      const conceal = new ConcealStream(options.secrets);
      conceal.on("data", (chunk: Buffer) => target.write(chunk));
      conceal.on("end", () => resolve());
      source.pipe(conceal);
    });

  try {
    const [exit] = await Promise.all([
      new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code, signal) => resolve({ code, signal }));
      }),
      child.stdout ? relayed(child.stdout, stdout) : Promise.resolve(),
      child.stderr ? relayed(child.stderr, stderr) : Promise.resolve(),
    ]);
    if (exit.signal) return SIGNAL_EXIT_BASE + (SIGNAL_NUMBERS[exit.signal] ?? 0);
    return exit.code ?? 1;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new CliOutcomeError("USAGE", `Command not found: ${options.command}`);
    }
    throw error;
  } finally {
    for (const [signal, handler] of handlers) process.off(signal, handler);
  }
}
