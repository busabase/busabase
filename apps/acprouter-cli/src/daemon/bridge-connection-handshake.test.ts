import { createServer, type Socket } from "node:net";
import { describe, expect, it } from "vitest";
import { startBridgeConnection } from "./bridge-connection";

describe("startBridgeConnection — unanswered handshake", () => {
  it("dials again when the host accepts the connection but never answers", async () => {
    const accepted: Socket[] = [];
    let onSecondDial = () => {};
    const secondDial = new Promise<void>((resolve) => {
      onSecondDial = resolve;
    });
    const server = createServer((socket) => {
      socket.on("error", () => {});
      accepted.push(socket);
      if (accepted.length === 2) onSecondDial();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");

    const handle = startBridgeConnection(
      {
        server: `http://127.0.0.1:${address.port}`,
        machineId: "machine_1",
        dir: process.cwd(),
        intendedAgentSlug: null,
      },
      () => {},
    );
    try {
      await secondDial;
      expect(accepted.length).toBeGreaterThanOrEqual(2);
    } finally {
      handle.stop();
      for (const socket of accepted) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 20_000);
});
