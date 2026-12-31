// Capture README screenshots from the live demo dashboard.
// Usage: pnpm --filter busabase dev (port 15419) running, then `node scripts/capture-readme-screenshots.mjs`
// Other locales: `CAPTURE_LANG=zh-CN node scripts/capture-readme-screenshots.mjs`, then
// `node scripts/generate-window-frames.mjs` to frame them. `CAPTURE_ONLY=key1,key2`
// limits the scenario pass to those scenario keys, `CAPTURE_KINDS=inbox,review` to
// those pages of them. `CAPTURE_SHOTS=busabase-inbox-review.png` takes only those of
// the single pictures, and none when it is empty.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import sharp from "sharp";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "..", "public", "assets", "readme");
// Main grid shots are captured raw here, then wrapped in macOS-window chrome by
// generate-window-frames.mjs (which writes the framed PNGs back into OUT under
// the same filename). Run that script after capturing.
const RAW_OUT = path.join(OUT, "desktop-raw");
const BASE = process.env.BUSABASE_URL || "http://localhost:15419";

// Locale to capture. "en" (default) writes to scenarios/; any other locale
// appends &lang=<LANG> to the demo URLs and writes to scenarios/<LANG>/.
const LANG = process.env.CAPTURE_LANG || "en";
const langParam = LANG === "en" ? "" : `&lang=${LANG}`;

// Scenario shots capture raw into scenarios-raw/ (scenarios-raw/<LANG>/ for other
// locales), then get wrapped in macOS-window chrome by generate-window-frames.mjs,
// which writes them to scenarios/ (scenarios/<LANG>/). Every locale gets the same
// frame, so the homepage carousel looks the same in every language.
const SCENARIO_OUT =
  LANG === "en" ? path.join(OUT, "scenarios-raw") : path.join(OUT, "scenarios-raw", LANG);

const scenarioShots = [
  {
    key: "field-types",
    demo: "field-types",
    base: "field-type-lab",
    cr: "crq_seed_field_type_lab_update",
    record: "rec_seed_field_type_lab",
    cells: [
      {
        kind: "base",
        label: "Field Type Lab",
        waitFor: "text=Field Type Lab",
      },
      {
        kind: "inbox",
        label: "Field type review",
        waitFor: "text=For review",
      },
      {
        kind: "review",
        label: "All-field diff",
        waitFor: "text=field-type-agent",
      },
      {
        kind: "record",
        label: "All-field record",
        waitFor: "text=All field types coverage",
      },
    ],
  },
  {
    key: "canonical",
    demo: "canonical",
    base: "blog",
    cr: "crq_seed_blog_update",
    record: "rec_seed_blog_approval",
    cells: [
      {
        kind: "base",
        label: "Canonical records",
        waitFor: "text=Markdown posts published",
      },
      {
        kind: "inbox",
        label: "Proposal queue",
        waitFor: "text=For review",
      },
      {
        kind: "review",
        label: "Review diff",
        waitFor: "text=analysis-agent",
      },
      {
        kind: "record",
        label: "Lineage trail",
        waitFor: "text=Review history",
      },
    ],
  },
  {
    key: "blog-cms",
    demo: "blog",
    base: "blog",
    cr: "crq_seed_blog_update",
    record: "rec_seed_blog_approval",
    cells: [
      {
        kind: "base",
        label: "Blog base",
        waitFor: "text=Markdown posts published",
      },
      {
        kind: "inbox",
        label: "Draft proposal",
        waitFor: "text=For review",
      },
      {
        kind: "review",
        label: "Editorial review",
        waitFor: "text=ai-research-agent",
      },
      {
        kind: "record",
        label: "Published record",
        waitFor: "text=Review history",
      },
    ],
  },
  {
    key: "training-datasets",
    demo: "dataset",
    base: "qa-training-dataset",
    cr: "crq_seed_training_quality_score",
    record: "rec_seed_training_refusal_eval",
    cells: [
      {
        kind: "base",
        label: "Dataset base",
        waitFor: "text=QA Training Dataset",
      },
      {
        kind: "inbox",
        label: "Agent labels",
        waitFor: "text=For review",
      },
      {
        kind: "review",
        label: "Quality review",
        waitFor: "text=eval-curation-agent",
      },
      {
        kind: "record",
        label: "Review history",
        waitFor: "text=Review history",
      },
    ],
  },
  {
    key: "multimodal-review",
    demo: "media",
    base: "media-assets",
    cr: "crq_seed_media_metadata",
    record: "rec_seed_media_clip_review",
    cells: [
      {
        kind: "base",
        label: "Media base",
        waitFor: "text=Media Assets",
      },
      {
        kind: "inbox",
        label: "Metadata proposal",
        waitFor: "text=For review",
      },
      {
        kind: "review",
        label: "Safety review",
        waitFor: "text=media-metadata-agent",
      },
      {
        kind: "record",
        label: "Approved asset",
        waitFor: "text=Review history",
      },
    ],
  },
  {
    key: "personal-knowledge",
    demo: "knowledge",
    base: "private-knowledge",
    cr: "crq_seed_private_knowledge_enrich",
    record: "rec_seed_private_knowledge_note",
    cells: [
      {
        kind: "base",
        label: "Private knowledge",
        waitFor: "text=Private Knowledge",
      },
      {
        kind: "inbox",
        label: "Local agent proposal",
        waitFor: "text=For review",
      },
      {
        kind: "review",
        label: "Human review",
        waitFor: "text=local-research-agent",
      },
      {
        kind: "record",
        label: "Local audit",
        waitFor: "text=Review history",
      },
    ],
  },
  {
    key: "operations-erp",
    demo: "operations",
    base: "ops-tasks",
    cr: "crq_seed_ops_status_reconcile",
    record: "rec_seed_ops_vendor_onboarding",
    cells: [
      {
        kind: "base",
        label: "Operations base",
        waitFor: "text=Ops Tasks",
      },
      {
        kind: "inbox",
        label: "Status proposal",
        waitFor: "text=For review",
      },
      {
        kind: "review",
        label: "Manager review",
        waitFor: "text=ops-reconcile-agent",
      },
      {
        kind: "record",
        label: "Trusted operations",
        waitFor: "text=Review history",
      },
    ],
  },
  {
    key: "routine-work",
    demo: "routine",
    base: "routine-work-log",
    cr: "crq_seed_routine_support_qa",
    record: "rec_seed_routine_support_qa",
    cells: [
      {
        kind: "base",
        label: "Routine task log",
        waitFor: "text=Routine Work Log",
      },
      {
        kind: "inbox",
        label: "Agent work result",
        waitFor: "text=For review",
      },
      {
        kind: "review",
        label: "Reviewer decision",
        waitFor: "text=support-qa-agent",
      },
      {
        kind: "record",
        label: "Trusted log",
        waitFor: "text=Review history",
      },
    ],
  },
  {
    key: "crm-hygiene",
    demo: "crm",
    base: "companies",
    cr: "crq_seed_crm_company_enrich",
    record: "rec_seed_crm_company_acme",
    cells: [
      {
        kind: "base",
        label: "CRM records",
        waitFor: "text=Companies",
      },
      {
        kind: "inbox",
        label: "Hygiene proposal",
        waitFor: "text=For review",
      },
      {
        kind: "review",
        label: "Data steward review",
        waitFor: "text=crm-hygiene-agent",
      },
      {
        kind: "record",
        label: "Clean CRM record",
        waitFor: "text=Review history",
      },
    ],
  },
  {
    key: "finance-review",
    demo: "finance",
    base: "invoices",
    cr: "crq_seed_invoice_three_way_match",
    record: "rec_seed_invoice_globex_cloud",
    cells: [
      {
        kind: "base",
        label: "Finance records",
        waitFor: "text=Invoices",
      },
      {
        kind: "inbox",
        label: "Match proposal",
        waitFor: "text=For review",
      },
      {
        kind: "review",
        label: "Finance review",
        waitFor: "text=ap-reconcile-agent",
      },
      {
        kind: "record",
        label: "Reconciliation trail",
        waitFor: "text=Review history",
      },
    ],
  },
  {
    key: "compliance-checklists",
    demo: "compliance",
    base: "compliance-checklists",
    cr: "crq_seed_compliance_evidence",
    record: "rec_seed_compliance_access_review",
    cells: [
      {
        kind: "base",
        label: "Checklist base",
        waitFor: "text=Compliance Checklists",
      },
      {
        kind: "inbox",
        label: "Evidence proposal",
        waitFor: "text=For review",
      },
      {
        kind: "review",
        label: "Evidence review",
        waitFor: "text=compliance-evidence-agent",
      },
      {
        kind: "record",
        label: "Audit events",
        waitFor: "text=Review history",
      },
    ],
  },
  {
    key: "market-research",
    demo: "research",
    base: "market-research",
    cr: "crq_seed_research_signal",
    record: "rec_seed_research_competitor_pricing",
    cells: [
      {
        kind: "base",
        label: "Research feed",
        waitFor: "text=Market Research",
      },
      {
        kind: "inbox",
        label: "Finding proposal",
        waitFor: "text=For review",
      },
      {
        kind: "review",
        label: "Analyst review",
        waitFor: "text=market-intel-agent",
      },
      {
        kind: "record",
        label: "Approved insight",
        waitFor: "text=Review history",
      },
    ],
  },
  {
    key: "content-factory",
    demo: "content",
    base: "content-pipeline",
    cr: "crq_seed_content_brief_update",
    record: "rec_seed_content_launch_brief",
    cells: [
      {
        kind: "base",
        label: "Content pipeline",
        waitFor: "text=Content Pipeline",
      },
      {
        kind: "inbox",
        label: "Creative proposal",
        waitFor: "text=For review",
      },
      {
        kind: "review",
        label: "Editor review",
        waitFor: "text=content-ops-agent",
      },
      {
        kind: "record",
        label: "Publish-ready record",
        waitFor: "text=Review history",
      },
    ],
  },
  {
    key: "dataset-labeling",
    demo: "labeling",
    base: "labeling-queue",
    cr: "crq_seed_labeling_correction",
    record: "rec_seed_labeling_clip_scene",
    cells: [
      {
        kind: "base",
        label: "Labeling queue",
        waitFor: "text=Labeling Queue",
      },
      {
        kind: "inbox",
        label: "Pre-label proposal",
        waitFor: "text=For review",
      },
      {
        kind: "review",
        label: "Human correction",
        waitFor: "text=labeling-agent",
      },
      {
        kind: "record",
        label: "Approved labels",
        waitFor: "text=Review history",
      },
    ],
  },
  {
    key: "seo-pages",
    demo: "seo-pages",
    base: "pages",
    cr: "crq_seed_seo_page_draft",
    record: "rec_seed_seo_vs_notion",
    cells: [
      {
        kind: "base",
        label: "Pages base",
        waitFor: "text=Pages",
      },
      {
        kind: "inbox",
        label: "Draft page proposal",
        waitFor: "text=For review",
      },
      {
        kind: "review",
        label: "HTML diff review",
        waitFor: "text=seo-agent",
      },
      {
        kind: "record",
        label: "Live landing page",
        waitFor: "text=Busabase vs Notion",
      },
    ],
  },
  {
    key: "config-mgmt",
    demo: "config-mgmt",
    base: "services",
    cr: "crq_seed_config_rate_limit",
    record: "rec_seed_config_api_gateway",
    cells: [
      {
        kind: "base",
        label: "Services base",
        waitFor: "text=Services",
      },
      {
        kind: "inbox",
        label: "Rate limit proposal",
        waitFor: "text=For review",
      },
      {
        kind: "review",
        label: "YAML diff review",
        waitFor: "text=config-agent",
      },
      {
        kind: "record",
        label: "api-gateway record",
        waitFor: "text=api-gateway",
      },
    ],
  },
];

const routeForScenarioShot = (scenario, kind) => {
  const suffix = `?demo=${scenario.demo}${langParam}`;
  if (kind === "base") {
    return `${BASE}/dashboard/local/base/${scenario.base}${suffix}`;
  }
  if (kind === "inbox") {
    return `${BASE}/dashboard/local/change-requests${suffix}&changeList=review`;
  }
  if (kind === "review") {
    return `${BASE}/dashboard/local/inbox/${scenario.cr}${suffix}`;
  }
  return `${BASE}/dashboard/local/base/${scenario.base}/${scenario.record}${suffix}`;
};

// Each shot loads a FULL url with ?demo so the proxy keeps demo mode on
// (client-side wouter navigation would drop the query and end the demo).
// Top-level shots are English-only; the homepage uses scenarios/<lang>/ for i18n.
const shots = [
  {
    // The workspace itself: review queue, recently visited knowledge, and the
    // shared activity stream agents and humans leave behind.
    file: "busabase-workspace-home.png",
    url: `${BASE}/dashboard/local?demo=1`,
    waitFor: "text=Recently visited",
  },
  {
    file: "busabase-inbox-review.png",
    url: `${BASE}/dashboard/local/change-requests?changeList=review&demo=1`,
    waitFor: "text=For review",
  },
  {
    file: "busabase-agent-output-preview.png",
    url: `${BASE}/dashboard/local/inbox/crq_seed_blog_update?demo=1`,
    waitFor: "text=What will change",
  },
  {
    file: "busabase-record-detail-audit.png",
    url: `${BASE}/dashboard/local/base/blog/rec_seed_blog_approval?demo=1`,
    waitFor: "text=AI agents are moving from demos into operator workflows",
  },
  {
    file: "busabase-base-table.png",
    url: `${BASE}/dashboard/local/base/blog?demo=1`,
    waitFor: "text=Markdown posts published",
  },
  {
    // Rich base with image thumbnails — labeling queue shows asset column
    file: "busabase-base-records.png",
    url: `${BASE}/dashboard/local/base/labeling-queue?demo=labeling`,
    waitFor: "text=Labeling Queue",
  },
  {
    file: "busabase-graph-view.png",
    url: `${BASE}/dashboard/local/graph?demo=1`,
    waitFor: "text=Graph View",
  },
  {
    // Long-form Doc node — versioned Markdown edited through review
    file: "busabase-doc-detail.png",
    url: `${BASE}/dashboard/local/doc/agent-operating-guide?demo=1`,
    waitFor: "text=How agents work here",
  },
  {
    // First-class File node — backed by the Asset library
    file: "busabase-file-detail.png",
    url: `${BASE}/dashboard/local/file/product-brief?demo=1`,
    waitFor: "text=Open file",
  },
  {
    // A reusable agent capability stored alongside the data and docs it uses.
    file: "busabase-skill-detail.png",
    url: `${BASE}/dashboard/local/skill/ai-research-editor?demo=1`,
    waitFor: "text=AI Research Editor",
  },
  {
    // Workspace-native apps built on the same Bases, files, and review flow.
    file: "busabase-apps-gallery.png",
    url: `${BASE}/dashboard/local/apps?demo=1`,
    waitFor: "text=AirApps in this space",
  },
  {
    // Free-form visual context that agents can read and update as a node.
    file: "busabase-whiteboard.png",
    url: `${BASE}/dashboard/local/whiteboard/product-launch-whiteboard?demo=1`,
    waitFor: "text=Product Launch Whiteboard",
  },
  {
    // An executable workflow stored next to its data, docs, and review history.
    file: "busabase-workflow.png",
    url: `${BASE}/dashboard/local/workflow/lead-intake-workflow?demo=1`,
    waitFor: "text=Lead Intake Workflow",
  },
  {
    // Deduped global asset library (DAM) — illustrates Attachments & Assets
    file: "busabase-assets.png",
    url: `${BASE}/dashboard/local/assets?demo=1`,
    waitFor: "text=Assets",
  },
  {
    // Workspace activity feed — illustrates Events / audit history
    file: "busabase-activity.png",
    url: `${BASE}/dashboard/local/activity?demo=1`,
    waitFor: "text=Workspace activity",
  },
];

// The "Agent Integration" dialog (sidebar footer → "Agent Skills") is a modal,
// not a route. It carries three tabs we screenshot for the Developers / AI docs:
// Agent Skills (SKILL.md prompt), MCP (HTTP/SSE endpoints), OpenAPI (spec + docs).
const dialogShots = [
  { tab: "Agent Skills", file: "busabase-agent-skills.png" },
  { tab: "MCP", file: "busabase-mcp.png" },
  { tab: "OpenAPI", file: "busabase-openapi.png" },
];

await fs.promises.mkdir(SCENARIO_OUT, { recursive: true });
await fs.promises.mkdir(RAW_OUT, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 1,
});
const page = await ctx.newPage();

const gotoShot = async (url) => {
  // The dashboard keeps live subscription requests open, so waiting for
  // "load"/"domcontentloaded"/"networkidle" can hang even when the UI is
  // ready to capture. The stable page content is guarded by waitForSelector.
  await page.goto(url, { waitUntil: "commit", timeout: 60000 });
};

// Wait until the page has actually loaded its data: no skeleton rows left, and
// the visible text has stopped changing. Non-English captures used to wait for
// "main" only, which exists from the very first skeleton frame, so every
// zh-CN scenario shot caught an empty table or a still-loading inbox.
const waitForSettled = async () => {
  try {
    await page.waitForFunction(
      () => document.querySelectorAll(".animate-pulse, [aria-busy='true']").length === 0,
      undefined,
      { timeout: 30000 },
    );
  } catch {
    console.warn("! skeletons still visible after 30s");
  }
  let last = "";
  for (let i = 0; i < 20; i++) {
    const text = await page.evaluate(() => document.querySelector("main")?.innerText ?? "");
    if (text && text === last) return;
    last = text;
    await page.waitForTimeout(500);
  }
};

const waitForImages = async () => {
  // A single slow or broken image must not abort a 64-shot run; warn and go on.
  await page
    .waitForFunction(
      () =>
        [...document.images].every((image) => {
          const rect = image.getBoundingClientRect();
          const intersectsViewport =
            rect.bottom > 0 &&
            rect.right > 0 &&
            rect.top < window.innerHeight &&
            rect.left < window.innerWidth;
          return (
            !intersectsViewport ||
            (image.complete && image.naturalWidth > 0 && image.naturalHeight > 0)
          );
        }),
      undefined,
      { timeout: 15000 },
    )
    .catch(() => console.warn("! some images in view never loaded"));
};

const onlyShots = process.env.CAPTURE_SHOTS?.split(",").map((file) => file.trim());
for (const shot of LANG === "en" ? shots : []) {
  if (onlyShots && !onlyShots.includes(shot.file)) continue;
  await gotoShot(shot.url);
  try {
    await page.waitForSelector(shot.waitFor, { timeout: 15000 });
  } catch {
    console.warn(`! waitFor missed for ${shot.file}: ${shot.waitFor}`);
  }
  await waitForImages();
  await page.waitForTimeout(1000);
  const out = path.join(RAW_OUT, shot.file);
  await page.screenshot({ path: out });
  console.log(`✓ desktop-raw/${shot.file}`);
}

// Agent Integration dialog tabs (English-only; the demo dialog is not localized).
if (LANG === "en" && !onlyShots) {
  await gotoShot(`${BASE}/dashboard/local/inbox?demo=1`);
  await page.waitForTimeout(800);
  // Open the dialog from the sidebar footer button (before it opens, the only
  // "Agent Skills" text is the sidebar button — not yet the in-dialog tab).
  const agentSkillsButton = page.getByRole("button", { name: "Agent Skills", exact: true });
  await agentSkillsButton.waitFor({ state: "visible", timeout: 15000 });
  await agentSkillsButton.click();
  try {
    await page.waitForSelector("text=Agent Integration", { timeout: 5000 });
  } catch {
    console.warn("! Agent Integration dialog did not open");
  }
  await waitForImages();
  for (const { tab, file } of dialogShots) {
    await page.getByRole("tab", { name: new RegExp(`^${tab}$`, "i") }).click();
    await page.waitForTimeout(600);
    // These dialog shots aren't window-framed, so convert the PNG capture to
    // lossless WebP here (crisp UI text, ~⅓ the size).
    const webpFile = file.replace(/\.(png|jpe?g)$/i, ".webp");
    const buf = await page.screenshot();
    await sharp(buf).webp({ lossless: true }).toFile(path.join(OUT, webpFile));
    console.log(`✓ ${webpFile}`);
  }
}

// CAPTURE_ONLY=key1,key2 re-captures just those scenarios (e.g. after a timeout).
const only = process.env.CAPTURE_ONLY?.split(",").map((key) => key.trim());
const onlyKinds = process.env.CAPTURE_KINDS?.split(",").map((kind) => kind.trim());
for (const scenario of scenarioShots.filter((s) => !only || only.includes(s.key))) {
  for (const cell of scenario.cells.filter((c) => !onlyKinds || onlyKinds.includes(c.kind))) {
    const file = `${scenario.key}-${cell.kind}.png`;
    const url = routeForScenarioShot(scenario, cell.kind);
    await gotoShot(url);
    // review pages show the CR author as a title-cased display name, not the
    // raw "<x>-agent" handle — wait on the stable "What will change" heading.
    const waitFor =
      LANG !== "en" ? "main" : cell.kind === "review" ? "text=What will change" : cell.waitFor;
    try {
      await page.waitForSelector(waitFor, { timeout: 15000 });
    } catch {
      console.warn(`! waitFor missed for ${file}: ${waitFor}`);
    }
    await waitForSettled();
    await waitForImages();
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.join(SCENARIO_OUT, file) });
    console.log(`✓ scenarios/${file}`);
  }
}

await browser.close();
console.log("done");
