import { afterEach, describe, expect, it, vi } from "vitest";
import { createFormResponseKey } from "./response-key";

afterEach(() => vi.unstubAllGlobals());

describe("createFormResponseKey", () => {
  it("uses the native UUID implementation when available", () => {
    const randomUUID = vi.fn(() => "aabbccdd-0000-4000-8000-112233445566");
    vi.stubGlobal("crypto", { randomUUID });

    expect(createFormResponseKey()).toBe("aabbccdd-0000-4000-8000-112233445566");
    expect(randomUUID).toHaveBeenCalledOnce();
  });

  it("generates UUIDv4 keys using secure random bytes on HTTP subdomains", () => {
    const getRandomValues = vi.fn((bytes: Uint8Array) => {
      bytes.fill(255);
      return bytes;
    });
    vi.stubGlobal("crypto", { getRandomValues });

    expect(createFormResponseKey()).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
    expect(getRandomValues).toHaveBeenCalledOnce();
    expect(getRandomValues.mock.calls[0]?.[0]).toHaveLength(16);
  });
});
