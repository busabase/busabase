import { randomUUID } from "node:crypto";
import { open, readFile, stat, unlink } from "node:fs/promises";

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_STALE_MS = 120_000;
const DEFAULT_POLL_MS = 25;

interface ExclusiveFileLockOptions {
  timeoutMs?: number;
  staleMs?: number;
  pollMs?: number;
}

export interface AcquiredExclusiveFileLock {
  release: () => Promise<void>;
}

export async function acquireExclusiveFileLock(
  targetPath: string,
  options: ExclusiveFileLockOptions = {},
): Promise<AcquiredExclusiveFileLock> {
  const lockPath = `${targetPath}.lock`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS;
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const deadline = Date.now() + timeoutMs;

  while (true) {
    let handle: Awaited<ReturnType<typeof open>>;
    try {
      handle = await open(lockPath, "wx", 0o600);
    } catch (error) {
      if (!isAlreadyExists(error)) throw error;
      if (await shouldRecoverLock(lockPath, staleMs)) {
        const recovered = await unlink(lockPath)
          .then(() => true)
          .catch(() => false);
        if (recovered) continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for exclusive access to ${targetPath}`);
      }
      await wait(pollMs);
      continue;
    }

    const ownerToken = randomUUID();
    try {
      await handle.writeFile(
        `${JSON.stringify({ pid: process.pid, ownerToken, createdAt: Date.now() })}\n`,
      );
      await handle.sync();
    } catch (error) {
      await handle.close().catch(() => undefined);
      await unlink(lockPath).catch(() => undefined);
      throw error;
    }
    await handle.close();
    let released = false;
    return {
      release: async () => {
        if (released) return;
        released = true;
        const currentOwner = await readFile(lockPath, "utf8")
          .then((raw) => (JSON.parse(raw) as { ownerToken?: unknown }).ownerToken)
          .catch(() => undefined);
        if (currentOwner === ownerToken) await unlink(lockPath).catch(() => undefined);
      },
    };
  }
}

export async function withExclusiveFileLock<T>(
  targetPath: string,
  operation: () => Promise<T>,
  options: ExclusiveFileLockOptions = {},
): Promise<T> {
  const lock = await acquireExclusiveFileLock(targetPath, options);
  try {
    return await operation();
  } finally {
    await lock.release();
  }
}

const wait = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

const isAlreadyExists = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST";

const shouldRecoverLock = async (lockPath: string, staleMs: number) => {
  const [raw, lockStat] = await Promise.all([
    readFile(lockPath, "utf8").catch(() => ""),
    stat(lockPath).catch(() => null),
  ]);
  if (!lockStat) return false;

  try {
    const metadata = JSON.parse(raw) as { pid?: unknown };
    if (typeof metadata.pid === "number" && Number.isInteger(metadata.pid) && metadata.pid > 0) {
      return !isProcessAlive(metadata.pid);
    }
  } catch {
    // A live writer may not have flushed metadata yet; age remains the fallback.
  }
  return Date.now() - lockStat.mtimeMs >= staleMs;
};

const isProcessAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ESRCH"
    );
  }
};
