import { describe, expect, it } from "vitest";

import { hasContentSignature, matchesDeclaredImageType } from "./content-sniff";

const bytes = (...values: (number | string)[]) =>
  Uint8Array.from(
    values.flatMap((value) =>
      typeof value === "string" ? Array.from(value, (char) => char.charCodeAt(0)) : [value],
    ),
  );

describe("matchesDeclaredImageType", () => {
  it.each([
    ["image/png", bytes(0x89, "PNG", 0x0d, 0x0a, 0x1a, 0x0a, "rest")],
    ["image/jpeg", bytes(0xff, 0xd8, 0xff, 0xe0)],
    ["image/jpg", bytes(0xff, 0xd8, 0xff, 0xe1)],
    ["image/gif", bytes("GIF89a")],
    ["image/webp", bytes("RIFF", 0, 0, 0, 0, "WEBPVP8 ")],
    ["image/avif", bytes(0, 0, 0, 0x1c, "ftypavif")],
    ["image/png; charset=binary", bytes(0x89, "PNG", 0x0d, 0x0a, 0x1a, 0x0a)],
  ])("accepts a real %s", (type, head) => {
    expect(matchesDeclaredImageType(head, type)).toBe(true);
  });

  it.each([
    ["an SVG", bytes('<svg xmlns="http://www.w3.org/2000/svg">')],
    ["an HTML page", bytes("<!doctype html><script>")],
    ["a JPEG", bytes(0xff, 0xd8, 0xff, 0xe0)],
    ["an empty object", bytes()],
  ])("refuses %s declared as image/png", (_, head) => {
    expect(matchesDeclaredImageType(head, "image/png")).toBe(false);
  });

  it("does not judge types it has no signature for", () => {
    expect(hasContentSignature("application/pdf")).toBe(false);
    expect(matchesDeclaredImageType(bytes("anything"), "application/pdf")).toBe(true);
    expect(hasContentSignature("IMAGE/PNG")).toBe(true);
  });
});
