import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { describe, expect, it, vi } from "vitest";
import { turnJitOff } from "./jit-off";

const fake = (jit: string | null, unsafe = vi.fn(async (_query: string) => [])) => ({
  sql: Object.assign(async () => [{ jit }], { unsafe }) as unknown as postgres.Sql,
  unsafe,
});

describe("switching the JIT compiler off", () => {
  it.each(["off", null])("leaves it alone when it is %s", async (jit) => {
    const { sql, unsafe } = fake(jit);
    await turnJitOff(sql, () => {});
    expect(unsafe).not.toHaveBeenCalled();
  });

  it("lets the start go on when the database refuses", async () => {
    const log: string[] = [];
    const { sql } = fake(
      "on",
      vi.fn(async () => {
        throw new Error("permission denied");
      }),
    );
    await turnJitOff(sql, (line) => log.push(line));
    expect(log).toEqual(["jit: could not be switched off, going on: permission denied"]);
  });
});

/**
 * Needs a real PostgreSQL, whose user may create databases and roles:
 * JIT_OFF_PG_TEST_URL=postgres://… npx vitest run db/jit-off.test.ts
 */
const adminUrl = process.env.JIT_OFF_PG_TEST_URL?.trim();

it.skipIf(!adminUrl)("works for an ordinary role, in its own database only", async () => {
  const name = `jit_${randomUUID().replaceAll("-", "")}`;
  const admin = postgres(adminUrl ?? "", { max: 1 });
  const as = (user: string, password: string, database: string) => {
    const url = new URL(adminUrl ?? "");
    Object.assign(url, { username: user, password, pathname: `/${database}` });
    return postgres(url.toString(), { max: 1, onnotice: () => {} });
  };
  const jitOf = async (client: postgres.Sql) => {
    const [row] = await client<{ jit: string }[]>`select current_setting('jit') as jit`;
    await client.end();
    return row?.jit;
  };
  try {
    await admin.unsafe(`CREATE ROLE "${name}" LOGIN PASSWORD 'app'`);
    await admin.unsafe(`CREATE DATABASE "${name}"`);
    const log: string[] = [];
    const app = as(name, "app", name);
    await turnJitOff(app, (line) => log.push(line));
    await app.end();
    const next = as(name, "app", name);
    await turnJitOff(next, (line) => log.push(line));
    await next.end();
    expect(log).toEqual(["jit: switched off for new connections.", "jit: off."]);
    expect(await jitOf(as(name, "app", name))).toBe("off");
    expect(await jitOf(as(name, "app", "postgres"))).toBe("on");
    const { password, username } = new URL(adminUrl ?? "");
    expect(await jitOf(as(username, password, name))).toBe("on");
  } finally {
    await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.unsafe(`DROP ROLE IF EXISTS "${name}"`);
    await admin.end();
  }
});
