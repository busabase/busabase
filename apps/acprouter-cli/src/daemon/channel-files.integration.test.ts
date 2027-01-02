import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { CHANNEL_FILE_LIMITS, type ChannelFileManifestItem } from "@acprouter/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type ChannelFileAuthority,
  ChannelFileService,
  supportsChannelFiles,
} from "./channel-files";

const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const manifest = (fileId: string, bytes: Buffer, name = "input.csv"): ChannelFileManifestItem => ({
  fileId,
  name,
  mimeType: "application/octet-stream",
  sizeBytes: bytes.length,
  sha256: sha(bytes),
});

describe.skipIf(!supportsChannelFiles())(
  "Channel file service with real descriptor-relative filesystem IO",
  () => {
    let dir: string;
    let authority: ChannelFileAuthority | undefined;
    let service: ChannelFileService;
    let now: number;

    beforeEach(async () => {
      dir = await mkdtemp(path.join(tmpdir(), "channel-files-test-"));
      authority = { session: {}, connection: {} };
      now = Date.now();
      service = new ChannelFileService(
        dir,
        (id) => (id === "session" ? authority : undefined),
        () => now,
      );
    });
    afterEach(async () => {
      await service.close();
      await rm(dir, { recursive: true, force: true });
    });

    it("writes binary chunks exactly, acknowledges duplicates, preserves duplicate names, and snapshots stable exports", async () => {
      const bytes = Buffer.alloc(CHANNEL_FILE_LIMITS.chunkBytes + 17, 0xa5);
      const second = Buffer.from("different content with the same display name");
      const prepared = await service.begin({
        sessionId: "session",
        turnId: "turn",
        files: [manifest("one", bytes), manifest("two", second)],
      });
      const scope = { sessionId: "session", turnId: "turn", transferId: prepared.transferId };
      const chunk = bytes.subarray(0, CHANNEL_FILE_LIMITS.chunkBytes);
      const firstWrite = {
        ...scope,
        fileId: "one",
        offset: 0,
        data: chunk.toString("base64"),
        sha256: sha(chunk),
      };
      expect(await service.write(firstWrite)).toEqual({ nextOffset: chunk.length });
      expect(await service.write(firstWrite)).toEqual({ nextOffset: chunk.length });
      const rest = bytes.subarray(chunk.length);
      await service.write({
        ...scope,
        fileId: "one",
        offset: chunk.length,
        data: rest.toString("base64"),
        sha256: sha(rest),
      });
      await service.write({
        ...scope,
        fileId: "two",
        offset: 0,
        data: second.toString("base64"),
        sha256: sha(second),
      });
      const committed = await service.commit(scope);
      expect(committed.ready).toBe(true);
      expect(committed.files[0]?.path).not.toEqual(committed.files[1]?.path);
      expect(await readFile(committed.files[0]?.path as string)).toEqual(bytes);
      expect(await readFile(committed.files[1]?.path as string)).toEqual(second);
      expect(await service.commit(scope)).toEqual(committed);
      expect(
        service.startPrompt("session", { turnId: "turn", transferId: scope.transferId }),
      ).toBeTypeOf("function");
      // The actual turn's owner marks completion before export retrieval.
      expect(() =>
        service.startPrompt("session", { turnId: "turn", transferId: scope.transferId }),
      ).toThrow("TRANSFER_NOT_READY");
    });

    it("snapshots an exported file once, including empty files, and returns exact chunk hashes", async () => {
      const prepared = await service.begin({ sessionId: "session", turnId: "export", files: [] });
      const scope = { sessionId: "session", turnId: "export", transferId: prepared.transferId };
      await service.commit(scope);
      const finish = service.startPrompt("session", scope);
      const bytes = Buffer.from("actual generated report, 随机内容\n");
      await writeFile(path.join(prepared.outputDirectory, "report.csv"), bytes);
      await writeFile(path.join(prepared.outputDirectory, "empty.txt"), "");
      await expect(
        service.read({ ...scope, path: "report.csv", offset: 0, length: 8 }),
      ).rejects.toThrow("TURN_NOT_SETTLED");
      finish();
      const first = await service.read({ ...scope, path: "report.csv", offset: 0, length: 8 });
      expect(first.sha256).toBe(sha(bytes));
      expect(first.sizeBytes).toBe(bytes.length);
      expect(Buffer.from(first.data, "base64")).toEqual(bytes.subarray(0, 8));
      await writeFile(path.join(prepared.outputDirectory, "report.csv"), "changed later");
      const next = await service.read({
        ...scope,
        path: "report.csv",
        offset: 8,
        length: CHANNEL_FILE_LIMITS.chunkBytes,
      });
      expect(next.fileId).toBe(first.fileId);
      expect(next.sha256).toBe(first.sha256);
      expect(Buffer.from(next.data, "base64")).toEqual(bytes.subarray(8));
      expect(next.eof).toBe(true);
      expect(
        await service.read({ ...scope, path: "empty.txt", offset: 0, length: 1 }),
      ).toMatchObject({ sizeBytes: 0, sha256: sha(""), data: "", eof: true });
      await service.release(scope);
      expect(existsSync(prepared.outputDirectory)).toBe(true);
      await expect(
        service.read({ ...scope, path: "report.csv", offset: 0, length: 1 }),
      ).rejects.toThrow("TRANSFER_UNAVAILABLE");
      now += 24 * 60 * 60_000 + 1_000;
      await service.sweep();
      expect(existsSync(prepared.outputDirectory)).toBe(false);
    });

    it("releases live capacity while keeping settled input readable for a follow-up native turn until 24h cleanup", async () => {
      const bytes = Buffer.from("a file the next native turn still needs");
      const prepared = await service.begin({
        sessionId: "session",
        turnId: "prior",
        files: [manifest("input", bytes)],
      });
      const scope = { sessionId: "session", turnId: "prior", transferId: prepared.transferId };
      await service.write({
        ...scope,
        fileId: "input",
        offset: 0,
        data: bytes.toString("base64"),
        sha256: sha(bytes),
      });
      await service.commit(scope);
      service.startPrompt("session", scope)();
      await service.release(scope);
      expect(await readFile(prepared.files[0]?.path as string)).toEqual(bytes);
      await expect(service.commit(scope)).rejects.toThrow("TRANSFER_UNAVAILABLE");
      await service.begin({ sessionId: "session", turnId: "next-one", files: [] });
      await service.begin({ sessionId: "session", turnId: "next-two", files: [] });
      now += 24 * 60 * 60_000 - 1_000;
      await service.sweep();
      expect(await readFile(prepared.files[0]?.path as string)).toEqual(bytes);
      now += 2_000;
      await service.sweep();
      expect(existsSync(prepared.files[0]?.path as string)).toBe(false);
    });

    it("refuses incomplete or corrupt manifests and does not authorize any prompt", async () => {
      const bytes = Buffer.from("complete input");
      const prepared = await service.begin({
        sessionId: "session",
        turnId: "turn",
        files: [manifest("one", bytes)],
      });
      const scope = { sessionId: "session", turnId: "turn", transferId: prepared.transferId };
      await expect(service.commit(scope)).rejects.toThrow("INCOMPLETE_FILE");
      expect(() => service.startPrompt("session", scope)).toThrow("TRANSFER_NOT_READY");
      await expect(
        service.write({
          ...scope,
          fileId: "one",
          offset: 0,
          data: bytes.toString("base64"),
          sha256: sha("wrong"),
        }),
      ).rejects.toThrow("INVALID_CHUNK");
      const wrong = Buffer.from("x".repeat(bytes.length));
      await service.write({
        ...scope,
        fileId: "one",
        offset: 0,
        data: wrong.toString("base64"),
        sha256: sha(wrong),
      });
      await expect(service.commit(scope)).rejects.toThrow("FILE_HASH_MISMATCH");
      expect(() => service.startPrompt("session", scope)).toThrow("TRANSFER_NOT_READY");
      expect(() => service.startPrompt("session")).toThrow("TRANSFER_BINDING_REQUIRED");
    });

    it("does not overwrite an earlier chunk with conflicting bytes or skip an offset", async () => {
      const bytes = Buffer.from("abcd");
      const prepared = await service.begin({
        sessionId: "session",
        turnId: "turn",
        files: [manifest("one", bytes)],
      });
      const scope = { sessionId: "session", turnId: "turn", transferId: prepared.transferId };
      const first = Buffer.from("ab");
      await service.write({
        ...scope,
        fileId: "one",
        offset: 0,
        data: first.toString("base64"),
        sha256: sha(first),
      });
      await expect(
        service.write({ ...scope, fileId: "one", offset: 3, data: "ZA==", sha256: sha("d") }),
      ).rejects.toThrow("CHUNK_OFFSET");
      await expect(
        service.write({ ...scope, fileId: "one", offset: 0, data: "eg==", sha256: sha("z") }),
      ).rejects.toThrow("CHUNK_CONFLICT");
      expect(await readFile(prepared.files[0]?.path as string)).toEqual(first);
    });

    it("makes begin idempotent for one immutable manifest and refuses conflicting or duplicate file identities", async () => {
      const input = {
        sessionId: "session",
        turnId: "turn",
        files: [manifest("one", Buffer.from("one"))],
      };
      const [first, second] = await Promise.all([service.begin(input), service.begin(input)]);
      expect(first).toEqual(second);
      expect(await service.begin(input)).toEqual(first);
      expect(() =>
        service.begin({ ...input, files: [manifest("one", Buffer.from("changed"))] }),
      ).toThrow("MANIFEST_CONFLICT");
      await expect(
        service.begin({
          ...input,
          turnId: "duplicate",
          files: [
            input.files[0] as ChannelFileManifestItem,
            input.files[0] as ChannelFileManifestItem,
          ],
        }),
      ).rejects.toThrow("DUPLICATE_FILE_ID");
    });

    it("rejects traversal, absolute paths, symlink directories, and hardlinked exports without reading outside files", async () => {
      const prepared = await service.begin({ sessionId: "session", turnId: "turn", files: [] });
      const scope = { sessionId: "session", turnId: "turn", transferId: prepared.transferId };
      await service.commit(scope);
      service.startPrompt("session", scope)();
      const outside = path.join(dir, "outside");
      await mkdir(outside);
      await writeFile(path.join(outside, "secret.txt"), "outside secret");
      await symlink(outside, path.join(prepared.outputDirectory, "escape"));
      await symlink(
        path.join(outside, "secret.txt"),
        path.join(prepared.outputDirectory, "symbolic.txt"),
      );
      await link(path.join(outside, "secret.txt"), path.join(prepared.outputDirectory, "hard.txt"));
      for (const target of [
        "../outside/secret.txt",
        "/etc/passwd",
        "escape/secret.txt",
        "symbolic.txt",
        "hard.txt",
        "a\\b",
        "./secret.txt",
      ]) {
        await expect(
          service.read({ ...scope, path: target, offset: 0, length: 10 }),
        ).rejects.toThrow();
      }
      expect(await readFile(path.join(outside, "secret.txt"), "utf8")).toBe("outside secret");
      await service.release(scope);
      expect(await readFile(path.join(outside, "secret.txt"), "utf8")).toBe("outside secret");
    });

    it("keeps the original opened export directory when its pathname is replaced with an outside symlink", async () => {
      const prepared = await service.begin({ sessionId: "session", turnId: "turn", files: [] });
      const scope = { sessionId: "session", turnId: "turn", transferId: prepared.transferId };
      await service.commit(scope);
      service.startPrompt("session", scope)();
      await writeFile(path.join(prepared.outputDirectory, "report.txt"), "inside");
      const detached = `${prepared.outputDirectory}-detached`;
      await rename(prepared.outputDirectory, detached);
      const outside = path.join(dir, "outside");
      await mkdir(outside);
      await writeFile(path.join(outside, "report.txt"), "outside secret");
      await symlink(outside, prepared.outputDirectory);
      const result = await service.read({ ...scope, path: "report.txt", offset: 0, length: 100 });
      expect(Buffer.from(result.data, "base64").toString()).toBe("inside");
      await service.release(scope);
      expect(await readFile(path.join(outside, "report.txt"), "utf8")).toBe("outside secret");
    });

    it("rejects another session, turn and replaced connection generation", async () => {
      const prepared = await service.begin({ sessionId: "session", turnId: "turn", files: [] });
      const scope = { sessionId: "session", turnId: "turn", transferId: prepared.transferId };
      await expect(service.commit({ ...scope, sessionId: "other" })).rejects.toThrow(
        "TRANSFER_UNAVAILABLE",
      );
      await expect(service.commit({ ...scope, turnId: "other" })).rejects.toThrow(
        "TRANSFER_UNAVAILABLE",
      );
      authority = { session: authority?.session as object, connection: {} };
      await expect(service.commit(scope)).rejects.toThrow("SCOPE_REVOKED");
      await service.sweep();
      expect(existsSync(prepared.outputDirectory)).toBe(false);
    });

    it("gives the slot back when the agent rejects the prompt", async () => {
      // One more than the capacity: an agent that is signed out rejects every turn.
      for (const turnId of ["one", "two", "three"]) {
        const prepared = await service.begin({ sessionId: "session", turnId, files: [] });
        const scope = { sessionId: "session", turnId, transferId: prepared.transferId };
        await service.commit(scope);
        service.startPrompt("session", scope)("rejected");
        await new Promise((resolve) => setImmediate(resolve));
      }
    });

    it("bounds transfer count, total bytes, declared file count, read size, and expired preparation cleanup", async () => {
      const prepared = await service.begin({ sessionId: "session", turnId: "one", files: [] });
      await service.begin({ sessionId: "session", turnId: "two", files: [] });
      await expect(
        service.begin({ sessionId: "session", turnId: "three", files: [] }),
      ).rejects.toThrow("TRANSFER_CAPACITY");
      now += 16 * 60_000;
      await service.sweep();
      expect(existsSync(prepared.outputDirectory)).toBe(false);
      const large = {
        ...manifest("one", Buffer.alloc(0)),
        sizeBytes: CHANNEL_FILE_LIMITS.maxFileBytes,
      };
      await expect(
        service.begin({
          sessionId: "session",
          turnId: "large",
          files: [large, { ...large, fileId: "two" }, { ...large, fileId: "three" }],
        }),
      ).rejects.toThrow("TOTAL_BYTES_EXCEEDED");
      expect(() =>
        service.begin({
          sessionId: "session",
          turnId: "many",
          files: Array.from({ length: 11 }, (_, i) => ({ ...large, fileId: `file_${i}` })),
        }),
      ).toThrow();
      await expect(
        service.read({
          sessionId: "session",
          turnId: "turn",
          transferId: prepared.transferId,
          path: "report",
          offset: 0,
          length: CHANNEL_FILE_LIMITS.chunkBytes + 1,
        }),
      ).rejects.toThrow();
      const next = await service.begin({
        sessionId: "session",
        turnId: "after-cleanup",
        files: [],
      });
      await service.commit({
        sessionId: "session",
        turnId: "after-cleanup",
        transferId: next.transferId,
      });
    });

    it("keeps transfers in the session's own folder and sweeps every folder it used, including one it left or an earlier run's", async () => {
      const first = path.join(dir, "first");
      const second = path.join(dir, "second");
      await mkdir(first);
      await mkdir(second);
      authority = { session: {}, connection: {}, dir: first };
      const prepared = await service.begin({ sessionId: "session", turnId: "kept", files: [] });
      const scope = { sessionId: "session", turnId: "kept", transferId: prepared.transferId };
      expect(prepared.outputDirectory.startsWith(`${first}/.buda-channel-files/`)).toBe(true);
      await service.commit(scope);
      service.startPrompt("session", scope)();
      await service.release(scope); // retained for a follow-up turn in `first`
      // The connector root holds only the registry of session-folder roots, no transfer.
      expect(readdirSync(path.join(dir, ".buda-channel-files"))).toEqual(["roots.json"]);

      // The session now runs in `second` (a new live session identity).
      authority = { session: {}, connection: {}, dir: second };
      const moved = await service.begin({ sessionId: "session", turnId: "moved", files: [] });
      expect(moved.outputDirectory.startsWith(`${second}/.buda-channel-files/`)).toBe(true);
      await service.sweep();
      expect(existsSync(prepared.outputDirectory)).toBe(true);

      // After retention, the folder the session left is swept and left as it was found.
      now += 24 * 60 * 60_000 + 1_000;
      await service.sweep();
      expect(existsSync(path.join(first, ".buda-channel-files"))).toBe(false);
      // `moved` expired unused and is gone with its now-empty root.
      expect(existsSync(path.join(second, ".buda-channel-files"))).toBe(false);

      // A later bridge process finds an earlier run's leftovers in a live session's folder.
      const leftover = path.join(
        second,
        ".buda-channel-files",
        `${"a".repeat(32)}-00000000-0000-4000-8000-000000000000`,
      );
      await mkdir(leftover, { recursive: true, mode: 0o700 });
      await chmod(path.join(second, ".buda-channel-files"), 0o700);
      const stale = new Date(now - 2 * 86_400_000);
      await utimes(leftover, stale, stale);
      const later = new ChannelFileService(
        dir,
        () => undefined,
        () => now,
        () => [second],
      );
      try {
        await later.sweep();
        expect(existsSync(path.join(second, ".buda-channel-files"))).toBe(false);
      } finally {
        await later.close();
      }
    });

    it("revokes a session's transfers at once and removes what it kept in a folder it left", async () => {
      const first = path.join(dir, "first");
      await mkdir(first);
      const session = {};
      authority = { session, connection: {}, dir: first };
      const kept = await service.begin({ sessionId: "session", turnId: "kept", files: [] });
      const keptScope = { sessionId: "session", turnId: "kept", transferId: kept.transferId };
      await service.commit(keptScope);
      service.startPrompt("session", keptScope)();
      await service.release(keptScope);
      const open = await service.begin({ sessionId: "session", turnId: "open", files: [] });
      await service.revoke((item) => item.session === session);
      expect(existsSync(open.outputDirectory)).toBe(false);
      expect(existsSync(kept.outputDirectory)).toBe(true);
      await service.forgetSessionDirectory("session", first);
      expect(existsSync(path.join(first, ".buda-channel-files"))).toBe(false);
    });
  },
);
