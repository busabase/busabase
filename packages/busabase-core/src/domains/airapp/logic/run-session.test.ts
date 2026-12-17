import type { AirAppRuntimeEvent } from "busabase-contract/domains/airapp/contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runWithBusabaseContext } from "../../../context";
import { AIRAPP_ENGINE_PLAN_REQUIRED } from "../utils/engine-plan-gate";

/**
 * The session layer is the thing that makes a run outlive its stream, so every
 * assertion here is about a boundary that used not to exist: detaching must not
 * kill, reattaching must not restart, and the only two things that end a run are
 * an explicit stop and the idle sweeper.
 */

vi.mock("../../../logic/node-acl", () => ({
  assertNodePermission: vi.fn(async () => undefined),
}));

/**
 * What this deployment offers. Mocked because these tests are about session
 * mechanics, not about engine policy — but mutable rather than constant, so the
 * gate itself can be exercised below with the list a real cloud deployment has.
 */
let availableEngines: string[] = ["browser", "local", "remote"];
vi.mock("./engine-availability", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./engine-availability")>()),
  resolveAvailableAirAppEngines: () => availableEngines,
}));

/** Owner is ambient in production; pinned here so the tests can talk about two of them. */
let currentOwner = "user-1";
vi.mock("./local-preview-registry", () => ({
  currentPreviewOwner: () => currentOwner,
  LOCAL_PREVIEW_OWNER: "local",
}));

/**
 * A controllable stand-in for the real runtime: the test decides when the app
 * emits, and whether it ever finishes. `runs` counts starts, which is how
 * "attach did not start a second install" is asserted.
 */
let runs = 0;
let emit: ((event: AirAppRuntimeEvent) => void) | null = null;
let finish: (() => void) | null = null;
let aborted = false;
let localInputs: unknown[] = [];
let remoteInputs: unknown[] = [];

vi.mock("./local-runtime", () => ({
  runAirAppLocal: async function* (
    input: unknown,
    signal?: AbortSignal,
  ): AsyncGenerator<AirAppRuntimeEvent> {
    localInputs.push(input);
    runs += 1;
    const queue: AirAppRuntimeEvent[] = [];
    let wake: (() => void) | null = null;
    let done = false;

    emit = (event) => {
      queue.push(event);
      wake?.();
      wake = null;
    };
    finish = () => {
      done = true;
      wake?.();
      wake = null;
    };
    const onAbort = () => {
      aborted = true;
      done = true;
      wake?.();
      wake = null;
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      while (!done || queue.length > 0) {
        if (queue.length > 0) {
          yield queue.shift() as AirAppRuntimeEvent;
          continue;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  },
}));

/**
 * The remote engine runs the same controllable stand-in, so a test can tell a
 * remote run that STARTED apart from one the gate refused before it got there.
 */
vi.mock("./sandock-runtime", () => ({
  runAirAppSandock: async function* (
    input: unknown,
    signal?: AbortSignal,
  ): AsyncGenerator<AirAppRuntimeEvent> {
    remoteInputs.push(input);
    const { runAirAppLocal } = await import("./local-runtime");
    yield* runAirAppLocal(input as Parameters<typeof runAirAppLocal>[0], signal);
  },
  __resetSandockRuntimeForTest: async () => undefined,
}));

const INPUT = {
  nodeId: "node-1",
  files: { "package.json": "{}" },
  engine: "local" as const,
};

/** Drain whatever a subscriber can currently see, then detach. */
const attachAndCollect = async (
  session: AsyncGenerator<AirAppRuntimeEvent>,
  count: number,
): Promise<AirAppRuntimeEvent[]> => {
  const seen: AirAppRuntimeEvent[] = [];
  for (let i = 0; i < count; i += 1) {
    const next = await session.next();
    if (next.done) break;
    seen.push(next.value);
  }
  await session.return(undefined as never);
  return seen;
};

let mod: typeof import("./run-session");

beforeEach(async () => {
  runs = 0;
  localInputs = [];
  remoteInputs = [];
  emit = null;
  finish = null;
  aborted = false;
  currentOwner = "user-1";
  availableEngines = ["browser", "local", "remote"];
  mod = await import("./run-session");
  await mod.__resetRunSessionsForTest();
});

afterEach(async () => {
  await mod.__resetRunSessionsForTest();
});

describe("run sessions", () => {
  it("keeps the run alive after the stream that started it detaches", async () => {
    const first = mod.runOrAttachSession(INPUT);
    const firstEvent = first.next();
    // Let the session start before emitting into it.
    await vi.waitFor(() => expect(emit).not.toBeNull());
    emit?.({ type: "log", line: "installing\n" });
    await firstEvent;
    await first.return(undefined as never);

    // Detaching is not stopping — this is the entire point of the layer.
    expect(aborted).toBe(false);
    expect(mod.listRunSessions()).toHaveLength(1);
    expect(mod.listRunSessions()[0]?.attached).toBe(0);
  });

  it("replays what a reattaching viewer missed instead of restarting", async () => {
    const first = mod.runOrAttachSession(INPUT);
    const pending = first.next();
    await vi.waitFor(() => expect(emit).not.toBeNull());
    emit?.({ type: "log", line: "step one\n" });
    emit?.({ type: "installed" });
    emit?.({ type: "ready", previewUrl: "/api/airapp-preview/node-1/" });
    await pending;
    await first.return(undefined as never);

    const replayed = await attachAndCollect(mod.runOrAttachSession(INPUT), 3);

    // One run, not two — a reload must not re-run `npm install`.
    expect(runs).toBe(1);
    expect(replayed.map((event) => event.type)).toEqual(["log", "installed", "ready"]);
    expect(replayed[0]).toEqual({ type: "log", line: "step one\n" });
  });

  it("gives two owners separate runs of the same node", async () => {
    const a = mod.runOrAttachSession(INPUT);
    const firstA = a.next();
    await vi.waitFor(() => expect(runs).toBe(1));
    emit?.({ type: "log", line: "a\n" });
    await firstA;
    await a.return(undefined as never);

    currentOwner = "user-2";
    const b = mod.runOrAttachSession(INPUT);
    const firstB = b.next();
    await vi.waitFor(() => expect(runs).toBe(2));
    emit?.({ type: "log", line: "b\n" });
    await firstB;
    await b.return(undefined as never);

    expect(mod.listRunSessions()).toHaveLength(2);
    expect(
      mod
        .listRunSessions()
        .map((s) => s.owner)
        .sort(),
    ).toEqual(["user-1", "user-2"]);

    currentOwner = "user-1";
    expect(await attachAndCollect(mod.runOrAttachSession(INPUT), 1)).toEqual([
      { type: "log", line: "a\n" },
    ]);
    currentOwner = "user-2";
    expect(await attachAndCollect(mod.runOrAttachSession(INPUT), 1)).toEqual([
      { type: "log", line: "b\n" },
    ]);
  });

  it("stops a run on request, and treats stopping nothing as a non-error", async () => {
    const stream = mod.runOrAttachSession(INPUT);
    const pending = stream.next();
    await vi.waitFor(() => expect(emit).not.toBeNull());
    emit?.({ type: "log", line: "up\n" });
    await pending;
    await stream.return(undefined as never);

    expect(await mod.stopRunSession("node-1")).toEqual({ stopped: true });
    expect(aborted).toBe(true);
    expect(mod.listRunSessions()).toHaveLength(0);

    // Stopping again must not throw — the button can be clicked twice, and a
    // reaper may have got there first.
    expect(await mod.stopRunSession("node-1")).toEqual({ stopped: false });
  });

  it("reclaims a run nobody is watching, and leaves a watched one alone", async () => {
    const watched = mod.runOrAttachSession({ ...INPUT, nodeId: "watched" });
    const pending = watched.next();
    await vi.waitFor(() => expect(emit).not.toBeNull());
    emit?.({ type: "log", line: "hi\n" });
    await pending;
    // Deliberately still attached.

    const idle = mod.runOrAttachSession({ ...INPUT, nodeId: "idle" });
    const idlePending = idle.next();
    await vi.waitFor(() => expect(runs).toBe(2));
    emit?.({ type: "log", line: "hi\n" });
    await idlePending;
    await idle.return(undefined as never);

    expect(mod.listRunSessions()).toHaveLength(2);

    // Well past the TTL. The watched session has an attached viewer, so its
    // idle clock never started.
    const reclaimed = await mod.sweepIdleRunSessions(Date.now() + 60 * 60 * 1000, 60_000);

    expect(reclaimed).toBe(1);
    expect(mod.listRunSessions().map((s) => s.nodeId)).toEqual(["watched"]);

    await watched.return(undefined as never);
  });

  it("starts the default 15-minute idle clock only after the last subscriber detaches", async () => {
    expect(mod.DEFAULT_IDLE_TTL_MS).toBe(15 * 60 * 1000);
    const stream = mod.runOrAttachSession(INPUT);
    const pending = stream.next();
    await vi.waitFor(() => expect(emit).not.toBeNull());
    emit?.({ type: "log", line: "ready to idle\n" });
    await pending;

    const whileAttached = await mod.sweepIdleRunSessions(Date.now() + mod.DEFAULT_IDLE_TTL_MS + 1);
    expect(whileAttached).toBe(0);
    expect(aborted).toBe(false);

    await stream.return(undefined as never);
    const detachedAt = Date.now();
    expect(await mod.sweepIdleRunSessions(detachedAt + mod.DEFAULT_IDLE_TTL_MS - 1)).toBe(0);
    expect(aborted).toBe(false);
    expect(await mod.sweepIdleRunSessions(detachedAt + mod.DEFAULT_IDLE_TTL_MS + 1)).toBe(1);
    expect(aborted).toBe(true);
  });

  it("marks a run that exits non-zero as failed rather than leaving it 'running'", async () => {
    // The bug this pins: a dev server crashing *after* install used to emit a
    // log line and nothing else, so the UI kept claiming success over a dead
    // preview, forever.
    const stream = mod.runOrAttachSession(INPUT);
    const pending = stream.next();
    await vi.waitFor(() => expect(emit).not.toBeNull());
    emit?.({ type: "installed" });
    await pending;

    emit?.({ type: "exit", code: 1 });
    await stream.next();
    await stream.return(undefined as never);

    expect(mod.listRunSessions()[0]?.status).toBe("failed");
  });

  it("starts a fresh run when the previous one has already finished", async () => {
    const stream = mod.runOrAttachSession(INPUT);
    const pending = stream.next();
    await vi.waitFor(() => expect(emit).not.toBeNull());
    emit?.({ type: "exit", code: 0 });
    await pending;
    finish?.();
    await stream.return(undefined as never);

    // An async generator is lazy: nothing in `runOrAttachSession` executes until
    // the first `next()`. Asking for zero events would assert against a
    // function that never ran.
    const second = mod.runOrAttachSession(INPUT);
    const secondPending = second.next();
    await vi.waitFor(() => expect(runs).toBe(2));
    emit?.({ type: "log", line: "fresh\n" });
    await secondPending;
    await second.return(undefined as never);

    // Attaching to a corpse would show a dead preview and no way forward.
    expect(runs).toBe(2);
  });
});

describe("per-owner concurrency cap", () => {
  // Waits on the run *counter*, not on `emit` being non-null: `emit` is a
  // module-level handle overwritten by each generator, so after the first run it
  // is always non-null and a waiter on it passes instantly — sending the event
  // to the previous generator while the new session waits forever.
  const startAndDetach = async (nodeId: string, expectedRuns: number) => {
    const stream = mod.runOrAttachSession({ ...INPUT, nodeId });
    const pending = stream.next();
    await vi.waitFor(() => expect(runs).toBe(expectedRuns));
    emit?.({ type: "log", line: `${nodeId}\n` });
    await pending;
    await stream.return(undefined as never);
  };

  it("evicts the longest-idle run rather than refusing the new one", async () => {
    // These runs were never *asked for* — they came from opening nodes. So the
    // cap must not turn browsing into an error the user has to clean up after.
    const ids = ["a", "b", "c"];
    for (const [index, nodeId] of ids.entries()) {
      await startAndDetach(nodeId, index + 1);
    }
    expect(mod.listRunSessions()).toHaveLength(3);

    await startAndDetach("d", 4);

    const live = mod.listRunSessions().map((s) => s.nodeId);
    expect(live).toHaveLength(3);
    expect(live).toContain("d");
    // "a" was idle longest.
    expect(live).not.toContain("a");
  });

  it("keeps the run someone is actually watching", async () => {
    const ids = ["x", "y"];
    for (const [index, nodeId] of ids.entries()) {
      await startAndDetach(nodeId, index + 1);
    }
    // Still attached — somebody is looking at this one.
    const watched = mod.runOrAttachSession({ ...INPUT, nodeId: "watched" });
    const pending = watched.next();
    await vi.waitFor(() => expect(runs).toBe(3));
    emit?.({ type: "log", line: "watched\n" });
    await pending;

    await startAndDetach("newest", 4);

    const live = mod.listRunSessions().map((s) => s.nodeId);
    expect(live).toContain("watched");
    expect(live).toContain("newest");

    await watched.return(undefined as never);
  });
});

describe("engines this deployment does not offer", () => {
  /**
   * The failure this prevents: `resolveAvailableAirAppEngines` decided the
   * engine list, but only the dashboard page components ever read it. This
   * handler took the client's word, so on shared infrastructure the only thing
   * between a `runLocal` call and a host process was that no honest client
   * would ask for one.
   */
  it("refuses the host engine on a deployment that does not offer it", async () => {
    availableEngines = ["browser"];
    const session = mod.runOrAttachSession(INPUT);
    await expect(session.next()).rejects.toThrow(/not offered by this deployment/);
    expect(runs).toBe(0);
  });

  it("names what is available, because 'not offered here' is not 'forbidden'", async () => {
    // A deployment with no remote provider is not denying the caller anything —
    // it has nothing to run this on, and the message should say which engines
    // it does have rather than reading as a permission error.
    availableEngines = ["browser"];
    const session = mod.runOrAttachSession({ ...INPUT, engine: "remote" as const });
    await expect(session.next()).rejects.toThrow(/available: browser/);
  });

  it("still starts an engine the deployment does offer", async () => {
    availableEngines = ["browser", "local"];
    const session = mod.runOrAttachSession(INPUT);
    const pending = session.next();
    await vi.waitFor(() => expect(emit).not.toBeNull());
    emit?.({ type: "log", line: "installing\n" });
    await pending;
    expect(runs).toBe(1);
    await session.return(undefined as never);
  });
});

describe("engines this space's plan does not include", () => {
  /**
   * Busabase Cloud: the deployment has a Sandock, but a Free space's plan does
   * not include remote machines. The dashboard shows the engine as locked and
   * never asks for it — this is what stops a client that asks anyway.
   */
  const freeSpace = {
    resolveAirAppEngineLock: async () => ({
      lockedEngines: ["remote" as const],
      planLabel: "Plus",
    }),
  };

  it("refuses a locked engine and names the plan that unlocks it", async () => {
    availableEngines = ["browser", "remote"];
    await runWithBusabaseContext(freeSpace, async () => {
      const session = mod.runOrAttachSession({ ...INPUT, engine: "remote" as const });
      const refusal = await session.next().catch((error: unknown) => error);
      expect(refusal).toMatchObject({
        code: "FORBIDDEN",
        message: expect.stringMatching(/not included in this space's plan.*Upgrade to Plus/),
        data: { reason: AIRAPP_ENGINE_PLAN_REQUIRED, engine: "remote", planLabel: "Plus" },
      });
    });
    expect(runs).toBe(0);
  });

  it("does not lock an engine the plan never mentioned", async () => {
    availableEngines = ["browser", "local", "remote"];
    await runWithBusabaseContext(freeSpace, async () => {
      const session = mod.runOrAttachSession(INPUT);
      const pending = session.next();
      await vi.waitFor(() => expect(emit).not.toBeNull());
      emit?.({ type: "log", line: "installing\n" });
      await pending;
      await session.return(undefined as never);
    });
    expect(runs).toBe(1);
  });

  it("starts remote for a space whose plan includes it", async () => {
    availableEngines = ["browser", "remote"];
    await runWithBusabaseContext({ resolveAirAppEngineLock: async () => null }, async () => {
      const session = mod.runOrAttachSession({ ...INPUT, engine: "remote" as const });
      const pending = session.next();
      await vi.waitFor(() => expect(emit).not.toBeNull());
      emit?.({ type: "log", line: "provisioned\n" });
      await expect(pending).resolves.toMatchObject({ value: { type: "log" } });
      await session.return(undefined as never);
    });
    expect(runs).toBe(1);
  });

  it("keeps a host with no plan gate capability-only, as before", async () => {
    // Open source, Desktop, self-hosted: no hook, so remote runs wherever a
    // Sandock is configured.
    availableEngines = ["browser", "remote"];
    const session = mod.runOrAttachSession({ ...INPUT, engine: "remote" as const });
    const pending = session.next();
    await vi.waitFor(() => expect(emit).not.toBeNull());
    emit?.({ type: "log", line: "provisioned\n" });
    await pending;
    await session.return(undefined as never);
    expect(runs).toBe(1);
  });

  it("still says 'not offered' first when the deployment has no such engine", async () => {
    availableEngines = ["browser"];
    await runWithBusabaseContext(freeSpace, async () => {
      const session = mod.runOrAttachSession({ ...INPUT, engine: "remote" as const });
      await expect(session.next()).rejects.toThrow(/not offered by this deployment/);
    });
  });
});

describe("remote Vault environment snapshots", () => {
  const remoteInput = { ...INPUT, engine: "remote" as const };

  const startAndDetach = async (engine: "local" | "remote" = "remote") => {
    const count = runs;
    const stream = mod.runOrAttachSession({ ...INPUT, engine });
    const pending = stream.next();
    await vi.waitFor(() => expect(runs).toBe(count + 1));
    emit?.({ type: "log", line: "started\n" });
    await pending;
    await stream.return(undefined as never);
  };

  it("copies the host-resolved values for each owner without changing process.env", async () => {
    const firstEnv = {
      ARGOCD_AWS_TOKEN: "first-owner-token",
      ARGOCD_AWS_BASE_URL: "https://argo.one",
    };
    const previousProcessValue = process.env.ARGOCD_AWS_TOKEN;
    await runWithBusabaseContext({ vaultRuntimeEnv: firstEnv }, () => startAndDetach());
    firstEnv.ARGOCD_AWS_TOKEN = "rotated-after-start";
    firstEnv.ARGOCD_AWS_BASE_URL = "https://changed.one";

    currentOwner = "user-2";
    await runWithBusabaseContext(
      { vaultRuntimeEnv: { ARGOCD_AWS_TOKEN: "second-owner-token" } },
      () => startAndDetach(),
    );
    expect(remoteInputs).toEqual([
      expect.objectContaining({
        owner: "user-1",
        runtimeEnv: {
          ARGOCD_AWS_TOKEN: "first-owner-token",
          ARGOCD_AWS_BASE_URL: "https://argo.one",
        },
      }),
      expect.objectContaining({
        owner: "user-2",
        runtimeEnv: { ARGOCD_AWS_TOKEN: "second-owner-token" },
      }),
    ]);
    expect(process.env.ARGOCD_AWS_TOKEN).toBe(previousProcessValue);
    expect(JSON.stringify(mod.listRunSessions())).not.toContain("owner-token");
  });

  it("does not forward Vault to the local runtime", async () => {
    await runWithBusabaseContext({ vaultRuntimeEnv: { ARGOCD_AWS_TOKEN: "remote-only" } }, () =>
      startAndDetach("local"),
    );
    expect(remoteInputs).toEqual([]);
    expect(localInputs[0]).not.toHaveProperty("runtimeEnv");
  });

  it("keeps a live run's startup snapshot until Stop then Run", async () => {
    await runWithBusabaseContext({ vaultRuntimeEnv: { ARGOCD_AWS_TOKEN: "original" } }, () =>
      startAndDetach(),
    );
    await runWithBusabaseContext({ vaultRuntimeEnv: { ARGOCD_AWS_TOKEN: "rotated" } }, async () => {
      expect(await attachAndCollect(mod.runOrAttachSession(remoteInput), 1)).toEqual([
        { type: "log", line: "started\n" },
      ]);
      expect(remoteInputs).toHaveLength(1);
      await mod.stopRunSession(INPUT.nodeId);
      await startAndDetach();
    });
    expect(remoteInputs[1]).toMatchObject({ runtimeEnv: { ARGOCD_AWS_TOKEN: "rotated" } });
  });

  it("does not access Vault before permission and engine/plan gates pass", async () => {
    const readValue = vi.fn(() => "must-not-be-read");
    const vaultRuntimeEnv = Object.defineProperty({}, "TOKEN", {
      enumerable: true,
      get: readValue,
    });
    const { assertNodePermission } = await import("../../../logic/node-acl");
    vi.mocked(assertNodePermission).mockRejectedValueOnce(new Error("permission denied"));
    await runWithBusabaseContext({ vaultRuntimeEnv }, async () => {
      await expect(mod.runOrAttachSession(remoteInput).next()).rejects.toThrow("permission denied");
    });
    availableEngines = ["browser"];
    await runWithBusabaseContext({ vaultRuntimeEnv }, async () => {
      await expect(mod.runOrAttachSession(remoteInput).next()).rejects.toThrow("not offered");
    });
    availableEngines = ["browser", "remote"];
    await runWithBusabaseContext(
      {
        vaultRuntimeEnv,
        resolveAirAppEngineLock: async () => ({
          lockedEngines: ["remote"],
          planLabel: "Plus",
        }),
      },
      async () => {
        await expect(mod.runOrAttachSession(remoteInput).next()).rejects.toThrow("not included");
      },
    );
    expect(readValue).not.toHaveBeenCalled();
    expect(remoteInputs).toEqual([]);
  });
});

describe("remote Vault environment for a host that requires named reads", () => {
  const withManifest = (manifest?: unknown) => ({
    ...INPUT,
    engine: "remote" as const,
    files: {
      "package.json": "{}",
      ...(manifest === undefined ? {} : { "airapp.json": JSON.stringify(manifest) }),
    },
  });
  const startAndDetach = async (input: ReturnType<typeof withManifest>) => {
    const count = runs;
    const stream = mod.runOrAttachSession(input);
    const pending = stream.next();
    await vi.waitFor(() => expect(runs).toBe(count + 1));
    emit?.({ type: "log", line: "started\n" });
    await pending;
    await stream.return(undefined as never);
  };

  it("injects only the names airapp.json declares, never the whole runtime slice", async () => {
    const loadVaultRuntimeEnv = vi.fn(async () => ({ EVERYTHING: "must-not-leak" }));
    const loadNamedVaultRuntimeEnv = vi.fn(async (names: readonly string[]) =>
      Object.fromEntries(names.map((name) => [name, `value-of-${name}`])),
    );
    await runWithBusabaseContext({ loadVaultRuntimeEnv, loadNamedVaultRuntimeEnv }, () =>
      startAndDetach(withManifest({ vault: ["OPENAI_API_KEY"] })),
    );
    expect(loadNamedVaultRuntimeEnv).toHaveBeenCalledWith(["OPENAI_API_KEY"]);
    expect(loadVaultRuntimeEnv).not.toHaveBeenCalled();
    expect(remoteInputs).toEqual([
      expect.objectContaining({ runtimeEnv: { OPENAI_API_KEY: "value-of-OPENAI_API_KEY" } }),
    ]);
  });

  it("injects nothing when the app declares no names", async () => {
    const loadVaultRuntimeEnv = vi.fn(async () => ({ EVERYTHING: "must-not-leak" }));
    const loadNamedVaultRuntimeEnv = vi.fn(async () => ({ NEVER: "asked" }));
    await runWithBusabaseContext({ loadVaultRuntimeEnv, loadNamedVaultRuntimeEnv }, () =>
      startAndDetach(withManifest()),
    );
    expect(loadNamedVaultRuntimeEnv).not.toHaveBeenCalled();
    expect(loadVaultRuntimeEnv).not.toHaveBeenCalled();
    expect(remoteInputs).toEqual([expect.objectContaining({ runtimeEnv: {} })]);
  });

  it("starts nothing when a declared name does not resolve", async () => {
    const loadNamedVaultRuntimeEnv = vi.fn(async () => {
      throw new Error("does not exist or cannot be read");
    });
    await runWithBusabaseContext({ loadNamedVaultRuntimeEnv }, async () => {
      await expect(
        mod.runOrAttachSession(withManifest({ vault: ["MISSING"] })).next(),
      ).rejects.toThrow("does not exist or cannot be read");
    });
    expect(remoteInputs).toEqual([]);
  });

  it("keeps the full runtime slice on a host without named reads", async () => {
    await runWithBusabaseContext({ vaultRuntimeEnv: { TOKEN: "person-run" } }, () =>
      startAndDetach(withManifest({ vault: ["OTHER"] })),
    );
    expect(remoteInputs).toEqual([
      expect.objectContaining({ runtimeEnv: { TOKEN: "person-run" } }),
    ]);
  });
});

describe("finite agent preview snapshots", () => {
  it("separates installed from ready and clears a dead preview URL", async () => {
    expect(await mod.startRunSession(INPUT)).toMatchObject({
      status: "installing",
      engine: "local",
      previewUrl: null,
      logs: [],
    });
    emit?.({ type: "installed" });
    await vi.waitFor(async () =>
      expect((await mod.getRunSessionState(INPUT.nodeId)).status).toBe("starting"),
    );
    emit?.({ type: "log", line: "listening\n" });
    emit?.({ type: "ready", previewUrl: "/api/airapp-preview/node-1/" });
    await vi.waitFor(async () =>
      expect(await mod.getRunSessionState(INPUT.nodeId)).toMatchObject({
        status: "running",
        previewUrl: "/api/airapp-preview/node-1/",
        logs: ["listening\n"],
      }),
    );
    emit?.({ type: "exit", code: 2 });
    await vi.waitFor(async () =>
      expect(await mod.getRunSessionState(INPUT.nodeId)).toMatchObject({
        status: "failed",
        previewUrl: null,
        exitCode: 2,
        error: "Preview process exited with code 2.",
      }),
    );
  });

  it("starts one process for concurrent starts and preserves it when the caller returns", async () => {
    const states = await Promise.all(Array.from({ length: 8 }, () => mod.startRunSession(INPUT)));
    expect(states.every((state) => state.engine === "local")).toBe(true);
    expect(runs).toBe(1);
    expect(aborted).toBe(false);
    expect(mod.listRunSessions()).toHaveLength(1);
    await expect(mod.startRunSession({ ...INPUT, engine: "remote" })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(runs).toBe(1);
    expect(await mod.stopRunSession(INPUT.nodeId)).toEqual({ stopped: true });
    expect(await mod.getRunSessionState(INPUT.nodeId)).toEqual({
      status: "stopped",
      engine: null,
      previewUrl: null,
      logs: [],
      error: null,
      exitCode: null,
    });
  });

  it("reads only the owner's output and never starts a process when asking for state", async () => {
    await mod.startRunSession(INPUT);
    emit?.({ type: "error", message: "private install error" });
    await vi.waitFor(async () =>
      expect((await mod.getRunSessionState(INPUT.nodeId)).error).toBe("private install error"),
    );
    currentOwner = "user-2";
    expect(await mod.getRunSessionState(INPUT.nodeId)).toMatchObject({
      status: "stopped",
      error: null,
      logs: [],
    });
    expect(await mod.stopRunSession(INPUT.nodeId)).toEqual({ stopped: false });
    expect(runs).toBe(1);
    currentOwner = "user-1";
    expect((await mod.getRunSessionState(INPUT.nodeId)).error).toBe("private install error");
  });

  it("retains bounded log output, including the latest lines", async () => {
    await mod.startRunSession(INPUT);
    for (let index = 0; index < 2100; index += 1) emit?.({ type: "log", line: `line ${index}\n` });
    await vi.waitFor(async () =>
      expect((await mod.getRunSessionState(INPUT.nodeId)).logs.at(-1)).toBe("line 2099\n"),
    );
    const state = await mod.getRunSessionState(INPUT.nodeId);
    expect(state.logs.length).toBeLessThanOrEqual(2000);
    expect(state.logs).not.toContain("line 0\n");
  });
});
