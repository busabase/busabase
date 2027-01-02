import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  bridgeUrl,
  checkIn,
  registerComputer,
  requireComputerSupport,
  ServiceRefusal,
  ServiceUnreachable,
} from "./service-client";

let running: Server | undefined;

/** A server that gives every request the same answer, and what it was asked. */
async function answering(status: number, body: string, type = "application/json") {
  const asked: Array<{ path?: string; authorization?: string; body: string }> = [];
  running = createServer((request, response) => {
    let text = "";
    request.on("data", (chunk) => {
      text += chunk;
    });
    request.on("end", () => {
      asked.push({
        path: request.url,
        authorization: request.headers.authorization,
        body: text,
      });
      response.writeHead(status, { "content-type": type }).end(body);
    });
  });
  await new Promise<void>((resolve) => running?.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(running.address() as AddressInfo).port}`, asked };
}

afterEach(async () => {
  await new Promise((resolve) => (running ? running.close(resolve) : resolve(null)));
  running = undefined;
});

const report = { platform: "linux", cliVersion: "1.0.0", capabilities: [] };

describe("asking a Busabase about this computer", () => {
  it("reports with the computer's own credential", async () => {
    const { url, asked } = await answering(200, JSON.stringify({ active: true, name: "Laptop" }));
    await expect(checkIn(url, "credential-1", report)).resolves.toEqual({
      active: true,
      name: "Laptop",
    });
    expect(asked).toEqual([
      {
        path: "/api/local-agents/check-in",
        authorization: "Bearer credential-1",
        body: JSON.stringify(report),
      },
    ]);
  });

  it("passes on the reason when the server says no", async () => {
    const { url } = await answering(403, JSON.stringify({ message: "Sign in yourself." }));
    const refusal = await registerComputer(url, "t", {
      ...report,
      deviceId: "device-0001",
      name: "Laptop",
    }).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(ServiceRefusal);
    expect(refusal).toMatchObject({ status: 403, message: "Sign in yourself." });
  });

  it("takes a server that wants a sign-in as one that can", async () => {
    const { url } = await answering(401, JSON.stringify({ message: "Sign in again." }));
    await expect(requireComputerSupport(url)).resolves.toBeUndefined();
  });

  it.each([
    ["its own not-found page", 404, "<html>", "text/html"],
    ["a page for any address", 200, "<html>", "text/html"],
  ])("says an older Busabase cannot do this yet: %s", async (_name, status, body, type) => {
    const { url } = await answering(status, body, type);
    await expect(requireComputerSupport(url)).rejects.toThrow(
      `${url} cannot use agents on your own computers yet.`,
    );
  });

  // Taking these for "disconnected on the web" would drop a computer for good.
  it.each([
    ["the server is being restarted", 502, "<html>"],
    ["a network's own sign-in page", 401, "<html>"],
    ["the server failed", 500, JSON.stringify({ message: "Internal error" })],
  ])("keeps trying when it is not our answer: %s", async (_name, status, body) => {
    const { url } = await answering(status, body);
    await expect(checkIn(url, "credential-1", report)).rejects.toBeInstanceOf(ServiceUnreachable);
  });

  it("keeps trying when nothing answers", async () => {
    await expect(checkIn("http://127.0.0.1:9", "c", report)).rejects.toBeInstanceOf(
      ServiceUnreachable,
    );
  });

  it("opens the line the way the server is reached", () => {
    expect(bridgeUrl("https://busabase.com")).toBe("wss://busabase.com/api/local-agents/bridge");
    expect(bridgeUrl("http://localhost:3000")).toBe("ws://localhost:3000/api/local-agents/bridge");
  });
});
