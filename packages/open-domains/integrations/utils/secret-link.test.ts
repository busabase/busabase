import { describe, expect, it } from "vitest";
import { findMcpSecretLinkProvider } from "../data/mcp-providers";
import {
  isKeyRejectedResult,
  parseSecretLink,
  redactSecretUrl,
  scrubUrlSecrets,
  secretLinkService,
} from "./secret-link";

const dingtalk = findMcpSecretLinkProvider("dingtalk-mcp");
const wecom = findMcpSecretLinkProvider("wecom-mcp");
if (!dingtalk || !wecom) throw new Error("link providers missing from the catalog");

describe("parseSecretLink", () => {
  const link = "https://mcp-gw.dingtalk.com/server/abc123?key=test-secret-link";

  it("takes the link, padded or inside a pasted config block", () => {
    expect(parseSecretLink(dingtalk, `  ${link}\n`)).toBe(link);
    const config = JSON.stringify({ mcpServers: { dd: { type: "streamable-http", url: link } } });
    expect(parseSecretLink(dingtalk, config)).toBe(link);
  });

  it("refuses another host, a look-alike, plain HTTP and a link without its key", () => {
    for (const pasted of [
      "https://evil.example/server/abc?key=1",
      "https://mcp-gw.dingtalk.com.evil.example/server/abc?key=1",
      "https://mcp-gw.dingtalk.com@evil.example/server/abc?key=1",
      "https://mcp-gw.dingtalk.com/other/abc?key=1",
      "https://mcp-gw.dingtalk.com/server/../other?key=1",
      "http://mcp-gw.dingtalk.com/server/abc?key=1",
      "https://mcp-gw.dingtalk.com/server/abc",
      "not a link",
    ]) {
      expect(() => parseSecretLink(dingtalk, pasted), pasted).toThrow(/钉钉/);
    }
  });

  it("names the WeCom service from the path", () => {
    const todo = parseSecretLink(wecom, "https://qyapi.weixin.qq.com/mcp/v2/bot/todo?apikey=k123");
    expect(secretLinkService(wecom, todo)).toBe("todo");
    expect(
      secretLinkService(wecom, "https://qyapi.weixin.qq.com/mcp/robot-doc?apikey=k"),
    ).toBeNull();
    expect(secretLinkService(dingtalk, link)).toBeNull();
  });
});

describe("keeping the key out of sight", () => {
  it("drops query and user info, and leaves other URLs exactly as typed", () => {
    expect(redactSecretUrl("https://a.example/mcp?key=s#x")).toBe("https://a.example/mcp");
    expect(redactSecretUrl("https://u:p@a.example/mcp")).toBe("https://a.example/mcp");
    for (const plain of ["https://a.example", "imaps://imap.qq.com:993", "not a url"]) {
      expect(redactSecretUrl(plain)).toBe(plain);
    }
  });

  it("blanks the key wherever a provider echoes it", () => {
    const secret = "https://a.example/mcp?apikey=ab%2Bcd%3D12";
    expect(scrubUrlSecrets("bad key ab+cd=12 (ab%2Bcd%3D12)", secret)).toBe("bad key *** (***)");
    expect(scrubUrlSecrets("untouched", undefined)).toBe("untouched");
  });

  it("reads WeCom's refusal inside an otherwise successful result", () => {
    const text = (value: unknown) => [{ type: "text", text: JSON.stringify(value) }];
    expect(isKeyRejectedResult(wecom, text({ errcode: 850001 }))).toBe(true);
    expect(isKeyRejectedResult(wecom, text({ errcode: 0 }))).toBe(false);
    expect(isKeyRejectedResult(wecom, [{ type: "text", text: "plain" }])).toBe(false);
    expect(isKeyRejectedResult(dingtalk, text({ errcode: 850001 }))).toBe(false);
  });
});
