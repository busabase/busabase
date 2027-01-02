import dns from "node:dns";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { runWithLocalContext, runWithMemberContext } from "../../../context";
import { dialRemoteAcpSocket } from "./remote-agents-logic";
import { isPublicAddress } from "./remote-endpoint-guard";

const asTenant = <T>(fn: () => Promise<T>) =>
  runWithMemberContext({ db: {} as never, ownerId: "tenant" }, fn);
const dial = (endpoint: string) => asTenant(() => dialRemoteAcpSocket(endpoint, "key"));

/** Answers every name with `addresses`, the way the socket itself asks. */
const resolveTo = (...addresses: string[]) =>
  vi.spyOn(dns, "lookup").mockImplementation(((_host: string, _options: unknown, done: unknown) =>
    (done as (error: null, found: unknown) => void)(
      null,
      addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })),
    )) as never);

const listen = async () => {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const connections: string[] = [];
  server.on("connection", (_socket, request) => connections.push(request.url ?? ""));
  return { server, connections, port: (server.address() as AddressInfo).port };
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("tells public addresses from special-purpose ones", () => {
  for (const address of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "2606:4700:4700::1111"]) {
    expect(isPublicAddress(address), address).toBe(true);
  }
  for (const address of [
    "0.0.0.0",
    "10.0.0.1",
    "100.100.100.200",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.168.1.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
    "64:ff9b::7f00:1",
    "2002:7f00:1::",
    "fc00::1",
    "fd00:ec2::254",
    "fe80::1",
    "not-an-address",
  ]) {
    expect(isPublicAddress(address), address).toBe(false);
  }
});

describe("a hosted account's endpoint", () => {
  it.each([
    "wss://127.0.0.1/api/acp",
    "wss://2130706433/api/acp",
    "wss://0x7f.1/api/acp",
    "wss://169.254.169.254/latest/meta-data",
    "wss://10.0.0.5:6379/",
    "wss://[::1]/api/acp",
    "wss://[::ffff:169.254.169.254]/",
  ])("is refused at a private address: %s", async (endpoint) => {
    await expect(dial(endpoint)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("addresses on the public internet"),
    });
  });

  it.each(["ws://agent.example/api/acp", "http://agent.example/", "ws+unix:/tmp/x.sock:/"])(
    "is refused without encryption: %s",
    async (endpoint) => {
      await expect(dial(endpoint)).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: expect.stringContaining("must start with wss://"),
      });
    },
  );

  it("is refused when any address of its name is private, without connecting", async () => {
    const { server, connections, port } = await listen();
    for (const found of [["127.0.0.1"], ["8.8.8.8", "127.0.0.1"], ["::1"], []]) {
      resolveTo(...found);
      await expect(dial(`wss://agent.example:${port}/`), found.join()).rejects.toMatchObject({
        message: expect.stringContaining("addresses on the public internet"),
      });
    }
    expect(connections).toEqual([]);
    server.close();
  });

  it("may be the Buda this deployment is configured for, and only its agent address", async () => {
    const { server, connections, port } = await listen();
    vi.stubEnv("BUDA_OAUTH_ORIGIN", `http://127.0.0.1:${port}`);
    (await dial(`ws://127.0.0.1:${port}/api/acp?agentId=a`)).terminate();
    await expect(dial(`ws://127.0.0.1:${port}/internal`)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(connections).toEqual(["/api/acp?agentId=a"]);
    server.close();
  });

  it("does not follow a redirect", async () => {
    const { createServer } = await import("node:http");
    const target = await listen();
    const redirecting = createServer();
    redirecting.on("upgrade", (_request, socket) =>
      socket.end(`HTTP/1.1 302 Found\r\nLocation: ws://127.0.0.1:${target.port}/\r\n\r\n`),
    );
    await new Promise<void>((resolve) => redirecting.listen(0, "127.0.0.1", resolve));
    const { port } = redirecting.address() as AddressInfo;
    vi.stubEnv("BUDA_OAUTH_ORIGIN", `http://127.0.0.1:${port}`);
    await expect(dial(`ws://127.0.0.1:${port}/api/acp`)).rejects.toMatchObject({
      message: expect.stringContaining("302"),
    });
    expect(target.connections).toEqual([]);
    redirecting.close();
    target.server.close();
  });
});

it("still reaches this machine from the local edition, or where the operator allows it", async () => {
  const { server, port } = await listen();
  const endpoint = `ws://127.0.0.1:${port}/`;
  (await runWithLocalContext(() => dialRemoteAcpSocket(endpoint, "key"))).terminate();
  vi.stubEnv("ACPROUTER_ALLOW_PRIVATE_ENDPOINTS", "true");
  (await dial(endpoint)).terminate();
  server.close();
});
