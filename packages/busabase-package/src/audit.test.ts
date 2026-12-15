/**
 * Each case starts from one valid package and breaks exactly one thing, so every
 * rule is shown to fire rather than merely shown not to crash.
 *
 * The other half matters just as much: `auditPackage` and `auditSkill` must stay
 * silent on things `validateTemplate` already owns. Duplicating a rule across the two
 * would mean one of them eventually disagrees with the other.
 */
import { TEMPLATE_VIDEO_LIMIT } from "busabase-contract/domains/package/template";
import { describe, expect, it } from "vitest";

import { auditPackage, auditSkill } from "./audit";
import { type PackageFiles, readPackageTree } from "./layout-read";

const NAME = "fixture-desk";

const SKILL_MD = `---
name: ${NAME}
description: "A fixture: does nothing, correctly."
metadata:
  busabase:
    template: true
    resources:
      - reviews
---

# Fixture Desk

Read \`references/taxonomy.md\` before classifying anything.
`;

const MANIFEST = {
  format: "busabase-package@1",
  name: NAME,
  description: "A fixture.",
  version: "1.0.0",
  template: {
    category: "ops",
    screenshots: ["assets/screenshots/overview.webp"],
    agentPrompts: ["Show me what is waiting for review."],
  },
};

const BASE = {
  name: "Reviews",
  description: "Review items",
  position: 0,
  // A publishable package tells the user what THIS app is for, per node — see
  // the `template/node-without-prompts` case below.
  agentPrompts: [
    {
      key: "triage",
      label: "Triage today's review queue",
      body: "Read the `fixture-desk` skill in this folder, then triage {target}.",
    },
  ],
  fields: [],
  views: [],
};

const files = (overrides: Record<string, string | null> = {}): PackageFiles => {
  const base: Record<string, string> = {
    "SKILL.md": SKILL_MD,
    "references/taxonomy.md": "# Taxonomy\n",
    // A publishable package gives its Skill node an overview page — see the
    // `template/skill-without-readme` case below.
    "README.html": "<!doctype html><title>Fixture Desk</title><h1>Fixture Desk</h1>",
    "busabase.json": JSON.stringify(MANIFEST),
    "assets/screenshots/overview.webp": "not really a webp",
    "content/_folder.json": JSON.stringify({ name: "Fixture Desk" }),
    "content/reviews/base.json": JSON.stringify(BASE),
    "content/reviews/records.ndjson": `${JSON.stringify({ key: "r1", fields: { name: "Hi" } })}\n`,
  };
  const map: PackageFiles = new Map();
  for (const [path, contents] of Object.entries({ ...base, ...overrides })) {
    if (contents === null) continue;
    map.set(path, Buffer.from(contents));
  }
  return map;
};

const audit = (
  overrides: Record<string, string | null> = {},
  options: { directoryName?: string } = { directoryName: NAME },
) => {
  const map = files(overrides);
  const tree = readPackageTree(map);
  return [...auditPackage(tree, map, options), ...auditSkill(map, options)];
};

const rules = (findings: ReturnType<typeof audit>, severity: "error" | "warning" = "error") =>
  findings.filter((finding) => finding.severity === severity).map((finding) => finding.rule);

describe("a package fit to publish", () => {
  it("reports no errors", () => {
    expect(rules(audit())).toEqual([]);
  });

  it("reports no warnings either, so warnings stay meaningful", () => {
    expect(rules(audit(), "warning")).toEqual([]);
  });

  it("skips the identity rule when the directory name was not supplied", () => {
    expect(rules(audit({}, {}))).toEqual([]);
  });
});

describe("identity and the catalog card", () => {
  it("catches a directory name that drifted from the manifest", () => {
    expect(rules(audit({}, { directoryName: "renamed" }))).toContain("package/identity");
  });

  /**
   * Deliberately an audit rule and not a `validateTemplate` hard condition: promoting
   * it would stop a template installing over a missing image.
   */
  it("catches a declared screenshot that is not in the package", () => {
    expect(rules(audit({ "assets/screenshots/overview.webp": null }))).toContain(
      "package/screenshot-missing",
    );
  });

  it("catches a declared demo clip that is not in the package", () => {
    const withVideo = {
      ...MANIFEST,
      template: { ...MANIFEST.template, video: "assets/recordings/fixture.mp4" },
    };
    expect(rules(audit({ "busabase.json": JSON.stringify(withVideo) }))).toContain(
      "package/video-missing",
    );
  });

  it("accepts a declared demo clip that ships with the package", () => {
    const withVideo = {
      ...MANIFEST,
      template: { ...MANIFEST.template, video: "assets/recordings/fixture.mp4" },
    };
    expect(
      rules(
        audit({
          "busabase.json": JSON.stringify(withVideo),
          "assets/recordings/fixture.mp4": "not really an mp4",
        }),
      ),
    ).not.toContain("package/video-missing");
  });
});

describe("localized gallery media", () => {
  const withLocales = (template: Record<string, unknown>) =>
    JSON.stringify({ ...MANIFEST, template: { ...MANIFEST.template, ...template } });

  const ZH_CN = {
    locales: {
      "zh-CN": {
        screenshots: ["assets/screenshots/overview-zh-CN.webp"],
        video: "assets/recordings/fixture-zh-CN.mp4",
      },
    },
  };

  it("is silent when every localized file ships with the package", () => {
    const findings = audit({
      "busabase.json": withLocales(ZH_CN),
      "assets/screenshots/overview-zh-CN.webp": "not really a webp",
      "assets/recordings/fixture-zh-CN.mp4": "not really an mp4",
    });
    expect(rules(findings)).toEqual([]);
    expect(rules(findings, "warning")).toEqual([]);
  });

  it("catches a localized screenshot and clip that are not in the package", () => {
    const findings = audit({ "busabase.json": withLocales(ZH_CN) });
    const missing = findings.filter((finding) => finding.severity === "error");
    expect(missing.map((finding) => finding.rule)).toEqual([
      "package/screenshot-missing",
      "package/video-missing",
    ]);
    // Same rule ids as the defaults, but the message names where it was declared.
    expect(missing[0].message).toContain("template.locales.zh-CN.screenshots");
    expect(missing[1].message).toContain("template.locales.zh-CN.video");
  });

  it("warns about a locale key Busabase never serves, without failing the package", () => {
    const findings = audit({
      "busabase.json": withLocales({ locales: { zh: { video: "assets/recordings/fixture.mp4" } } }),
      "assets/recordings/fixture.mp4": "not really an mp4",
    });
    expect(rules(findings)).toEqual([]);
    expect(rules(findings, "warning")).toEqual(["package/locale-unknown"]);
  });

  it("warns about locales.en, which would drift from the English defaults", () => {
    const findings = audit({
      "busabase.json": withLocales({
        locales: { en: { screenshots: ["assets/screenshots/overview.webp"] } },
      }),
    });
    expect(rules(findings, "warning")).toEqual(["package/locale-default-language"]);
  });

  it("warns when a file named for one locale sits in the default list", () => {
    const findings = audit({
      "busabase.json": withLocales({
        screenshots: ["assets/screenshots/overview.webp", "assets/screenshots/overview-zh-CN.webp"],
        video: "assets/recordings/fixture-ja.mp4",
      }),
      "assets/screenshots/overview-zh-CN.webp": "not really a webp",
      "assets/recordings/fixture-ja.mp4": "not really an mp4",
    });
    expect(rules(findings)).toEqual([]);
    const warnings = findings.filter((finding) => finding.severity === "warning");
    expect(warnings.map((finding) => finding.rule)).toEqual([
      "package/localized-default-media",
      "package/localized-default-media",
    ]);
    expect(warnings[0].message).toContain("template.locales.zh-CN.screenshots");
    expect(warnings[1].message).toContain("template.locales.ja.video");
  });

  it("does not mistake an English-marked or unmarked default for a localized one", () => {
    const findings = audit({
      "busabase.json": withLocales({
        screenshots: ["assets/screenshots/overview.webp", "assets/screenshots/cover-en.webp"],
      }),
      "assets/screenshots/cover-en.webp": "not really a webp",
    });
    expect(rules(findings, "warning")).toEqual([]);
  });
});

describe("several demo clips", () => {
  const withTemplate = (template: Record<string, unknown>) =>
    JSON.stringify({ ...MANIFEST, template: { ...MANIFEST.template, ...template } });
  const clip = (name: string, title?: string) => ({
    src: `assets/recordings/${name}.mp4`,
    ...(title ? { title } : {}),
  });
  const files = (...names: string[]) =>
    Object.fromEntries(names.map((name) => [`assets/recordings/${name}.mp4`, "not really an mp4"]));

  it("is silent for two titled clips that ship with the package", () => {
    const findings = audit({
      "busabase.json": withTemplate({
        videos: [clip("tour", "30-second tour"), clip("full", "Full")],
      }),
      ...files("tour", "full"),
    });
    expect(rules(findings)).toEqual([]);
    expect(rules(findings, "warning")).toEqual([]);
  });

  it("names the list index of a clip that is not in the package", () => {
    const findings = audit({
      "busabase.json": withTemplate({ videos: [clip("tour", "Tour"), clip("full", "Full")] }),
      ...files("tour"),
    });
    const missing = findings.filter((finding) => finding.rule === "package/video-missing");
    expect(missing).toHaveLength(1);
    expect(missing[0].message).toContain("template.videos[1]");
  });

  it("fails a list longer than the Template Center shows", () => {
    const names = Array.from({ length: TEMPLATE_VIDEO_LIMIT + 1 }, (_, i) => `v${i}`);
    const findings = audit({
      "busabase.json": withTemplate({ videos: names.map((name) => clip(name, name)) }),
      ...files(...names),
    });
    expect(rules(findings)).toEqual(["package/videos-over-limit"]);
  });

  it("checks the declared video poster in default and localized lists", () => {
    const poster = "assets/screenshots/tour-poster.jpg";
    const tour = { ...clip("tour", "Tour"), poster };
    const missing = "assets/screenshots/tour-ja-poster.jpg";
    const findings = audit({
      "busabase.json": withTemplate({
        videos: [tour],
        locales: { ja: { videos: [{ ...tour, poster: missing }] } },
      }),
      ...files("tour"),
      [poster]: "poster fixture",
    });
    const missingPosters = findings.filter(
      (finding) => finding.rule === "package/video-poster-missing",
    );
    expect(missingPosters).toHaveLength(1);
    expect(missingPosters[0].message).toContain("template.locales.ja.videos[0].poster");
  });

  it("warns when several play buttons lack distinct titles", () => {
    const findings = audit({
      "busabase.json": withTemplate({ videos: [clip("tour", "Tour"), clip("full")] }),
      ...files("tour", "full"),
    });
    expect(rules(findings)).toEqual([]);
    expect(rules(findings, "warning")).toEqual(["package/video-untitled"]);
  });

  it("does not ask a lone clip for a title", () => {
    const findings = audit({
      "busabase.json": withTemplate({ videos: [clip("tour")] }),
      ...files("tour"),
    });
    expect(rules(findings, "warning")).toEqual([]);
  });

  it("warns when `video` disagrees with the first clip, and stays quiet when it matches", () => {
    const disagree = audit({
      "busabase.json": withTemplate({
        video: "assets/recordings/old.mp4",
        videos: [clip("tour", "Tour")],
      }),
      ...files("tour", "old"),
    });
    expect(rules(disagree, "warning")).toEqual(["package/video-shadowed"]);

    const agree = audit({
      "busabase.json": withTemplate({
        video: "assets/recordings/tour.mp4",
        videos: [clip("tour", "Tour")],
      }),
      ...files("tour"),
    });
    expect(rules(agree, "warning")).toEqual([]);
  });

  it("applies the same rules to a locale's own list", () => {
    const findings = audit({
      "busabase.json": withTemplate({
        locales: { "zh-CN": { videos: [clip("tour-zh-CN", "30 秒看懂"), clip("full-zh-CN")] } },
      }),
      ...files("tour-zh-CN"),
    });
    const missing = findings.filter((finding) => finding.rule === "package/video-missing");
    expect(missing).toHaveLength(1);
    expect(missing[0].message).toContain("template.locales.zh-CN.videos[1]");
    expect(rules(findings, "warning")).toEqual(["package/video-untitled"]);
  });

  it("warns when a clip named for one locale sits in the default list", () => {
    const findings = audit({
      "busabase.json": withTemplate({ videos: [clip("tour-zh-CN", "Tour"), clip("full", "Full")] }),
      ...files("tour-zh-CN", "full"),
    });
    const warnings = findings.filter((finding) => finding.severity === "warning");
    expect(warnings.map((finding) => finding.rule)).toEqual(["package/localized-default-media"]);
    expect(warnings[0].message).toContain("template.locales.zh-CN.videos");
  });
});

describe("what must never be published", () => {
  it("catches a committed .env", () => {
    expect(rules(audit({ "content/reviews/.env": "KEY=live" }))).toContain("package/dotenv");
  });

  it("allows a .env.example", () => {
    expect(rules(audit({ ".env.example": "KEY=" }))).not.toContain("package/dotenv");
  });

  it("catches key material", () => {
    expect(rules(audit({ "server.pem": "-----BEGIN" }))).toContain("package/key-material");
  });

  it("catches a materialized workspace id", () => {
    const contents = JSON.stringify({ ...MANIFEST, description: "node nodmf3k29ax7b2q1z9" });
    expect(rules(audit({ "busabase.json": contents }))).toContain("package/workspace-ids");
  });

  it("does not mistake an ordinary word for an id", () => {
    const contents = JSON.stringify({
      ...MANIFEST,
      description: "recommendations and comparisons",
    });
    expect(rules(audit({ "busabase.json": contents }))).not.toContain("package/workspace-ids");
  });

  /**
   * A file that asserts a string is absent necessarily contains it. Scanning those
   * turns a correctly-guarded package into a failure.
   */
  it("does not scan a check script for what it forbids", () => {
    const check = 'if (/nodmf3k29ax7b2q1z9/.test(source)) throw new Error("id leaked");\n';
    expect(rules(audit({ "scripts/check.mjs": check }))).not.toContain("package/workspace-ids");
  });

  it("warns about committed build output", () => {
    expect(rules(audit({ "content/reviews/dist/bundle.js": "x" }), "warning")).toContain(
      "package/build-output",
    );
  });
});

describe("the manual an agent acts on", () => {
  it("catches an unfinished export draft", () => {
    const skill = SKILL_MD.replace("# Fixture Desk", "# Fixture Desk\n\nTODO: describe the job.");
    expect(rules(audit({ "SKILL.md": skill }))).toContain("skill/todo");
  });

  it("catches an empty description, which is a Skill that never gets picked", () => {
    const skill = SKILL_MD.replace(
      'description: "A fixture: does nothing, correctly."',
      'description: ""',
    );
    expect(rules(audit({ "SKILL.md": skill }))).toContain("skill/description");
  });

  it("warns about a reference the package does not ship", () => {
    expect(rules(audit({ "references/taxonomy.md": null }), "warning")).toContain(
      "skill/missing-reference",
    );
  });

  it("reports nothing for a plain package with no manual", () => {
    const map = files({ "SKILL.md": null, "references/taxonomy.md": null });
    expect(auditSkill(map)).toEqual([]);
  });
});

describe('installs, then leaves the user asking "now what?"', () => {
  it("warns when the package ships no manual to install beside its resources", () => {
    expect(rules(audit({ "SKILL.md": null, "references/taxonomy.md": null }), "warning")).toContain(
      "template/no-skill-node",
    );
  });

  it("warns about nodes with no scenario prompts, and names them", () => {
    const { agentPrompts: _drop, ...noPrompts } = BASE;
    const warnings = audit({ "content/reviews/base.json": JSON.stringify(noPrompts) }).filter(
      (finding) => finding.rule === "template/node-without-prompts",
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toContain("reviews");
  });

  it("does not count folders — a container has nothing to ask an agent for", () => {
    const map = files({
      "content/reviews/base.json": null,
      "content/reviews/records.ndjson": null,
      "content/notes/_folder.json": JSON.stringify({ name: "Notes" }),
    });
    const tree = readPackageTree(map);
    expect(
      auditPackage(tree, map, { directoryName: NAME }).map((finding) => finding.rule),
    ).not.toContain("template/node-without-prompts");
  });

  it("warns when the root skill ships no README.html overview page", () => {
    const findings = audit({ "README.html": null });
    const warnings = findings.filter((finding) => finding.rule === "template/skill-without-readme");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.severity).toBe("warning");
    expect(warnings[0]?.message).toContain("busabase-cli guide skill-readme");
  });

  it("does not take the repository README.md for the overview page", () => {
    const rules = audit({ "README.html": null, "README.md": "# Fixture Desk\n" }).map(
      (finding) => finding.rule,
    );
    expect(rules).toContain("template/skill-without-readme");
  });

  it("does not ask a package with no skill for a skill README", () => {
    const rules = audit({
      "SKILL.md": null,
      "references/taxonomy.md": null,
      "README.html": null,
    }).map((finding) => finding.rule);
    expect(rules).not.toContain("template/skill-without-readme");
  });

  it("stays a warning — nothing here stops a package installing", () => {
    const { agentPrompts: _drop, ...noPrompts } = BASE;
    const findings = audit({
      "SKILL.md": null,
      "references/taxonomy.md": null,
      "content/reviews/base.json": JSON.stringify(noPrompts),
    });
    expect(findings.filter((finding) => finding.severity === "error")).toEqual([]);
  });
});

/**
 * The split these two functions exist to preserve. `validateTemplate` classifies —
 * its verdict changes what install does, so four consumers must agree on it. The
 * audit advises. A rule living in both eventually means the two disagree.
 */
describe("no overlap with validateTemplate", () => {
  it("leaves a resource the manual invented to validateTemplate", () => {
    const skill = SKILL_MD.replace("- reviews", "- invoices");
    const reported = rules(audit({ "SKILL.md": skill }));
    expect(reported).not.toContain("resources/declared-missing");
    expect(reported).toEqual([]);
  });

  it("leaves name agreement between manifest and manual to validateTemplate", () => {
    const skill = SKILL_MD.replace(`name: ${NAME}`, "name: something-else");
    // The directory still matches the manifest, so the audit's own identity rule is silent.
    expect(rules(audit({ "SKILL.md": skill }))).toEqual([]);
  });
});
