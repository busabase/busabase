import { describe, expect, it } from "vitest";
import { isPlaceholderEmail } from "./placeholder-email";

describe("isPlaceholderEmail", () => {
  it("recognises Better Auth and Buda mini-program placeholders", () => {
    expect(isPlaceholderEmail("oABC123@wechat.placeholder.invalid")).toBe(true);
    expect(isPlaceholderEmail("wx-mp-oABC123@users.buda.im")).toBe(true);
  });

  it("does not flag real addresses", () => {
    expect(isPlaceholderEmail("kelly@example.com")).toBe(false);
    expect(isPlaceholderEmail("someone@users.buda.im")).toBe(false);
    expect(isPlaceholderEmail(null)).toBe(false);
  });
});
