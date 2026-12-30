import { describe, expect, it } from "vitest";
import { isBrowserPageLoad, respondToWorkspaceAddress } from "./agent-guide-response";

const BROWSER = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };

const open = (
  address: string,
  {
    headers = {},
    mode = "cloud",
    method = "GET",
  }: { headers?: Record<string, string>; mode?: "cloud" | "local"; method?: string } = {},
) => {
  const url = new URL(address);
  return respondToWorkspaceAddress(new Request(url, { headers, method }), {
    pathname: url.pathname,
    searchParams: url.searchParams,
    site: url.origin,
    mode,
  });
};

describe("respondToWorkspaceAddress", () => {
  const address = "https://busabase.com/dashboard/orgAbc12345678/base/nod_1.skill";

  it("gives an agent plain text that is neither cached nor indexed", async () => {
    const response = open(address);
    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(response?.headers.get("cache-control")).toBe("no-store");
    expect(response?.headers.get("x-robots-tag")).toBe("noindex");
    expect(await response?.text()).toContain("nod_1");
  });

  it("sends a person's browser to the page itself", () => {
    const response = open(address, { headers: BROWSER });
    expect(response?.status).toBe(302);
    expect(response?.headers.get("location")).toBe(address.replace(".skill", ""));
  });

  it("gives an agent the guide at the plain page address, and asks before installing", async () => {
    const page = address.replace(".skill", "");
    const text = await open(page, { headers: { accept: "text/markdown, text/html" } })?.text();
    expect(text).toContain("nod_1");
    expect(text).toContain("Ask before you set anything up");
  });

  it("serves the page at the plain address to everyone else", () => {
    const page = address.replace(".skill", "");
    expect(open(page)).toBeNull();
    expect(open(page, { headers: BROWSER })).toBeNull();
    expect(
      open(page, { headers: { "user-agent": "curl/8", cookie: "x.session_token=1" } }),
    ).toBeNull();
  });

  it("shows a person the guide when they ask for it, and leaves other views alone", () => {
    const page = address.replace(".skill", "");
    expect(open(`${page}?view=guide`, { headers: BROWSER })?.status).toBe(200);
    expect(
      open("https://busabase.com/dashboard/orgA/inbox?view=review", { headers: BROWSER }),
    ).toBeNull();
  });

  it("leaves every other address and method alone", () => {
    expect(open("https://busabase.com/dashboard/orgA/nonsense?view=guide")).toBeNull();
    expect(open(address, { method: "POST" })).toBeNull();
    expect(open("https://busabase.com/t/gbrain.skill")).toBeNull();
  });
});

describe("isBrowserPageLoad", () => {
  const h = (init: Record<string, string>) => new Headers(init);
  it("is a page load when a browser says so over https", () => {
    expect(
      isBrowserPageLoad(h({ "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" })),
    ).toBe(true);
    expect(isBrowserPageLoad(h({ "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" }))).toBe(
      false,
    );
  });

  it("recognises a plain-http navigation, which carries no Sec-Fetch headers", () => {
    expect(
      isBrowserPageLoad(h({ "upgrade-insecure-requests": "1", accept: "text/html,*/*;q=0.8" })),
    ).toBe(true);
  });

  it("leaves agent fetchers on the guide, even when they ask for HTML", () => {
    expect(isBrowserPageLoad(h({ accept: "text/html,text/markdown" }))).toBe(false);
    expect(isBrowserPageLoad(h({ accept: "*/*" }))).toBe(false);
    expect(
      isBrowserPageLoad(
        h({ "sec-fetch-mode": "no-cors", "upgrade-insecure-requests": "1", accept: "text/html" }),
      ),
    ).toBe(false);
  });
});
