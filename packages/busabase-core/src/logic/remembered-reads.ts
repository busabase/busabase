/**
 * Answers that cost a query to work out and may be a little old, such as a count
 * that is shown as a hint on a page many people keep open.
 *
 * However many ask, one read runs at a time, so all of them together hold one
 * database connection. Whoever asks waits only briefly: they get the new answer if
 * it comes in time, else the last known one, else nothing. Never use it to decide
 * whether something is allowed.
 *
 * Kept per process: several servers each remember their own.
 */

interface Options {
  /** What is read, for the log. */
  what: string;
  /** How old an answer may get before the next question reads it again. */
  freshForMs: number;
  waitAtMostMs: number;
}

/** A slow read is repeated less often, so that it never fills more than this share of the time. */
const MAX_SHARE_OF_TIME = 0.01;

const MAX_REMEMBERED = 10_000;

interface Known<T> {
  value: T;
  freshUntil: number;
}

export const rememberReads = <T>({ freshForMs, waitAtMostMs, what }: Options) => {
  const known = new Map<string, Known<T>>();
  const reading = new Map<string, Promise<void>>();
  let line: Promise<void> = Promise.resolve();

  const keep = (key: string, value: T, tookMs: number) => {
    known.delete(key);
    known.set(key, {
      value,
      freshUntil: Date.now() + Math.max(freshForMs, tookMs / MAX_SHARE_OF_TIME),
    });
    const [oldest] = known.keys();
    if (known.size > MAX_REMEMBERED && oldest !== undefined) known.delete(oldest);
  };

  const readInLine = (key: string, read: () => Promise<T>): Promise<void> => {
    const already = reading.get(key);
    if (already) return already;
    const turn = line.then(async () => {
      const startedAt = Date.now();
      try {
        keep(key, await read(), Date.now() - startedAt);
      } catch (error) {
        console.error(`[remembered-reads] could not read ${what}`, error);
      } finally {
        reading.delete(key);
      }
    });
    reading.set(key, turn);
    line = turn;
    return turn;
  };

  return {
    recall: async (key: string, read: () => Promise<T>): Promise<T | undefined> => {
      const last = known.get(key);
      if (last && Date.now() < last.freshUntil) return last.value;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const longEnough = new Promise<void>((done) => {
        timer = setTimeout(done, waitAtMostMs);
      });
      await Promise.race([readInLine(key, read), longEnough]);
      clearTimeout(timer);
      return known.get(key)?.value;
    },
    forgetAll: () => known.clear(),
  };
};
