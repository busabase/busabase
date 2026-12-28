import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { runCli } from "./run";
import {
  ConcealStream,
  childEnvironment,
  describeSources,
  parseVaultNames,
  runWithValues,
  VAULT_CONCEALED,
  valuesToConceal,
} from "./vault-command";

const concealAll = async (secrets: string[], chunks: string[]): Promise<string> => {
  const stream = new ConcealStream(secrets);
  const output: Buffer[] = [];
  stream.on("data", (chunk: Buffer) => output.push(chunk));
  const ended = once(stream, "end");
  for (const chunk of chunks) stream.write(Buffer.from(chunk));
  stream.end();
  await ended;
  return Buffer.concat(output).toString();
};

describe("ConcealStream", () => {
  it("replaces every occurrence of a secret", async () => {
    expect(await concealAll(["s3cr3t"], ["token=s3cr3t and again s3cr3t\n"])).toBe(
      `token=${VAULT_CONCEALED} and again ${VAULT_CONCEALED}\n`,
    );
  });

  it("still conceals a secret split across chunk boundaries", async () => {
    const secret = "sk-live-abcdefghijklmnop";
    const text = `before ${secret} after`;
    for (let cut = 1; cut < text.length; cut += 1) {
      const output = await concealAll([secret], [text.slice(0, cut), text.slice(cut)]);
      expect(output, `cut at ${cut}`).toBe(`before ${VAULT_CONCEALED} after`);
    }
    const byteByByte = await concealAll([secret], [...text]);
    expect(byteByByte).toBe(`before ${VAULT_CONCEALED} after`);
  });

  it("conceals the longer secret in full when one contains another", async () => {
    expect(await concealAll(["abc", "abcdef"], ["x abcdef y abc z"])).toBe(
      `x ${VAULT_CONCEALED} y ${VAULT_CONCEALED} z`,
    );
  });

  it("passes output through unchanged when there is nothing to conceal", async () => {
    expect(await concealAll([""], ["plain output"])).toBe("plain output");
    expect(await concealAll(["zzz"], ["plain ", "output"])).toBe("plain output");
  });

  it("relays ordinary output at once and holds back only a possible secret prefix", () => {
    const stream = new ConcealStream(["sk-live-abcdef"]);
    const seen: string[] = [];
    stream.on("data", (chunk: Buffer) => seen.push(chunk.toString()));
    stream.write(Buffer.from("progress 10%\n"));
    expect(seen.join("")).toBe("progress 10%\n");
    stream.write(Buffer.from("key sk-li"));
    expect(seen.join("")).toBe("progress 10%\nkey ");
  });
});

describe("parseVaultNames", () => {
  it("accepts repeated, comma-separated and renamed names", () => {
    expect(parseVaultNames(["OPENAI_API_KEY", "DB_URL:DATABASE_URL,REGION"])).toEqual([
      { name: "OPENAI_API_KEY", env: "OPENAI_API_KEY" },
      { name: "DB_URL", env: "DATABASE_URL" },
      { name: "REGION", env: "REGION" },
    ]);
  });

  it("refuses no names, patterns, bad env names, duplicate targets and too many names", () => {
    expect(() => parseVaultNames([])).toThrow(/at least one --name/);
    expect(() => parseVaultNames(["OPENAI_*"])).toThrow(/Invalid --name/);
    expect(() => parseVaultNames(["lowercase"])).toThrow(/Invalid --name/);
    expect(() => parseVaultNames(["A:1BAD"])).toThrow(/environment variable/);
    expect(() => parseVaultNames(["A:SAME", "B:SAME"])).toThrow(/set by two/);
    const many = Array.from({ length: 21 }, (_, index) => `NAME_${index}`);
    expect(() => parseVaultNames(many)).toThrow(/at most 20/);
  });
});

describe("childEnvironment", () => {
  it("adds the values and drops both products' credentials", () => {
    const env = childEnvironment(
      {
        PATH: "/bin",
        BUSABASE_API_KEY: "sk_parent",
        BUSABASE_REFRESH_TOKEN: "rt_parent",
        VIKABASE_API_KEY: "sk_other",
        VIKABASE_REFRESH_TOKEN: "rt_other",
      },
      [{ name: "DB_URL", env: "DATABASE_URL" }],
      { DB_URL: "postgres://x" },
    );
    expect(env).toEqual({ PATH: "/bin", DATABASE_URL: "postgres://x" });
  });
});

describe("valuesToConceal", () => {
  it("conceals secrets and leaves variables readable", () => {
    expect(
      valuesToConceal({
        values: { OPENAI_API_KEY: "sk-fixture-123", REGION: "us", PORT: "1" },
        sources: { OPENAI_API_KEY: "personal", REGION: "workspace", PORT: "workspace" },
        kinds: { OPENAI_API_KEY: "secret", REGION: "variable", PORT: "variable" },
      }),
    ).toEqual(["sk-fixture-123"]);
  });

  it("treats a value of unknown kind as a secret, so an older server conceals everything", () => {
    expect(
      valuesToConceal({
        values: { OPENAI_API_KEY: "sk-fixture-123", REGION: "us" },
        sources: { OPENAI_API_KEY: "personal", REGION: "workspace" },
      }),
    ).toEqual(["sk-fixture-123", "us"]);
  });

  it("keeps ordinary output intact when a short variable is injected", async () => {
    const secrets = valuesToConceal({
      values: { TOKEN: "s3cr3t-value", REGION: "us", PORT: "1" },
      sources: { TOKEN: "personal", REGION: "workspace", PORT: "workspace" },
      kinds: { TOKEN: "secret", REGION: "variable", PORT: "variable" },
    });
    expect(await concealAll(secrets, ["Processed 12 users in 1.1s with s3cr3t-value\n"])).toBe(
      `Processed 12 users in 1.1s with ${VAULT_CONCEALED}\n`,
    );
  });
});

describe("describeSources", () => {
  it("names each variable and its scope, never a value", () => {
    expect(
      describeSources(
        [
          { name: "OPENAI_API_KEY", env: "OPENAI_API_KEY" },
          { name: "DB_URL", env: "DATABASE_URL" },
        ],
        { OPENAI_API_KEY: "api_key", DB_URL: "workspace" },
      ),
    ).toBe(
      [
        "[busabase-cli] vault: OPENAI_API_KEY (from Agent key Vault)",
        "[busabase-cli] vault: DATABASE_URL ← DB_URL (from Space Vault)",
      ].join("\n"),
    );
  });
});

describe("runWithValues", () => {
  const collect = () => {
    const stream = new PassThrough();
    const chunks: Buffer[] = [];
    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    return { stream, text: () => Buffer.concat(chunks).toString() };
  };

  it("gives the child the value, conceals it in both streams, and returns its exit code", async () => {
    const stdout = collect();
    const stderr = collect();
    const code = await runWithValues({
      command: process.execPath,
      args: [
        "-e",
        "process.stdout.write('out:' + process.env.TOKEN + '\\n'); process.stderr.write('err:' + process.env.TOKEN + '\\n'); process.exit(3)",
      ],
      env: { ...process.env, TOKEN: "very-secret-value" },
      secrets: ["very-secret-value"],
      stdout: stdout.stream,
      stderr: stderr.stream,
    });
    expect(code).toBe(3);
    expect(stdout.text()).toBe(`out:${VAULT_CONCEALED}\n`);
    expect(stderr.text()).toBe(`err:${VAULT_CONCEALED}\n`);
  });

  it("keeps forwarding signals after one the child ignored", async () => {
    const stdout = collect();
    const ready = new Promise<void>((resolve) => {
      stdout.stream.on("data", (chunk: Buffer) => {
        if (chunk.toString().includes("ready")) resolve();
      });
    });
    const running = runWithValues({
      command: process.execPath,
      args: [
        "-e",
        "process.on('SIGINT', () => console.log('ignored SIGINT')); process.on('SIGTERM', () => { console.log('got SIGTERM'); process.exit(0); }); console.log('ready'); setInterval(() => {}, 1000)",
      ],
      env: process.env,
      secrets: [],
      stdout: stdout.stream,
      stderr: collect().stream,
    });
    await ready;
    process.emit("SIGINT");
    await vi.waitFor(() => expect(stdout.text()).toContain("ignored SIGINT"));
    process.emit("SIGTERM");
    expect(await running).toBe(0);
    expect(stdout.text()).toContain("got SIGTERM");
  });

  it("reports a missing command as a usage error", async () => {
    await expect(
      runWithValues({
        command: "busabase-cli-test-no-such-command",
        args: [],
        env: process.env,
        secrets: [],
        stdout: collect().stream,
        stderr: collect().stream,
      }),
    ).rejects.toThrow(/Command not found/);
  });
});

describe("busabase-cli vault run over HTTP", () => {
  const readBody = async (request: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString();
  };

  const withServer = async (
    respond: (body: string) => { status: number; json: unknown },
    run: (
      baseUrl: string,
      calls: Array<{ method?: string; url?: string; body: string }>,
    ) => Promise<void>,
  ) => {
    const calls: Array<{ method?: string; url?: string; body: string }> = [];
    const server = createServer(async (request, response) => {
      const body = await readBody(request);
      calls.push({ method: request.method, url: request.url, body });
      const reply = respond(body);
      response.statusCode = reply.status;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(reply.json));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls);
    } finally {
      server.close();
    }
  };

  it("requests only the named values, injects them, and never prints them (no kinds: all concealed)", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    const processStderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await withServer(
        () => ({
          status: 200,
          json: {
            values: { OPENAI_API_KEY: "sk-fixture-123", REGION: "eu-west-9" },
            sources: { OPENAI_API_KEY: "api_key", REGION: "workspace" },
          },
        }),
        async (baseUrl, calls) => {
          const code = await runCli([
            "--base-url",
            baseUrl,
            "--api-key",
            "fixture-key",
            "vault",
            "run",
            "--name",
            "OPENAI_API_KEY",
            "--name",
            "REGION:AWS_REGION",
            "--",
            process.execPath,
            "-e",
            "console.log('key=' + process.env.OPENAI_API_KEY); console.log('region=' + process.env.AWS_REGION); console.log('cli-key=' + (process.env.BUSABASE_API_KEY ?? 'none'))",
          ]);
          expect(code, stderr.mock.calls.map((call) => String(call[0])).join("\n")).toBe(0);
          expect(calls).toEqual([
            {
              method: "POST",
              url: "/api/v1/vault/runtime",
              body: '{"names":["OPENAI_API_KEY","REGION"]}',
            },
          ]);
        },
      );
      const printed = stdout.mock.calls.map((call) => String(call[0])).join("");
      expect(printed).toContain(`key=${VAULT_CONCEALED}`);
      expect(printed).toContain(`region=${VAULT_CONCEALED}`);
      expect(printed).toContain("cli-key=none");
      const diagnostics = [
        ...stderr.mock.calls.map((call) => String(call[0])),
        ...processStderr.mock.calls.map((call) => String(call[0])),
      ].join("\n");
      expect(diagnostics).toContain("OPENAI_API_KEY (from Agent key Vault)");
      expect(`${printed}\n${diagnostics}`).not.toContain("sk-fixture-123");
      expect(`${printed}\n${diagnostics}`).not.toContain("eu-west-9");
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
      processStderr.mockRestore();
    }
  });

  it("shows variables as they are and conceals only secrets", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await withServer(
        () => ({
          status: 200,
          json: {
            values: { OPENAI_API_KEY: "sk-fixture-123", REGION: "us" },
            sources: { OPENAI_API_KEY: "personal", REGION: "workspace" },
            kinds: { OPENAI_API_KEY: "secret", REGION: "variable" },
          },
        }),
        async (baseUrl) => {
          const code = await runCli([
            "--base-url",
            baseUrl,
            "--api-key",
            "fixture-key",
            "vault",
            "run",
            "--name",
            "OPENAI_API_KEY,REGION",
            "--",
            process.execPath,
            "-e",
            "console.log('key=' + process.env.OPENAI_API_KEY + ' region=' + process.env.REGION + ' users=12')",
          ]);
          expect(code, stderr.mock.calls.map((call) => String(call[0])).join("\n")).toBe(0);
        },
      );
      const printed = stdout.mock.calls.map((call) => String(call[0])).join("");
      expect(printed).toContain(`key=${VAULT_CONCEALED} region=us users=12`);
      expect(printed).not.toContain("sk-fixture-123");
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
  });

  it("runs nothing and exits 4 when a name does not resolve, without retrying", async () => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    const stdout = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await withServer(
        () => ({
          status: 404,
          json: {
            error:
              "The requested secret or variable does not exist or cannot be read with this Agent key. Check it in Account Settings > Vault.",
            code: "NOT_FOUND",
          },
        }),
        async (baseUrl, calls) => {
          const code = await runCli([
            "--base-url",
            baseUrl,
            "--api-key",
            "fixture-key",
            "vault",
            "run",
            "--name",
            "MISSING",
            "--",
            process.execPath,
            "-e",
            "console.log('should-not-run')",
          ]);
          expect(code).toBe(4);
          expect(calls).toHaveLength(1);
        },
      );
      expect(stdout.mock.calls.map((call) => String(call[0])).join("")).not.toContain(
        "should-not-run",
      );
    } finally {
      stderr.mockRestore();
      stdout.mockRestore();
    }
  });

  it("does not retry the throttle answer", async () => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await withServer(
        () => ({
          status: 429,
          json: { error: "Too many Vault requests.", code: "TOO_MANY_REQUESTS" },
        }),
        async (baseUrl, calls) => {
          const code = await runCli([
            "--base-url",
            baseUrl,
            "--api-key",
            "fixture-key",
            "vault",
            "run",
            "--name",
            "OPENAI_API_KEY",
            "--",
            "true",
          ]);
          expect(code).toBe(7);
          expect(calls).toHaveLength(1);
        },
      );
    } finally {
      stderr.mockRestore();
    }
  });
});
