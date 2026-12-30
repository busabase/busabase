import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stopStatementsOnAbort } from "../src/db/stop-statements";
import { SmallPostgres } from "./helpers/small-postgres";

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const until = async (isTrue: () => boolean) => {
  for (let i = 0; i < 200 && !isTrue(); i++) await sleep(5);
  expect(isTrue()).toBe(true);
};
const SLOW = "select 'never answered'";
const gone = new Error("the reader went away");

describe("a transaction whose reader goes away", () => {
  let server: SmallPostgres;
  let client: ReturnType<typeof postgres>;
  let reader: AbortController;

  beforeEach(async () => {
    server = new SmallPostgres();
    const port = await server.start();
    // One connection, and it is the one in use: a cancel has to get through anyway.
    client = postgres({
      host: "127.0.0.1",
      port,
      user: "u",
      database: "d",
      password: "",
      ssl: false,
      max: 1,
      fetch_types: false,
      backoff: () => 0,
      connect_timeout: 1,
    });
    reader = new AbortController();
  });
  afterEach(async () => {
    await client.end({ timeout: 0 });
    await server.stop();
  });

  /** "done", or the code or message of the error; Drizzle wraps the one that counts. */
  const ending = (work: Promise<unknown>): Promise<string> =>
    work.then(
      () => "done",
      (error: { code?: string; message: string; cause?: { code?: string; message: string } }) => {
        const why = error.cause ?? error;
        return why.code ?? why.message;
      },
    );
  const transaction = (work: (run: (statement: string) => Promise<unknown>) => Promise<unknown>) =>
    ending(
      drizzle(client).transaction((tx) =>
        stopStatementsOnAbort(tx, reader.signal, () => work((statement) => tx.execute(statement))),
      ),
    );
  const running = () => server.unanswered.size === 1;

  it("ends the running statement and gives the connection back", async () => {
    const outcome = transaction((run) => run(SLOW));
    await until(running);
    reader.abort(gone);
    expect(await outcome).toBe("57014");
    await client.unsafe("select 'the next one'");
    const used = server.connectionOf(SLOW);
    expect(server.statementsOn(used)).toEqual([
      expect.stringMatching(/^begin/),
      SLOW,
      "(cancel)",
      "rollback",
      "select 'the next one'",
    ]);
  });

  it("starts no other statement", async () => {
    const outcome = transaction(async (run) => {
      await run(SLOW).catch(() => undefined);
      await run("select 'more'");
    });
    await until(running);
    reader.abort(gone);
    expect(await outcome).toBe(gone.message);
    expect(server.seen.some((one) => one.statement === "select 'more'")).toBe(false);
  });

  it("does not let a late cancel hit whoever has the connection next", async () => {
    server.cancelTakesMs = 150;
    const outcome = transaction((run) => run(SLOW));
    await until(running);
    reader.abort(gone);
    // The statement is through by itself while the request to cancel is on its way.
    await sleep(30);
    const used = server.connectionOf(SLOW);
    server.finish(used);
    const next = client.unsafe("select 'somebody else'").execute();
    expect(await outcome).toBe("done");
    await next;
    const order = server.statementsOn(used);
    expect(order.indexOf("(cancel)")).toBeGreaterThan(0);
    expect(order.indexOf("(cancel)")).toBeLessThan(order.indexOf("commit"));
    expect(order.at(-1)).toBe("select 'somebody else'");
  });

  it("does not hang when the reader goes in the moment a statement is made", async () => {
    // On the driver itself: between making a query and sending it there is one short moment.
    const outcome = ending(
      client.begin((sql) =>
        stopStatementsOnAbort({ session: { client: sql } }, reader.signal, async () => {
          const made = sql.unsafe(SLOW).execute();
          reader.abort(gone);
          await made;
        }),
      ),
    );
    expect(await Promise.race([outcome, sleep(1_500).then(() => "waits forever")])).toBe("57014");
    await client.unsafe("select 'the next one'");
  });

  it("waits for the statement as before when the cancel does not get through", async () => {
    const outcome = transaction((run) => run(SLOW));
    await until(running);
    const used = server.connectionOf(SLOW);
    await server.refuseNewConnections();
    reader.abort(gone);
    await sleep(50);
    server.finish(used);
    expect(await outcome).toBe("done");
    expect(server.statementsOn(used)).not.toContain("(cancel)");
  });

  it("changes nothing for a reader who stays", async () => {
    expect(
      await transaction(async (run) => {
        await run("select 1");
        await run("select 2");
      }),
    ).toBe("done");
    reader.abort(gone);
    await client.unsafe("select 3");
    expect(server.statementsOn(0).slice(1)).toEqual(["select 1", "select 2", "commit", "select 3"]);
  });

  it("runs the work as it is on a database that cannot be interrupted", async () => {
    const pglite = { session: { client: { query: () => undefined } } };
    expect(await stopStatementsOnAbort(pglite, reader.signal, async () => "read")).toBe("read");
  });
});
