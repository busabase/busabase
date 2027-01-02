import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { logFilePath, resolveAcprouterHome } from "../config";
import { printError } from "../output";

export interface LogsOptions {
  home?: string;
  lines?: string;
  follow?: boolean;
  json?: boolean;
}

function readRange(fd: number, start: number, end: number): Buffer {
  const bytes = Buffer.alloc(Math.max(0, end - start));
  return bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, start));
}

export function runLogs(options: LogsOptions): void {
  const path = logFilePath(resolveAcprouterHome(options.home));
  const requested = Number(options.lines);
  const limit = Number.isSafeInteger(requested) && requested >= 0 ? requested : 30;
  let fd: number | undefined;
  let timer: NodeJS.Timeout | undefined;
  let offset = 0;
  let suffix = Buffer.alloc(0);

  function drain(file: number, size: number, initial: boolean) {
    // Check a small overlap to catch a truncate-and-regrow between polls.
    let bytes = readRange(file, offset - suffix.length, size);
    if (bytes.subarray(0, suffix.length).equals(suffix)) {
      bytes = bytes.subarray(suffix.length);
    } else {
      offset = 0;
      suffix = Buffer.alloc(0);
      bytes = readRange(file, 0, size);
    }
    // Only advance past complete records. A split UTF-8 sequence is read
    // again with the rest of its line before we decode it.
    if (options.follow) bytes = bytes.subarray(0, bytes.lastIndexOf(10) + 1);
    if (!bytes.length) return;
    offset += bytes.length;
    suffix = Buffer.from(bytes.subarray(-64));
    const lines = bytes.toString("utf8").split(/\r?\n/);
    if (lines.at(-1) === "") lines.pop();
    for (const line of initial ? lines.slice(Math.max(0, lines.length - limit)) : lines) {
      console.log(options.json ? JSON.stringify({ line }) : line);
    }
  }

  function stop() {
    if (timer) clearInterval(timer);
    process.off("SIGINT", stop);
    if (fd !== undefined) closeSync(fd);
    fd = undefined;
  }

  function poll(initial = false) {
    try {
      if (fd !== undefined) {
        const active = statSync(path, { throwIfNoEntry: false });
        const open = fstatSync(fd);
        // Drain writes made just before the daemon renamed the file.
        drain(fd, open.size, false);
        if (!active || (open.dev === active.dev && open.ino === active.ino)) return;
        closeSync(fd);
        fd = undefined;
      }
      try {
        fd = openSync(path, "r");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        if (initial && !options.json) console.log("No logs yet.");
        return;
      }
      offset = 0;
      suffix = Buffer.alloc(0);
      drain(fd, fstatSync(fd).size, initial);
    } catch (error) {
      stop();
      printError(error instanceof Error ? error.message : String(error), options);
      process.exitCode = 1;
    }
  }

  if (options.follow) {
    timer = setInterval(poll, 500);
    process.once("SIGINT", stop);
  }
  poll(true);
  if (!options.follow) stop();
}
