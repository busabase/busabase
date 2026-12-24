/**
 * The catalog fetch is untrusted, cross-origin JSON — this covers the one
 * field that would otherwise throw all the way through oRPC's `.output()`
 * validation if a fetched `templates.json` carried a bad value: `risk` must
 * normalize to `undefined` rather than crash the whole gallery for every
 * other card.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetTemplateCatalogCache, listTemplates } from "./catalog";

const baseEntry = {
  subdir: "templates/gated",
  name: "gated",
  description: "The gated desk.",
  category: "ops",
  stats: { folders: 0, docs: 0, bases: 1, records: 0, files: 1, airapps: 1, skill: true },
};

const mockCatalog = (templates: unknown[]) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify({ repo: "busabase/templates", ref: "main", templates }), {
          status: 200,
        }),
    ),
  );

beforeEach(() => {
  __resetTemplateCatalogCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("listTemplates — risk normalization", () => {
  it("passes through a recognized risk level", async () => {
    mockCatalog([{ ...baseEntry, risk: "gated-write" }]);
    const catalog = await listTemplates();
    expect(catalog.templates[0].risk).toBe("gated-write");
  });

  it("drops an unrecognized risk value instead of throwing", async () => {
    mockCatalog([{ ...baseEntry, risk: "review-first" }]);
    const catalog = await listTemplates();
    expect(catalog.error).toBeUndefined();
    expect(catalog.templates).toHaveLength(1);
    expect(catalog.templates[0].risk).toBeUndefined();
  });

  it("leaves risk undefined when the entry never declares one", async () => {
    mockCatalog([baseEntry]);
    const catalog = await listTemplates();
    expect(catalog.templates[0].risk).toBeUndefined();
  });
});

describe("listTemplates — description is iString", () => {
  it("passes through a plain-string description unchanged", async () => {
    mockCatalog([baseEntry]);
    const catalog = await listTemplates();
    expect(catalog.templates[0].description).toBe("The gated desk.");
  });

  it("does not throw oRPC's .output() validation on a locale-keyed description", async () => {
    mockCatalog([
      { ...baseEntry, description: { en: "The gated desk.", "zh-CN": "受限工作台。" } },
    ]);
    const catalog = await listTemplates();
    expect(catalog.error).toBeUndefined();
    expect(catalog.templates[0].description).toEqual({
      en: "The gated desk.",
      "zh-CN": "受限工作台。",
    });
  });
});

describe("listTemplates — displayName is optional iString", () => {
  it("is absent when the entry never declares one", async () => {
    mockCatalog([baseEntry]);
    const catalog = await listTemplates();
    expect(catalog.templates[0].displayName).toBeUndefined();
  });

  it("passes through a locale-keyed displayName without throwing", async () => {
    mockCatalog([{ ...baseEntry, displayName: { en: "Gated Desk", "zh-CN": "受限工作台" } }]);
    const catalog = await listTemplates();
    expect(catalog.error).toBeUndefined();
    expect(catalog.templates[0].displayName).toEqual({
      en: "Gated Desk",
      "zh-CN": "受限工作台",
    });
  });
});

/**
 * The two asset kinds resolve against different GitHub hosts, and swapping
 * them is silent: a clip fetched from `raw` returns an LFS pointer file that a
 * `<video>` simply fails to play, with no error anywhere.
 */
describe("listTemplates — asset URLs", () => {
  it("serves the demo clip from the media host, which resolves LFS objects", async () => {
    mockCatalog([{ ...baseEntry, video: "assets/recordings/gated.mp4" }]);
    const result = await listTemplates();
    expect(result.templates[0]?.video).toBe(
      "https://media.githubusercontent.com/media/busabase/templates/main/templates/gated/assets/recordings/gated.mp4",
    );
  });

  it("keeps screenshots on the raw host, which is right for ordinary objects", async () => {
    mockCatalog([
      {
        ...baseEntry,
        screenshots: ["assets/screenshots/cover.webp"],
        video: "assets/recordings/gated.mp4",
      },
    ]);
    const result = await listTemplates();
    expect(result.templates[0]?.screenshots[0]).toBe(
      "https://raw.githubusercontent.com/busabase/templates/main/templates/gated/assets/screenshots/cover.webp",
    );
  });

  it("leaves video undefined when the entry never declares one", async () => {
    mockCatalog([baseEntry]);
    const result = await listTemplates();
    expect(result.templates[0]?.video).toBeUndefined();
  });
});

/**
 * Clip lists resolve like single clips (LFS media host), and a card from a
 * catalog that never heard of `videos` must come out exactly as before.
 */
describe("listTemplates — several clips", () => {
  const MEDIA = "https://media.githubusercontent.com/media/busabase/templates/main/templates/gated";

  it("resolves default and localized clips on the media host and posters on the raw host", async () => {
    const RAW = "https://raw.githubusercontent.com/busabase/templates/main/templates/gated";
    mockCatalog([
      {
        ...baseEntry,
        video: "assets/recordings/tour.mp4",
        videos: [
          {
            src: "assets/recordings/tour.mp4",
            title: "30-second tour",
            poster: "assets/screenshots/tour.webp",
          },
          { src: "assets/recordings/full.mp4", title: "Full walkthrough" },
        ],
        locales: {
          "zh-CN": {
            videos: [
              {
                src: "assets/recordings/tour-zh-CN.mp4",
                title: "30 秒看懂",
                poster: "assets/screenshots/tour-zh-CN.webp",
              },
            ],
          },
        },
      },
    ]);
    const [card] = (await listTemplates()).templates;
    expect(card.video).toBe(`${MEDIA}/assets/recordings/tour.mp4`);
    expect(card.videos).toEqual([
      {
        src: `${MEDIA}/assets/recordings/tour.mp4`,
        title: "30-second tour",
        poster: `${RAW}/assets/screenshots/tour.webp`,
      },
      { src: `${MEDIA}/assets/recordings/full.mp4`, title: "Full walkthrough" },
    ]);
    expect(card.locales?.["zh-CN"]?.videos).toEqual([
      {
        src: `${MEDIA}/assets/recordings/tour-zh-CN.mp4`,
        title: "30 秒看懂",
        poster: `${RAW}/assets/screenshots/tour-zh-CN.webp`,
      },
    ]);
  });

  it("derives `video` from the list when a hand-written catalog omits it", async () => {
    mockCatalog([{ ...baseEntry, videos: [{ src: "assets/recordings/tour.mp4" }] }]);
    const [card] = (await listTemplates()).templates;
    expect(card.video).toBe(`${MEDIA}/assets/recordings/tour.mp4`);
  });

  it("carries no `videos` key for a catalog that only has single clips", async () => {
    mockCatalog([{ ...baseEntry, video: "assets/recordings/gated.mp4" }]);
    const [card] = (await listTemplates()).templates;
    expect(card.video).toBe(`${MEDIA}/assets/recordings/gated.mp4`);
    expect(Object.hasOwn(card, "videos")).toBe(false);
  });

  it("drops malformed clips instead of failing the whole catalog", async () => {
    mockCatalog([
      {
        ...baseEntry,
        videos: [null, "bare.mp4", { title: "no src" }, { src: "assets/recordings/ok.mp4" }],
        locales: { "zh-CN": { videos: "assets/recordings/x.mp4" } },
      },
    ]);
    const [card] = (await listTemplates()).templates;
    expect(card.videos).toEqual([{ src: `${MEDIA}/assets/recordings/ok.mp4` }]);
    expect(card.locales).toBeUndefined();
  });
});

/**
 * Per-locale media resolves exactly like the defaults, and — because every
 * deployed catalog predates it — its absence or a malformed value must leave a
 * card byte-for-byte what it was.
 */
describe("listTemplates — localized media", () => {
  const RAW = "https://raw.githubusercontent.com/busabase/templates/main/templates/gated";
  const MEDIA = "https://media.githubusercontent.com/media/busabase/templates/main/templates/gated";

  it("resolves each locale's screenshots on the raw host and its clip on the media host", async () => {
    mockCatalog([
      {
        ...baseEntry,
        screenshots: ["assets/screenshots/cover.webp"],
        video: "assets/recordings/gated.mp4",
        locales: {
          "zh-CN": {
            screenshots: ["assets/screenshots/cover-zh-CN.webp"],
            video: "assets/recordings/gated-zh-CN.mp4",
          },
          ja: { video: "assets/recordings/gated-ja.mp4" },
        },
      },
    ]);
    const [card] = (await listTemplates()).templates;
    expect(card.screenshots).toEqual([`${RAW}/assets/screenshots/cover.webp`]);
    expect(card.video).toBe(`${MEDIA}/assets/recordings/gated.mp4`);
    expect(card.locales).toEqual({
      "zh-CN": {
        screenshots: [`${RAW}/assets/screenshots/cover-zh-CN.webp`],
        video: `${MEDIA}/assets/recordings/gated-zh-CN.mp4`,
      },
      ja: { video: `${MEDIA}/assets/recordings/gated-ja.mp4` },
    });
  });

  it("produces the same card as before for an old-shape catalog with no locales", async () => {
    mockCatalog([{ ...baseEntry, screenshots: ["assets/screenshots/cover.webp"] }]);
    const [card] = (await listTemplates()).templates;
    expect(Object.hasOwn(card, "locales")).toBe(false);
    expect(card).toEqual({
      id: "busabase/templates/templates/gated",
      name: "gated",
      description: "The gated desk.",
      category: "ops",
      tags: [],
      screenshots: [`${RAW}/assets/screenshots/cover.webp`],
      agentPrompts: [],
      stats: baseEntry.stats,
      install: {
        repoUrl: "https://github.com/busabase/templates/tree/main/templates/gated",
        intoFolder: "gated",
      },
      sourceUrl: "https://github.com/busabase/templates/tree/main/templates/gated",
    });
  });

  it("ignores a malformed locales value instead of failing the gallery", async () => {
    mockCatalog([
      { ...baseEntry, subdir: "templates/a", name: "a", locales: "zh-CN" },
      { ...baseEntry, subdir: "templates/b", name: "b", locales: ["cover-zh-CN.webp"] },
      {
        ...baseEntry,
        subdir: "templates/c",
        name: "c",
        locales: { "zh-CN": { screenshots: "cover-zh-CN.webp", video: 7 }, ja: null },
      },
    ]);
    const catalog = await listTemplates();
    expect(catalog.error).toBeUndefined();
    expect(catalog.templates).toHaveLength(3);
    for (const card of catalog.templates) {
      expect(Object.hasOwn(card, "locales")).toBe(false);
    }
  });
});

describe("listTemplates — unreachable GitHub fallback", () => {
  const RAW = "https://raw.githubusercontent.com/busabase/templates/main/templates.json";
  const MIRROR = "https://cdn.jsdelivr.net/gh/busabase/templates@main/templates.json";

  const entryWithMedia = {
    ...baseEntry,
    screenshots: ["assets/screenshots/cover.webp"],
    video: "assets/recordings/gated.mp4",
    locales: {
      "zh-CN": {
        screenshots: ["assets/screenshots/cover-zh-CN.webp"],
        video: "assets/recordings/gated-zh-CN.mp4",
      },
    },
  };

  const catalogResponse = () =>
    new Response(
      JSON.stringify({ repo: "busabase/templates", ref: "main", templates: [entryWithMedia] }),
      { status: 200 },
    );

  it("falls back to the jsDelivr GitHub mirror when raw GitHub cannot be reached", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        calls.push(url);
        if (url === RAW) throw new Error("connect timeout");
        return catalogResponse();
      }),
    );

    const catalog = await listTemplates();
    expect(calls).toEqual([RAW, MIRROR]);
    expect(catalog.error).toBeUndefined();
    const [card] = catalog.templates;
    expect(card?.screenshots).toEqual([
      "https://cdn.jsdelivr.net/gh/busabase/templates@main/templates/gated/assets/screenshots/cover.webp",
    ]);
    // jsDelivr serves the LFS pointer for a clip, so mirror transport omits clips.
    expect(card?.video).toBeUndefined();
    expect(card?.locales).toEqual({
      "zh-CN": {
        screenshots: [
          "https://cdn.jsdelivr.net/gh/busabase/templates@main/templates/gated/assets/screenshots/cover-zh-CN.webp",
        ],
      },
    });
    expect(card?.sourceUrl).toBe("https://github.com/busabase/templates/tree/main/templates/gated");
  });

  it("also falls back when raw GitHub returns an error status or invalid JSON", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        calls.push(url);
        if (url === RAW) return new Response("upstream unavailable", { status: 503 });
        return catalogResponse();
      }),
    );

    const catalog = await listTemplates();
    expect(calls).toEqual([RAW, MIRROR]);
    expect(catalog.error).toBeUndefined();
    expect(catalog.templates).toHaveLength(1);
  });

  it("prefers the mirror first when configured for a mainland deployment", async () => {
    vi.stubEnv("BUSABASE_TEMPLATE_CATALOG_PREFER_MIRROR", "1");
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        calls.push(String(input));
        return catalogResponse();
      }),
    );

    const catalog = await listTemplates();
    expect(calls).toEqual([MIRROR]);
    expect(catalog.error).toBeUndefined();
  });

  it("derives the mirror from an operator-set raw GitHub catalog URL", async () => {
    vi.stubEnv(
      "BUSABASE_TEMPLATE_CATALOG_URL",
      "https://raw.githubusercontent.com/vikabase/templates/main/templates.json",
    );
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        calls.push(url);
        if (url.startsWith("https://raw.githubusercontent.com/")) {
          throw new Error("blocked");
        }
        return new Response(
          JSON.stringify({ repo: "vikabase/templates", ref: "main", templates: [baseEntry] }),
          { status: 200 },
        );
      }),
    );

    const catalog = await listTemplates();
    expect(calls).toEqual([
      "https://raw.githubusercontent.com/vikabase/templates/main/templates.json",
      "https://cdn.jsdelivr.net/gh/vikabase/templates@main/templates.json",
    ]);
    expect(catalog.error).toBeUndefined();
    expect(catalog.repo).toBe("vikabase/templates");
  });

  it("reports every attempted catalog URL when all sources fail", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("blocked");
      }),
    );

    const catalog = await listTemplates();
    expect(catalog.templates).toEqual([]);
    expect(catalog.error).toContain(`at ${RAW}`);
    expect(catalog.error).toContain(`at ${MIRROR}`);
  });

  it("resolves assets against a self-hosted catalog mirror root", async () => {
    vi.stubEnv(
      "BUSABASE_TEMPLATE_CATALOG_URL",
      "https://static.vikabase.cn/templates/templates.json",
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              repo: "vikabase/templates",
              ref: "main",
              templates: [
                {
                  ...entryWithMedia,
                  screenshots: ["assets/screenshots/cover.webp"],
                  video: "assets/recordings/gated.mp4",
                },
              ],
            }),
            { status: 200 },
          ),
      ),
    );

    const catalog = await listTemplates();
    const [card] = catalog.templates;
    expect(card?.screenshots).toEqual([
      "https://static.vikabase.cn/templates/templates/gated/assets/screenshots/cover.webp",
    ]);
    expect(card?.video).toBe(
      "https://static.vikabase.cn/templates/templates/gated/assets/recordings/gated.mp4",
    );
  });
});
