// @vitest-environment jsdom
import { Blob as NodeBlob } from "node:buffer";
import { createHash, webcrypto } from "node:crypto";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { AirAppVO } from "busabase-contract/types";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeCacheStorage } from "../../../../tests/helpers/fake-cache-storage";
import { CoreI18nProvider } from "../../../i18n";
import { useAirAppRunnerStore } from "../store/airapp-runner-store";
import { AirAppEngineAvailabilityProvider } from "./engine-availability-context";
import { useAirAppRunner } from "./RunPanel";

const mounted: Array<Record<string, unknown>> = [];
vi.mock("./runners/runner-factory", () => ({
  createAirAppRunner: () => ({
    onLog: () => {},
    onReady: () => {},
    onExit: () => {},
    mount: async (files: Record<string, unknown>) => {
      mounted.push(files);
    },
    install: async () => {},
    start: async () => {},
    stop: async () => {},
    dispose: () => {},
  }),
}));

const NODE_ID = "cached-app";
/** What the server holds right now; a test edits it behind the page's back. */
let server = "v1";
const detail = () =>
  ({
    type: "airapp",
    node: { id: NODE_ID, type: "airapp", name: "Weekly report", settings: {} },
    files: [
      {
        path: "server.js",
        updatedAt: server,
        contentHash: `sha256:${createHash("sha256").update(server).digest("hex")}`,
      },
    ],
  }) as unknown as AirAppVO;

const readFile = vi.fn(async () => ({ encoding: "utf8", content: server }));
const getNode = vi.fn(async () => detail());
const orpc = {
  fileTrees: { readFile: { call: readFile } },
  nodes: { get: { call: getNode } },
} as unknown as BusabaseQueryUtils;

function Surface({ airapp }: { airapp: AirAppVO }) {
  const runner = useAirAppRunner({ orpc, airapp });
  return (
    <button type="button" onClick={() => void runner.run()}>
      Run
    </button>
  );
}

function View({ airapp }: { airapp: AirAppVO }) {
  const [client] = useState(() => new QueryClient());
  return (
    <CoreI18nProvider locale="en">
      <QueryClientProvider client={client}>
        <AirAppEngineAvailabilityProvider engines={["browser"]}>
          <Surface airapp={airapp} />
        </AirAppEngineAvailabilityProvider>
      </QueryClientProvider>
    </CoreI18nProvider>
  );
}

describe("running a cached AirApp", () => {
  let fake: ReturnType<typeof createFakeCacheStorage>;
  beforeEach(() => {
    fake = createFakeCacheStorage();
    vi.stubGlobal("caches", fake.storage);
    vi.stubGlobal("crypto", webcrypto);
    // jsdom's Blob is not one the Response in this process can read.
    vi.stubGlobal("Blob", NodeBlob);
    server = "v1";
    mounted.length = 0;
    readFile.mockClear();
    getNode.mockClear();
  });
  afterEach(() => {
    cleanup();
    useAirAppRunnerStore.getState().disposeEntry(NODE_ID);
    vi.unstubAllGlobals();
  });

  it("does not bring back the old file when the page's listing predates an edit", async () => {
    // The page read the listing once and keeps holding it.
    const stale = detail();
    render(<View airapp={stale} />);
    // The first open runs on its own and fills the cache.
    await waitFor(() => expect(mounted).toHaveLength(1));
    await waitFor(() => expect(fake.entries.size).toBe(1));
    expect(getNode).not.toHaveBeenCalled();

    // The control: with nothing edited, a second run is served from the cache.
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(mounted).toHaveLength(2));
    expect(mounted[1]).toEqual({ "server.js": "v1" });
    expect(readFile).toHaveBeenCalledTimes(1);

    server = "v2";
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(mounted).toHaveLength(3));
    expect(mounted[2]).toEqual({ "server.js": "v2" });
  });
});
