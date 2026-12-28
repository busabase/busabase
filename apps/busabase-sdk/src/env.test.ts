import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_BASE_URL, resolveConfig } from "./client.js";
import { CONNECTION_ENV_PREFIXES } from "./env.js";

const [OWN, OTHER] = CONNECTION_ENV_PREFIXES;
const stub = (values: Record<string, string>) => {
  for (const prefix of CONNECTION_ENV_PREFIXES)
    for (const name of ["BASE_URL", "API_KEY", "SPACE_ID", "WEB_URL"])
      vi.stubEnv(`${prefix}_${name}`, values[`${prefix}_${name}`] ?? "");
};
const connection = (config = {}) => {
  const { baseUrl, apiKey, spaceId } = resolveConfig(config);
  return { baseUrl, apiKey, spaceId };
};
const otherSet = {
  [`${OTHER}_BASE_URL`]: "https://other.test",
  [`${OTHER}_API_KEY`]: "other-key",
  [`${OTHER}_SPACE_ID`]: "other-space",
};
const none = { apiKey: undefined, spaceId: undefined };

describe("connection variables of both products", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("uses the other product's set when this one's is absent", () => {
    stub(otherSet);
    expect(connection()).toEqual({
      baseUrl: "https://other.test",
      apiKey: "other-key",
      spaceId: "other-space",
    });
  });

  it("prefers its own set and never fills a gap in it from the other one", () => {
    stub({ ...otherSet, [`${OWN}_API_KEY`]: "own-key" });
    expect(connection()).toEqual({ baseUrl: DEFAULT_BASE_URL, ...none, apiKey: "own-key" });
    stub({ ...otherSet, [`${OWN}_BASE_URL`]: "https://own.test" });
    expect(connection()).toEqual({ baseUrl: "https://own.test", ...none });
  });

  it("ignores the other product's key when its server is not named", () => {
    stub({ [`${OTHER}_API_KEY`]: "other-key" });
    expect(connection()).toEqual({ baseUrl: DEFAULT_BASE_URL, ...none });
  });

  it("does not send the other product's key to another server, or a given key to its server", () => {
    stub(otherSet);
    expect(connection({ baseUrl: "https://own.test" })).toEqual({
      baseUrl: "https://own.test",
      ...none,
    });
    expect(connection({ apiKey: "given" })).toEqual({
      baseUrl: DEFAULT_BASE_URL,
      ...none,
      apiKey: "given",
    });
    expect(connection({ baseUrl: "https://other.test/" }).apiKey).toBe("other-key");
    // A caller's own key does not pick up the other account's space, even on that server.
    expect(connection({ baseUrl: "https://other.test", apiKey: "given" })).toEqual({
      baseUrl: "https://other.test",
      ...none,
      apiKey: "given",
    });
  });
});
