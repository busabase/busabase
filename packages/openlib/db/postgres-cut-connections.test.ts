import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";

/**
 * What the pool does after the server ends a connection that somebody still holds:
 * a transaction over its time limit, a database restart, a failover.
 *
 * postgres.js 3.4.8 (and 3.4.9) gets this wrong, and these tests stand for
 * `patches/postgres@3.4.8.patch`. Without it:
 * - the slot in the pool can be lost for good: queries given to it wait forever;
 * - the rest of the cut transaction runs in whatever transaction has the slot next,
 *   up to and including its "commit";
 * - the error meant for the cut statement is handed to the next one;
 * - statements caught in between never get an answer.
 *
 * The server here speaks just enough of the PostgreSQL protocol to be cut at an
 * exact moment, so this runs without a database.
 */
type Seen = { connection: number; statement: string };

const message = (type: string, body: Buffer = Buffer.alloc(0)): Buffer => {
  const head = Buffer.alloc(5);
  head.write(type, 0, "latin1");
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
};
const text = (value: string): Buffer => Buffer.from(`${value}\0`, "utf8");

/** A PostgreSQL that accepts everything, returns no rows and remembers what it was asked. */
class SmallPostgres {
  readonly seen: Seen[] = [];
  readonly sockets: Socket[] = [];
  /** Statements that get no answer until the connection is cut. */
  silentOn = "never answered";
  private server: Server | undefined;

  async start(): Promise<number> {
    this.server = createServer((socket) => this.serve(socket));
    await new Promise<void>((done) => this.server?.listen(0, "127.0.0.1", done));
    return (this.server?.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((done) => this.server?.close(() => done()) ?? done());
  }

  statementsOn(connection: number): string[] {
    return this.seen.filter((one) => one.connection === connection).map((one) => one.statement);
  }

  connectionOf(statement: string): number {
    const found = this.seen.find((one) => one.statement === statement);
    if (!found) throw new Error(`The server was never asked: ${statement}`);
    return found.connection;
  }

  private serve(socket: Socket): void {
    const connection = this.sockets.push(socket) - 1;
    let buffer = Buffer.alloc(0);
    let started = false;
    let inTransaction = false;
    let parsed = "";
    let silent = false;
    const ready = () => message("Z", Buffer.from(inTransaction ? "T" : "I", "latin1"));
    const run = (statement: string): Buffer => {
      this.seen.push({ connection, statement });
      silent = statement.includes(this.silentOn);
      const verb = statement.trim().split(/\s+/)[0]?.toUpperCase() ?? "";
      if (verb === "BEGIN") inTransaction = true;
      if (verb === "COMMIT" || verb === "ROLLBACK") inTransaction = false;
      return message("C", text(verb));
    };
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, typeof chunk === "string" ? Buffer.from(chunk) : chunk]);
      const answers: Buffer[] = [];
      for (;;) {
        // The startup message is the only one without a type in front.
        const at = started ? 1 : 0;
        if (buffer.length < at + 4) break;
        const end = at + buffer.readInt32BE(at);
        if (buffer.length < end) break;
        const type = started ? String.fromCharCode(buffer[0] ?? 0) : "startup";
        const body = buffer.subarray(at + 4, end);
        buffer = buffer.subarray(end);
        if (type === "startup") {
          started = true;
          answers.push(message("R", Buffer.alloc(4)), message("K", Buffer.alloc(8)), ready());
        } else if (type === "Q") {
          const done = run(body.toString("utf8", 0, body.length - 1));
          if (!silent) answers.push(done, ready());
        } else if (type === "P") {
          parsed = body.toString("utf8", body.indexOf(0) + 1).split("\0")[0] ?? "";
          answers.push(message("1"));
        } else if (type === "D") {
          answers.push(message("t", Buffer.alloc(2)), message("n"));
        } else if (type === "B") {
          answers.push(message("2"));
        } else if (type === "E") {
          answers.push(run(parsed));
        } else if (type === "S" && !silent) {
          answers.push(ready());
        }
      }
      if (answers.length > 0) socket.write(Buffer.concat(answers));
    });
  }

  /** The machine is gone: every connection ends at once, without a word. */
  vanish(): void {
    for (const socket of this.sockets) socket.resetAndDestroy();
  }

  /** As the server does: say why, then close. No "ready for the next one" in between. */
  cut(connection: number, code = "25P04"): void {
    const why = `SFATAL\0VFATAL\0C${code}\0Mterminating connection\0\0`;
    this.sockets[connection]?.end(message("E", Buffer.from(why, "utf8")));
  }
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** "ok", the code of the error, or "waits forever". */
const outcome = (work: PromiseLike<unknown>): Promise<string> =>
  Promise.race([
    Promise.resolve(work).then(
      () => "ok",
      (error: { code?: string; message?: string }) => error.code ?? error.message ?? "error",
    ),
    sleep(2_000).then(() => "waits forever"),
  ]);

describe("a pool whose server ends connections that are in use", () => {
  let server: SmallPostgres;
  let sql: ReturnType<typeof postgres>;

  const connect = async (max: number) => {
    server = new SmallPostgres();
    const port = await server.start();
    sql = postgres({
      host: "127.0.0.1",
      port,
      user: "u",
      database: "d",
      password: "",
      ssl: false,
      max,
      fetch_types: false,
      backoff: () => 0,
    });
  };

  /**
   * A transaction whose code is busy with something else when the server cuts it.
   * `begin` gives up right away; the code inside does not know yet and goes on, so
   * wait for that too: `rest` is what its next statement got.
   */
  const cutTransaction = async (
    name: string,
    meanwhile: () => Promise<unknown> = async () => {},
  ) => {
    let whole = "";
    let rest: Promise<string> | undefined;
    const codeIsDone = new Promise<void>((done) => {
      void outcome(
        sql.begin(async (tx) => {
          await tx.unsafe(`insert ${name}`);
          server.cut(server.connectionOf(`insert ${name}`));
          await sleep(20);
          await meanwhile();
          rest = outcome(tx.unsafe(`insert ${name}, the rest`));
          await rest;
          done();
        }),
      ).then((said) => {
        whole = said;
      });
    });
    await codeIsDone;
    return { whole, rest: await rest };
  };

  afterEach(async () => {
    await sql.end({ timeout: 0 });
    await server.stop();
  });

  it("answers again after every one of its connections was cut", async () => {
    await connect(3);
    const cut = await Promise.all(
      Array.from({ length: 9 }, (_, index) => cutTransaction(`number ${index}`)),
    );
    expect(cut).toEqual(Array(9).fill({ whole: "CONNECTION_CLOSED", rest: "CONNECTION_CLOSED" }));

    const after = await Promise.all(
      Array.from({ length: 6 }, (_, index) => outcome(sql.unsafe(`select ${index}`))),
    );
    expect(after).toEqual(Array(6).fill("ok"));
    expect(server.seen.map((one) => one.statement).join()).not.toContain("the rest");
  });

  it("answers again after a restart, when all connections end at the same moment", async () => {
    await connect(3);
    // The transaction hears of it and its caller asks again, on another connection,
    // which is just about to hear of it too. In the middle, because which end the
    // sockets are closed from is up to Node.
    const one = sql.unsafe("select 1").execute();
    const askedAgain = sql
      .begin(async (tx) => {
        await tx.unsafe("insert something");
        await new Promise(() => {});
      })
      .catch(() => outcome(sql.unsafe("select again")));
    await Promise.all([one, sql.unsafe("select 3")]);
    expect(server.sockets).toHaveLength(3);
    await sleep(20);
    server.vanish();
    expect(await askedAgain).not.toBe("waits forever");

    const after = await Promise.all(
      [1, 2, 3, 4, 5, 6].map((n) => outcome(sql.unsafe(`select ${n}`))),
    );
    expect(after).toEqual(Array(6).fill("ok"));
  });

  it("keeps the rest of a cut transaction out of the one that has the connection next", async () => {
    await connect(1);
    let second: Promise<string> | undefined;
    let changeItsMind = () => {};
    const first = await cutTransaction("the first", async () => {
      await new Promise<void>((isWriting) => {
        second = outcome(
          sql.begin(async (tx) => {
            await tx.unsafe("insert the second");
            isWriting();
            await new Promise<void>((_, reject) => {
              changeItsMind = () => reject(new Error("changes its mind"));
            });
          }),
        );
      });
    });
    await sleep(50);
    changeItsMind();

    expect(first).toEqual({ whole: "CONNECTION_CLOSED", rest: "CONNECTION_CLOSED" });
    expect(await second).toBe("changes its mind");
    // A leftover "commit" here would keep what the second one takes back.
    expect(server.statementsOn(server.connectionOf("insert the second"))).toEqual([
      "begin ",
      "insert the second",
      "rollback",
    ]);
  });

  it("does not give the error of a cut statement to the next one", async () => {
    await connect(1);
    const lost = outcome(sql.unsafe("select never answered"));
    await sleep(50);
    server.cut(0, "57P01");
    expect(await lost).toBe("CONNECTION_CLOSED");
    expect(await outcome(sql.unsafe("select 1"))).toBe("ok");
  });

  it("does not put a reserved connection back that was cut, and lets nothing more run on it", async () => {
    await connect(1);
    await sql.unsafe("select 0");
    const reserved = await sql.reserve();
    await reserved.unsafe("select lock");
    server.cut(0);
    await sleep(20);
    expect(await outcome(reserved.unsafe("select unlock"))).toBe("CONNECTION_CLOSED");
    reserved.release();

    expect(await outcome(sql.unsafe("select 1"))).toBe("ok");
    expect(await outcome(sql.unsafe("select 2"))).toBe("ok");
    expect(server.sockets).toHaveLength(2);
  });

  it("also answers the statements that were still waiting for their turn", async () => {
    await connect(1);
    await sql.unsafe("select 0");
    // With a value in it, a statement keeps the next one waiting until it is described.
    const twoAtOnce = (ask: (value: number) => PromiseLike<unknown>) =>
      Promise.all([outcome(ask(1)), outcome(ask(2))]);
    const bothClosed = ["CONNECTION_CLOSED", "CONNECTION_CLOSED"];

    let inTransaction: Promise<string[]> | undefined;
    const whole = outcome(
      sql.begin(async (tx) => {
        inTransaction = twoAtOnce((value) => tx.unsafe("insert never answered $1", [value]));
        await inTransaction;
      }),
    );
    await sleep(50);
    server.cut(0);
    expect(await whole).toBe("CONNECTION_CLOSED");
    expect(await inTransaction).toEqual(bothClosed);

    await sql.unsafe("select 1");
    const reserved = await sql.reserve();
    const onReserved = twoAtOnce((value) => reserved`select never answered ${value}`);
    await sleep(50);
    server.cut(1);
    expect(await onReserved).toEqual(bothClosed);
  });

  it("still commits, rolls back and reserves as before when nothing is cut", async () => {
    await connect(1);
    expect(await outcome(sql.begin((tx) => tx.unsafe("insert kept")))).toBe("ok");
    const reserved = await sql.reserve();
    await reserved.unsafe("select lock");
    reserved.release();
    expect(await outcome(sql.unsafe("select 1"))).toBe("ok");
    expect(server.statementsOn(0)).toEqual([
      "begin ",
      "insert kept",
      "commit",
      "select lock",
      "select 1",
    ]);
  });
});
