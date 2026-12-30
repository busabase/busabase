/** What this needs of a postgres.js query and of the client a transaction runs on. */
interface RunningQuery extends PromiseLike<unknown> {
  /** Set once the query was handed to a connection. */
  state?: unknown;
  /** The server is working on it. */
  active?: boolean;
  canceller?: ((query: RunningQuery) => Promise<void>) | null;
}
interface TransactionClient {
  unsafe: (...args: unknown[]) => RunningQuery;
}

/** The client of this one transaction, or nothing on PGlite, which cannot be interrupted. */
const transactionClient = (tx: unknown): TransactionClient | undefined => {
  const client = (tx as { session?: { client?: Partial<TransactionClient> } }).session?.client;
  return typeof client?.unsafe === "function" ? (client as TransactionClient) : undefined;
};

const cancelRunning = async (query: RunningQuery | undefined): Promise<void> => {
  // The driver hands a query to the connection a moment after it is made. Cancelled
  // in between, it would leave the transaction waiting for an answer to nothing.
  if (query && !query.state) await new Promise<void>((done) => setImmediate(done));
  if (!query?.active) return;
  try {
    // Not `query.cancel()`: it starts the same request but does not say when it is done,
    // and an error in it would be nobody's.
    await query.canceller?.(query);
  } catch {
    // The database did not take the request. The time limit of the statement still ends it.
  }
};

/**
 * Runs `work` in the transaction `tx`, and once `signal` aborts ends the statement the
 * database is running for it and starts no other.
 *
 * Without this, a reader who goes away stops only our side: PostgreSQL works on for
 * nobody, and the connection is missing from the pool until the statement is through
 * or runs into its time limit. The cancel goes over a connection of its own, so it also
 * gets through when the pool is used up.
 */
export const stopStatementsOnAbort = async <T>(
  tx: unknown,
  signal: AbortSignal,
  work: () => Promise<T>,
): Promise<T> => {
  const client = transactionClient(tx);
  if (!client) return work();
  const send = client.unsafe;
  let running: RunningQuery | undefined;
  let stopping: Promise<void> | undefined;
  client.unsafe = (...args) => {
    signal.throwIfAborted();
    running = send(...args);
    return running;
  };
  const onAbort = () => {
    stopping = cancelRunning(running);
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await work();
  } finally {
    signal.removeEventListener("abort", onAbort);
    client.unsafe = send;
    // A cancel names a connection, not a statement. Arriving late it would end whatever
    // runs there next, so the connection is not given back before the server has it.
    await stopping;
  }
};
