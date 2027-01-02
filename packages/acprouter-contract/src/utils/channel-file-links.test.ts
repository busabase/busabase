import { describe, expect, it } from "vitest";
import { channelFileLinkStream, normalizeChannelFileLinks } from "./channel-file-links";

describe("native send links", () => {
  it("normalizes only explicit send links across every split", () => {
    const input =
      "See [Download](send:bundle-return.zip) and [结果](send:结果 2.csv) [send:a.txt] [other](https://example.org)";
    const expected =
      "See [send:bundle-return.zip] and [send:结果 2.csv] [send:a.txt] [other](https://example.org)";
    expect(normalizeChannelFileLinks(input)).toBe(expected);
    for (let i = 0; i <= input.length; i++) {
      const stream = channelFileLinkStream();
      expect(stream.push(input.slice(0, i)) + stream.push(input.slice(i)) + stream.flush()).toBe(
        expected,
      );
    }
    const stream = channelFileLinkStream();
    expect([...input].map((c) => stream.push(c)).join("") + stream.flush()).toBe(expected);
  });
  it.each(["/private/file", "../other", "a\\b", ".", "..", "a:b", "https://example.org", " bad"])(
    "leaves %s alone",
    (name) => {
      const text = `[Download](send:${name})`;
      expect(normalizeChannelFileLinks(text)).toBe(text);
    },
  );
});
