import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type ChannelFileAuthority,
  ChannelFileService,
  type ChannelFileServiceOptions,
  supportsChannelFiles,
} from "./channel-files";

// Lets a test stop the service right before it creates a transfer directory,
// as if the process died there. Every other call is the real `mkdir`.
const crash = vi.hoisted(() => ({
  armed: false,
  registryAtCrash: undefined as string | undefined,
  registryPath: "",
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const { readFileSync: read } = await import("node:fs");
  return {
    ...actual,
    mkdir: (target: string, ...rest: unknown[]) => {
      if (crash.armed && /\/proc\/self\/fd\/\d+\/[a-f0-9]{32}-[a-f0-9-]{36}$/.test(target)) {
        crash.armed = false;
        crash.registryAtCrash = read(crash.registryPath, "utf8");
        return Promise.reject(new Error("simulated crash before the transfer directory"));
      }
      return (actual.mkdir as (...args: unknown[]) => Promise<unknown>)(target, ...rest);
    },
  };
});

const DAY_AND_A_SECOND = 24 * 60 * 60_000 + 1_000;
const leftoverName = (index: number) =>
  `${"b".repeat(32)}-00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

describe.skipIf(!supportsChannelFiles())(
  "Channel file roots in session folders are swept after a restart",
  () => {
    let dir: string;
    let first: string;
    let second: string;
    let outside: string;
    let now: number;
    const services: ChannelFileService[] = [];

    const registry = () => path.join(dir, ".buda-channel-files", "roots.json");
    const registered = () =>
      existsSync(registry())
        ? (JSON.parse(readFileSync(registry(), "utf8")) as { roots: { dir: string }[] }).roots.map(
            (item) => item.dir,
          )
        : [];
    const service = (
      authority: () => ChannelFileAuthority | undefined,
      liveDirs: () => string[] = () => [],
      options: ChannelFileServiceOptions = {},
    ) => {
      const created = new ChannelFileService(
        dir,
        (id) => (id === "session" ? authority() : undefined),
        () => now,
        liveDirs,
        options,
      );
      services.push(created);
      return created;
    };

    /** Service A: one completed, released transfer in `folder` with a result file, then shut down. */
    const leaveReportIn = async (folder: string) => {
      const authority = { session: {}, connection: {}, dir: folder };
      const a = service(() => authority);
      const prepared = await a.begin({ sessionId: "session", turnId: "turn", files: [] });
      const scope = { sessionId: "session", turnId: "turn", transferId: prepared.transferId };
      await a.commit(scope);
      const finish = a.startPrompt("session", scope);
      const report = path.join(prepared.outputDirectory, "report.txt");
      await writeFile(report, "customer data");
      finish();
      await a.release(scope);
      await a.close();
      expect(existsSync(report)).toBe(true);
      return { report, transfer: path.dirname(prepared.outputDirectory) };
    };

    beforeEach(async () => {
      dir = await realpath(await mkdtemp(path.join(tmpdir(), "channel-files-registry-")));
      outside = await realpath(await mkdtemp(path.join(tmpdir(), "channel-files-outside-")));
      first = path.join(dir, "first");
      second = path.join(dir, "second");
      await mkdir(first);
      await mkdir(second);
      now = Date.now();
      crash.armed = false;
      crash.registryAtCrash = undefined;
      crash.registryPath = path.join(dir, ".buda-channel-files", "roots.json");
    });
    afterEach(async () => {
      await Promise.all(services.splice(0).map((item) => item.close()));
      await rm(dir, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    });

    it("removes an expired transfer in a folder no session reopens after a restart", async () => {
      const { report } = await leaveReportIn(first);
      expect(registered()).toEqual([first]);
      expect(statSync(registry()).mode & 0o777).toBe(0o600);

      now += DAY_AND_A_SECOND;
      const b = service(
        () => undefined,
        () => [second],
      );
      await b.sweep();

      expect(existsSync(report)).toBe(false);
      expect(existsSync(path.join(first, ".buda-channel-files"))).toBe(false);
      expect(registered()).toEqual([]);
      // Nothing left to remember: the registry and the connector root go too.
      expect(existsSync(path.join(dir, ".buda-channel-files"))).toBe(false);
      expect(readdirSync(first)).toEqual([]);
    });

    it("keeps a transfer that has not expired yet, and still remembers its folder", async () => {
      const { report } = await leaveReportIn(first);
      now += 60 * 60_000;
      const b = service(() => undefined);
      await b.sweep();
      expect(existsSync(report)).toBe(true);
      expect(registered()).toEqual([first]);
    });

    const tampering: [string, (root: string) => Promise<string>][] = [
      [
        "a root swapped for a symlink to another folder",
        async (root) => {
          await rename(root, path.join(outside, "moved"));
          await symlink(path.join(outside, "moved"), root);
          return path.join(outside, "moved");
        },
      ],
      [
        "a session folder swapped for a symlink",
        async () => {
          await rename(first, path.join(outside, "first"));
          await symlink(path.join(outside, "first"), first);
          return path.join(outside, "first", ".buda-channel-files");
        },
      ],
      [
        "a different directory (dev/ino) at the recorded path",
        async (root) => {
          await rename(root, path.join(outside, "original"));
          await mkdir(root, { mode: 0o700 });
          await chmod(root, 0o700);
          return root;
        },
      ],
      [
        "a root that is no longer private (mode 0755)",
        async (root) => {
          await chmod(root, 0o755);
          return root;
        },
      ],
    ];

    it.each(tampering)(
      "ignores and forgets %s without deleting anything",
      async (_name, tamper) => {
        await leaveReportIn(first);
        const victimRoot = await tamper(path.join(first, ".buda-channel-files"));
        // An expired, transfer-shaped directory with a file the sweep must not touch.
        const victim = path.join(victimRoot, leftoverName(1));
        await mkdir(victim, { recursive: true, mode: 0o700 });
        await writeFile(path.join(victim, "keep.txt"), "not ours");
        const stale = new Date(now - 2 * 86_400_000);
        await utimes(victim, stale, stale);

        now += DAY_AND_A_SECOND;
        const b = service(() => undefined);
        await b.sweep();

        expect(readFileSync(path.join(victim, "keep.txt"), "utf8")).toBe("not ours");
        expect(registered()).toEqual([]);
      },
    );

    it("ignores a registry entry outside the connector folder even when its identities match", async () => {
      await leaveReportIn(first);
      const foreignRoot = path.join(outside, ".buda-channel-files");
      const victim = path.join(foreignRoot, leftoverName(2));
      await mkdir(victim, { recursive: true, mode: 0o700 });
      await chmod(foreignRoot, 0o700);
      await writeFile(path.join(victim, "keep.txt"), "not ours");
      const stale = new Date(now - 2 * 86_400_000);
      await utimes(victim, stale, stale);
      const parent = statSync(outside, { bigint: true });
      const root = statSync(foreignRoot, { bigint: true });
      const document = JSON.parse(readFileSync(registry(), "utf8")) as { roots: unknown[] };
      document.roots.push({
        dir: outside,
        dirDev: String(parent.dev),
        dirIno: String(parent.ino),
        rootDev: String(root.dev),
        rootIno: String(root.ino),
        registeredAt: now,
      });
      await writeFile(registry(), JSON.stringify(document));

      now += DAY_AND_A_SECOND;
      const b = service(() => undefined);
      await b.sweep();

      expect(readFileSync(path.join(victim, "keep.txt"), "utf8")).toBe("not ours");
      expect(existsSync(path.join(first, ".buda-channel-files"))).toBe(false);
      expect(registered()).toEqual([]);
    });

    it("cleans more expired transfers than one sweep may remove over several sweeps", async () => {
      await leaveReportIn(first);
      const root = path.join(first, ".buda-channel-files");
      const stale = new Date(now - 2 * 86_400_000);
      for (let index = 0; index < 7; index += 1) {
        await mkdir(path.join(root, leftoverName(index)), { mode: 0o700 });
        await utimes(path.join(root, leftoverName(index)), stale, stale);
      }
      expect(readdirSync(root)).toHaveLength(8);

      now += DAY_AND_A_SECOND;
      const b = service(
        () => undefined,
        () => [],
        { removalsPerSweep: 3 },
      );
      await b.sweep();
      expect(readdirSync(root)).toHaveLength(5);
      expect(registered()).toEqual([first]);
      await b.sweep();
      expect(readdirSync(root)).toHaveLength(2);
      await b.sweep();
      expect(existsSync(root)).toBe(false);
      expect(registered()).toEqual([]);
    });

    it("visits a bounded number of remembered folders per sweep", async () => {
      const third = path.join(dir, "third");
      await mkdir(third);
      for (const folder of [first, second, third]) await leaveReportIn(folder);
      expect(registered().sort()).toEqual([first, second, third].sort());

      now += DAY_AND_A_SECOND;
      const b = service(
        () => undefined,
        () => [],
        { registeredRootsPerSweep: 1 },
      );
      await b.sweep();
      expect(registered()).toHaveLength(2);
      await b.sweep();
      expect(registered()).toHaveLength(1);
      await b.sweep();
      expect(registered()).toEqual([]);
      for (const folder of [first, second, third])
        expect(existsSync(path.join(folder, ".buda-channel-files"))).toBe(false);
    });

    it("records a new folder's root before creating any transfer in it, so a crash there is still cleaned", async () => {
      const authority = { session: {}, connection: {}, dir: first };
      const a = service(() => authority);
      crash.armed = true;
      await expect(a.begin({ sessionId: "session", turnId: "turn", files: [] })).rejects.toThrow(
        "simulated crash",
      );
      // The registry already named the folder when the transfer directory was about to be made.
      expect(
        (JSON.parse(crash.registryAtCrash ?? "{}") as { roots: { dir: string }[] }).roots.map(
          (item) => item.dir,
        ),
      ).toEqual([first]);
      expect(registered()).toEqual([first]);
      expect(existsSync(path.join(first, ".buda-channel-files"))).toBe(true);

      // A new process (A never shut down) cleans the folder without any session in it.
      const b = service(() => undefined);
      await b.sweep();
      expect(existsSync(path.join(first, ".buda-channel-files"))).toBe(false);
      expect(registered()).toEqual([]);
    });

    it("keeps the registry bounded, forgetting empty roots first", async () => {
      await leaveReportIn(first);
      // An empty registered root: begun and revoked, so the root stays but holds nothing.
      const authority = { session: {}, connection: {}, dir: second };
      const a = service(
        () => authority,
        () => [],
        {
          maxRegisteredRoots: 2,
        },
      );
      await a.begin({ sessionId: "session", turnId: "turn", files: [] });
      expect(registered().sort()).toEqual([first, second].sort());
      await a.close();
      // `second` was emptied and removed on shutdown; `first` still holds its report.
      expect(registered()).toEqual([first]);

      const third = path.join(dir, "third");
      const fourth = path.join(dir, "fourth");
      await mkdir(third);
      await mkdir(fourth);
      const log: string[] = [];
      let current = { session: {}, connection: {}, dir: third };
      const c = service(
        () => current,
        () => [],
        {
          maxRegisteredRoots: 2,
          log: (line) => log.push(line),
        },
      );
      await c.begin({ sessionId: "session", turnId: "third", files: [] });
      expect(registered().sort()).toEqual([first, third].sort());
      current = { session: {}, connection: {}, dir: fourth };
      await c.begin({ sessionId: "session", turnId: "fourth", files: [] });
      // Full of roots holding files: the oldest one not open here is forgotten, and that is logged.
      expect(registered().sort()).toEqual([fourth, third].sort());
      expect(log.some((line) => line.includes("registry is full"))).toBe(true);
    });
  },
);
