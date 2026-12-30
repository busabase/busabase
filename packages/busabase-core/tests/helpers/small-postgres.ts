import { type AddressInfo, createServer, type Server, type Socket } from "node:net";

type Seen = { connection: number; statement: string };

/** What a client sends instead of a startup message to have a statement ended. */
const CANCEL_REQUEST = 80877102;

const message = (type: string, body: Buffer = Buffer.alloc(0)): Buffer => {
  const head = Buffer.alloc(5);
  head.write(type, 0, "latin1");
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
};
const text = (value: string): Buffer => Buffer.from(`${value}\0`, "utf8");

/**
 * A PostgreSQL that accepts everything, returns no rows and remembers what it was asked.
 *
 * It speaks just enough of the protocol to be asked to cancel at an exact moment, so the
 * tests that use it run without a database. (openlib has a similar one for connections
 * that are cut, in postgres-cut-connections.test.ts.)
 */
export class SmallPostgres {
  readonly seen: Seen[] = [];
  readonly sockets: Socket[] = [];
  /** Statements that get no answer before `finish`. */
  silentOn = "never answered";
  /** How long a request to cancel is on its way before the server acts on it. */
  cancelTakesMs = 0;
  /** Connections whose statement got no answer yet. */
  readonly unanswered = new Set<number>();
  private readonly end = new Map<number, (answer: Buffer) => void>();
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

  /** Connections that are open stay so; a new one, such as a request to cancel, fails. */
  async refuseNewConnections(): Promise<void> {
    this.server?.close();
    await new Promise<void>((done) => setImmediate(done));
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
    this.end.set(connection, (answer) => {
      silent = false;
      socket.write(Buffer.concat([answer, ready()]));
    });
    const run = (statement: string): Buffer => {
      this.seen.push({ connection, statement });
      silent = statement.includes(this.silentOn);
      if (silent) this.unanswered.add(connection);
      const verb = statement.trim().split(/\s+/)[0]?.toUpperCase() ?? "";
      if (verb === "BEGIN") inTransaction = true;
      if (verb === "COMMIT" || verb === "ROLLBACK") inTransaction = false;
      return message("C", text(verb));
    };
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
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
        if (type === "startup" && body.readInt32BE(0) === CANCEL_REQUEST) {
          const asked = body.readInt32BE(4) - 1;
          setTimeout(() => {
            this.seen.push({ connection: asked, statement: "(cancel)" });
            this.finish(asked, "57014");
            socket.end();
          }, this.cancelTakesMs);
        } else if (type === "startup") {
          started = true;
          const key = Buffer.alloc(8);
          key.writeInt32BE(connection + 1, 0);
          answers.push(message("R", Buffer.alloc(4)), message("K", key), ready());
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
      if (answers.length > 0 && !socket.writableEnded) socket.write(Buffer.concat(answers));
    });
  }

  /** The statement that got no answer yet gets one now: done, or the code of an error. */
  finish(connection: number, code?: string): void {
    if (!this.unanswered.delete(connection)) return;
    const why = `SERROR\0VERROR\0C${code}\0Mcanceling statement\0\0`;
    this.end.get(connection)?.(
      code ? message("E", Buffer.from(why, "utf8")) : message("C", text("DONE")),
    );
  }
}
