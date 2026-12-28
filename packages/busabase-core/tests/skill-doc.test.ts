import { GrepSourceSchema } from "busabase-contract/contract/grep-schemas";
import { describe, expect, it } from "vitest";
import { buildSkillMarkdown, renderOnboardingNextSteps } from "../src/skill-doc";

/**
 * The skill doc is the agent-facing contract for the HTTP API. It previously told
 * agents to loop one change request per record, to merge a folder before
 * referencing it, and to upload files through the old attachments CLI. Those are
 * all now false. These assertions pin that the doc advertises the bulk / batch /
 * temp-ref / assets capabilities and never reintroduces stale guidance.
 */

const cloud = buildSkillMarkdown("https://busabase.com", { mode: "cloud", spaceId: "spc_x" });
const local = buildSkillMarkdown("http://localhost:15419", { mode: "local" });
const cloudBootstrap = buildSkillMarkdown("https://busabase.com", {
  mode: "cloud",
  stage: "bootstrap",
  editionConfirmed: true,
  spaceId: "spc_x",
});
const localBootstrap = buildSkillMarkdown("https://busabase.com", {
  mode: "local",
  stage: "bootstrap",
  editionConfirmed: true,
});
/** `edition=cloud` without a confirmation: the same guide, since Cloud asks nothing first. */
const cloudUnconfirmed = buildSkillMarkdown("https://busabase.com", {
  mode: "cloud",
  stage: "bootstrap",
  spaceId: "spc_x",
});
const desktopDispatcher = buildSkillMarkdown("https://busabase.com", {
  mode: "local",
  stage: "bootstrap",
});

/** Cloud bootstrap doc for an identity with no dashboard-preselected Space. */
const cloudWithoutPreselectedSpace = () =>
  buildSkillMarkdown("https://busabase.com", {
    mode: "cloud",
    stage: "bootstrap",
    editionConfirmed: true,
  });

const setupDescription =
  "Connect or install Busabase, including 帮我连接 Busabase / 安装 Busabase, with recommended choices, sign-in links, and ongoing agent skills.";

function canonicalUrl(doc: string, label: "Cloud" | "Personal Desktop"): URL {
  const prefix = label === "Cloud" ? "- **A / Cloud:** " : "- **B / Personal Desktop:** ";
  const line = doc.split("\n").find((candidate) => candidate.startsWith(prefix));
  if (!line) throw new Error(`Missing ${label} canonical URL`);
  return new URL(line.slice(prefix.length));
}

function setupStepNumbers(doc: string): number[] {
  return Array.from(doc.matchAll(/^## Step (\d+) —/gm), (match) => Number(match[1]));
}

describe("buildSkillMarkdown advertises the batch/bulk/temp-ref/assets surface", () => {
  it("documents standard OAuth access tokens without the removed session format", () => {
    const authenticated = buildSkillMarkdown("https://busabase.com", {
      apiKey: "bso_example",
      mode: "cloud",
      spaceId: "spc_x",
    });
    expect(authenticated).toContain("rotating OAuth\naccess token");
    expect(authenticated).toContain("`bso_…`");
    expect(authenticated).not.toContain("`bss_…`");
  });

  it("documents the bulk record change-request endpoint", () => {
    for (const doc of [cloud, local]) {
      expect(doc).toContain("/records/bulk-change-request");
      expect(doc).toContain('"records"');
    }
  });

  it("documents batch review and merge", () => {
    expect(cloud).toContain("/change-requests/reviews");
    expect(cloud).toContain("/change-requests/merge");
    expect(cloud).toContain('"changeRequestIds"');
  });

  it("documents in-CR node temp references", () => {
    expect(cloud).toContain("parentNodeRef");
    expect(cloud).toContain('"ref"');
  });

  it("documents asset-backed attachment uploads", () => {
    for (const doc of [cloud, local]) {
      expect(doc).toContain("/api/v1/assets/upload-urls");
      expect(doc).toContain("/api/v1/assets/confirmations");
      expect(doc).toContain("npx --yes busabase-cli@latest assets upload");
      expect(doc).toContain("npx --yes busabase-cli@latest assets put-text");
      expect(doc).toContain("assetId");
      expect(doc).toContain("attachmentId");
    }
  });

  it("does not reintroduce the removed attachments upload command", () => {
    for (const doc of [cloud, local]) {
      expect(doc).not.toContain("busabase-cli attachments upload");
    }
  });

  it("no longer claims there is no bulk endpoint", () => {
    for (const doc of [cloud, local]) {
      expect(doc).not.toContain("there is no bulk endpoint");
    }
  });

  it("describes the multi-space guard as a rejection, not a silent fallback", () => {
    // Cloud space-targeting section must reflect the 400-on-ambiguity behavior.
    expect(cloud).toMatch(/rejected|400/);
    expect(cloud).not.toContain("silently falls back to the\nuser's default space");
  });

  it("tells agents to read record fields from headCommit.payload, not the page wrapper", () => {
    for (const doc of [cloud, local]) {
      expect(doc).toContain("records[].headCommit.payload");
      expect(doc).toContain("do not invent it from the wrapper");
      expect(doc).toContain("only propose and wait for a person");
    }
  });
});

describe("generated Cloud onboarding", () => {
  it("routes missing credentials through setup on the same host and preserves the target Space", () => {
    const doc = buildSkillMarkdown("https://preview.busabase.test", {
      mode: "cloud",
      spaceId: "space_123",
    });
    const href = doc.match(/\[the official setup guide\]\(([^)]+)\)/)?.[1];
    expect(href).toBeDefined();
    if (!href) throw new Error("Missing official setup link");
    const setupUrl = new URL(href);
    expect(setupUrl.origin).toBe("https://preview.busabase.test");
    expect(setupUrl.pathname).toBe("/SETUP_SKILL.md");
    expect(setupUrl.searchParams.get("space")).toBe("space_123");
    expect(setupUrl.searchParams.has("editionConfirmed")).toBe(false);
    expect(doc).not.toContain("Settings → Agent Keys");
    expect(local).not.toContain("**Setup required**");
    expect(
      buildSkillMarkdown("https://preview.busabase.test", {
        mode: "cloud",
        apiKey: "bso_test",
        spaceId: "space_123",
      }),
    ).not.toContain("**Setup required**");
  });

  it("installs both permanent Busabase skills explicitly", () => {
    for (const doc of [cloudBootstrap, localBootstrap]) {
      expect(doc).toMatch(
        /^npx skills add busabase\/skills --skill busabase busabase-app-creator --global --agent <current-agent> --yes$/m,
      );
    }
    expect(localBootstrap).toContain("`busabase` and `busabase-app-creator` are permanent");
  });

  it("tries a saved account only on its own host, so its key never reaches another deployment", () => {
    const doc = buildSkillMarkdown("https://preview.busabase.test", {
      mode: "cloud",
      stage: "bootstrap",
      editionConfirmed: true,
    });
    expect(doc).toContain("npx --yes busabase-cli@latest auth status --output json");
    expect(doc).toContain("whose `baseUrl` is exactly `https://preview.busabase.test`");
    expect(doc).toContain("npx --yes busabase-cli@latest whoami --output json --profile <profile>");
    // `--base-url` swaps the host but not the saved key — never combine it with `whoami`.
    expect(doc).not.toMatch(/whoami[^`\n]*--base-url/);
  });

  it("uses device authorization without exposing or requesting secrets", () => {
    const cloudWithoutPreselectedSpace = buildSkillMarkdown("https://busabase.com", {
      mode: "cloud",
      stage: "bootstrap",
      editionConfirmed: true,
    });

    // Two-turn sign-in: the FIRST login line is the non-blocking starter, and the
    // resume line that finishes it follows. A blocking `--device-code` login would
    // print its URL mid-command, where a final-message-only harness never sees it.
    expect(
      cloudWithoutPreselectedSpace
        .split("\n")
        .filter((line) => line.startsWith("npx --yes busabase-cli@latest login ")),
    ).toEqual([
      "npx --yes busabase-cli@latest login --no-wait --output json --base-url https://busabase.com",
      "npx --yes busabase-cli@latest login --resume --output json --base-url https://busabase.com",
    ]);
    expect(cloudBootstrap).not.toContain("--use-default-space");
    expect(localBootstrap).not.toContain("--use-default-space");
    expect(cloudWithoutPreselectedSpace).not.toContain("--use-default-space");
    expect(cloudWithoutPreselectedSpace).not.toContain("--non-interactive");
    expect(cloudBootstrap).not.toContain("cat ~/.busabase/.env");
    expect(cloudBootstrap).not.toContain("<paste the new key>");
    expect(cloudBootstrap).not.toContain('export BUSABASE_API_KEY="sk_');
  });

  it("instructs the agent to hand off device approval without blocking", () => {
    // Two turns, not one blocking command kept alive in the background: a harness
    // that only delivers a turn's FINAL message never shows the user a URL printed
    // mid-command, so the old single-command flow timed out with the user none the wiser.
    expect(cloudBootstrap).toContain("It is two commands, one per conversational turn");
    expect(cloudBootstrap).toContain("even if your harness only delivers a turn's final message");
    expect(cloudBootstrap).toContain("keeps the rest of the sign-in on this computer");
    expect(cloudBootstrap).toContain("Then **end your turn**");
    expect(cloudBootstrap).toContain(
      "it is an opaque string, so never re-encode, trim, or re-wrap it",
    );
    expect(cloudBootstrap).toContain(
      "a fresh login invalidates the link the user is about to approve",
    );
    // The superseded workaround must not linger anywhere in the doc.
    expect(cloudBootstrap).not.toContain(
      "managed background process or persistent terminal session",
    );
    expect(cloudBootstrap).not.toContain("Do not wait for the command to exit before replying");
    expect(localBootstrap).not.toContain("--no-wait");
  });

  it("puts the sign-in link in the first message, with nothing to answer before it", () => {
    const intro = cloudBootstrap.indexOf("> 👋 This is **Busabase**");
    const link = cloudBootstrap.indexOf("approve: <verification_url>");
    expect(intro).toBeGreaterThan(-1);
    expect(link).toBeGreaterThan(intro);
    // The approval page asks to compare a code "shown in the terminal", which a chat never shows.
    expect(cloudBootstrap).toContain("It should be **<user_code>**");
    expect(cloudBootstrap).toContain("Do not ask which edition they want");
    expect(cloudBootstrap).toContain("Ask nothing else\n  first");
    expect(cloudBootstrap).toContain("Do not ask what to build now");
    expect(cloudBootstrap).not.toContain("What would you like to try first?");
    expect(localBootstrap).toContain("What would you like to try first?");
  });

  it("reads the new-user marker from whoami, whose JSON carries a real boolean", () => {
    // `login --output json` prints `"bootstrapRequired": "false"`, a truthy string.
    expect(cloudBootstrap).toContain("not in the login summary, where they are plain text");
    expect(cloudBootstrap).toMatch(
      /^npx --yes busabase-cli@latest whoami --output json --space-id spc_x$/m,
    );
  });

  it("names a new Space after connecting, and leaves an existing one alone", () => {
    expect(cloudBootstrap).toContain("what is your company or team called?");
    expect(cloudBootstrap).toContain(
      "https://busabase.com/space-setup?space=spc_x&name=<display name>&skill=<short name>",
    );
    expect(cloudBootstrap).toContain("**No skill, existing Space** → do not stop for it");
    // A locked Space never offers to create another one.
    expect(cloudBootstrap).not.toContain("/space-setup?new=1");
    expect(localBootstrap).not.toContain("/space-setup");
  });

  it("offers Spaces by name and does the switching itself", () => {
    const doc = cloudWithoutPreselectedSpace();
    expect(doc).toContain("ask once, in the user's language, by name");
    expect(doc).toContain("run `npx --yes busabase-cli@latest space use <id>` yourself");
    expect(doc).toContain("**Last letter.** A new one");
    expect(doc).toContain("https://busabase.com/space-setup?new=1&name=");
  });

  it("asks which Space only when the account has more than one", () => {
    const doc = cloudWithoutPreselectedSpace();
    expect(doc).toContain("### 0c. Choose the Space");
    expect(doc).toContain("- **One Space** → use it.");
    expect(doc).toContain("- **More than one** → ask once");
    // A dashboard-preselected Space is locked, so there is no question at all.
    expect(cloudBootstrap).toContain("### 0c. Check the Space");
    expect(cloudBootstrap).not.toContain("**More than one**");
  });

  it("uses the cross-platform CLI runner for every connection-stage command", () => {
    const cloudCliLines = cloudBootstrap
      .split("\n")
      .filter((line) => line.startsWith("npx --yes busabase-cli@latest "));
    const desktopCliLines = localBootstrap
      .split("\n")
      .filter((line) => line.startsWith("npx --yes busabase-cli@latest "));

    expect(cloudCliLines).toEqual([
      "npx --yes busabase-cli@latest login --no-wait --output json --base-url https://busabase.com",
      "npx --yes busabase-cli@latest login --resume --output json --base-url https://busabase.com --space-id spc_x",
      "npx --yes busabase-cli@latest whoami --output json --space-id spc_x",
      "npx --yes busabase-cli@latest skill space --space spc_x",
      // A brand-new space: named by its owner's own agent, no page to open.
      'npx --yes busabase-cli@latest skill space --space spc_x --set-name <short name> --set-display-name "<display name>"',
    ]);
    expect(desktopCliLines).toEqual([
      'npx --yes busabase-cli@latest login --base-url "http://localhost:15419"',
      'npx --yes busabase-cli@latest login --profile local --base-url "http://localhost:15419"   # adds an account, switches to it',
      "npx --yes busabase-cli@latest auth status                                   # see them all (* = active)",
    ]);

    for (const doc of [cloudBootstrap, localBootstrap]) {
      expect(doc).not.toContain("npm exec -y --package busabase-cli@latest -- busabase-cli");
      expect(doc).not.toContain("set -a; . ~/.busabase/.env; set +a");
      expect(doc).not.toMatch(/^npx busabase-cli (?:login|auth status)/m);
    }
  });

  it("never tells an agent to run an unpinned `npx busabase-cli`", () => {
    // A bare `npx busabase-cli` runs any busabase-cli npx already finds (a global
    // install, or a node_modules in a parent directory) without a version check, so an
    // agent following the doc can silently run an old CLI and miss new commands and
    // fixes (e.g. a pre-0.98 CLI never sends `x-busabase-agent`).
    for (const doc of [cloud, local, cloudBootstrap, localBootstrap, cloudUnconfirmed]) {
      expect(doc).not.toMatch(/npx (?:-y |--yes )?busabase-cli(?!@latest)/);
    }
    expect(cloud).toContain("npx --yes busabase-cli@latest playbooks search");
    expect(cloud).toContain("npx --yes busabase-cli@latest assets upload");
  });

  it("branches on the persistent bootstrap marker instead of Space emptiness", () => {
    expect(cloudBootstrap).toContain("bootstrapRequired: true");
    expect(cloudBootstrap).toContain("bootstrapRequired: false");
    expect(cloudBootstrap).toContain("agentBootstrapVersion");
    expect(cloudBootstrap).not.toContain("`bases` is `[]`");
  });

  it("uses a dashboard-selected Space as a locked target, not as proof it is existing", () => {
    expect(cloudBootstrap).toContain("The dashboard chose Space `spc_x`: lock it as the target.");
    expect(cloudBootstrap).toContain("never choose or create another Space");
    expect(cloudBootstrap).toContain("ask the user to switch or reconnect accounts");
    expect(cloudBootstrap).toContain(
      "Preselection only fixes *which* Space, so read `bootstrapRequired` regardless",
    );
    expect(cloudBootstrap).toContain("an existing Space, even if it is empty. Connect only");
  });

  it("auto-merges idempotent system starter data and marks completion", () => {
    expect(cloudBootstrap).toContain('"submittedBy": "system-onboarding"');
    expect(cloudBootstrap).toContain(
      '"idempotencyKey": "system-onboarding:v1:content:launch-announcement"',
    );
    expect(cloudBootstrap).toContain('"autoMerge": true');
    expect(cloudBootstrap).toContain("/api/v1/onboarding/bootstrap-complete");
    expect(cloudBootstrap).not.toContain("First approval");
  });
});

describe("bootstrap edition", () => {
  it("uses one generic setup description for every document", () => {
    for (const doc of [desktopDispatcher, cloudBootstrap, localBootstrap]) {
      expect(doc).toContain(`description: ${setupDescription}`);
    }
  });

  it("starts Cloud without asking, confirmed or not", () => {
    expect(cloudUnconfirmed).toBe(cloudBootstrap);
    expect(cloudBootstrap).toContain("## Step 0 — Connect\n");
    expect(cloudBootstrap).not.toContain("Before I connect, which edition would you like to use?");
    // Desktop stays one sentence away, for someone whose data must not leave the computer.
    expect(cloudBootstrap).toContain(
      "Only if the user says their data must stay on this computer, stop here and follow\nhttps://busabase.com/SETUP_SKILL.md?edition=desktop&editionConfirmed=1 instead",
    );
  });

  it("asks before Personal Desktop, which installs software, and runs nothing until then", () => {
    expect(desktopDispatcher).toContain("## Step 0 — Welcome and confirm the edition");
    expect(desktopDispatcher).toContain("Before I connect, which edition would you like to use?");
    expect(desktopDispatcher).toContain("**A. Busabase Cloud** (recommended if you're unsure)");
    expect(desktopDispatcher).toContain("**B. Busabase Personal Desktop**");
    expect(desktopDispatcher).toContain("an unanswered question is not a choice");
    for (const command of [
      "```bash",
      "curl ",
      "busabase-cli@latest login",
      "npx skills add",
      "/api/v1/",
    ]) {
      expect(desktopDispatcher).not.toContain(command);
    }
    const cloudUrl = canonicalUrl(desktopDispatcher, "Cloud");
    const desktopUrl = canonicalUrl(desktopDispatcher, "Personal Desktop");
    expect(cloudUrl.searchParams.get("edition")).toBe("cloud");
    expect(desktopUrl.searchParams.get("edition")).toBe("desktop");
    expect(desktopUrl.searchParams.get("editionConfirmed")).toBe("1");
  });

  it("numbers each edition's steps to match its own order", () => {
    // Cloud: connect, name, done, and only then starter content.
    expect(setupStepNumbers(cloudBootstrap)).toEqual([0, 1, 2, 3]);
    expect(cloudBootstrap).toContain("## Step 3 — Starter content, only when asked for");
    expect(cloudBootstrap.indexOf("## What would you like to do next?")).toBeLessThan(
      cloudBootstrap.indexOf("## Step 3 —"),
    );
    expect(localBootstrap).toContain("## Step 0 — Connect to Busabase Personal Desktop");
    expect(localBootstrap).toContain(
      "## Step 1 — Install & start (pick the execution mode that fits this machine)",
    );
    expect(localBootstrap).toContain("| 1 | 🔌 **Connect** | Step 0 + Step 1 | the local API");
    expect(setupStepNumbers(localBootstrap)).toEqual([0, 1, 2, 3, 4]);
    expect(localBootstrap).toContain("Jump to **Step 4 (ongoing use)**");
    expect(localBootstrap).toContain("Skip to **Step 2** to set it up");
    expect(localBootstrap).not.toContain("Before I connect, which edition would you like to use?");
  });

  it("does not offer a second Cloud switch inside the confirmed Desktop workflow", () => {
    expect(localBootstrap).not.toContain("Path C — Cloud");
  });

  it("ends Cloud congratulations with a real-space Dashboard link only", () => {
    const cloudWithoutPreselectedSpace = buildSkillMarkdown("https://busabase.com", {
      mode: "cloud",
      stage: "bootstrap",
      editionConfirmed: true,
    });

    for (const doc of [cloudBootstrap, cloudWithoutPreselectedSpace]) {
      expect(doc).not.toMatch(/^\s*}\s*$/m);
    }

    expect(cloudBootstrap).toContain("clickable Markdown link labeled **Open Busabase Dashboard**");
    expect(cloudBootstrap).toContain(
      "> 🔗 [Open Busabase Dashboard](https://busabase.com/dashboard/spc_x/home)",
    );
    expect(cloudBootstrap).toContain(
      "Never show `$BUSABASE_SPACE_ID`, `{space_id}`, `YOUR_SPACE_ID`, or any other placeholder",
    );
    expect(cloudWithoutPreselectedSpace).toContain(
      "> 🔗 [Open Busabase Dashboard](https://busabase.com/dashboard/{space_id}/home)",
    );
    expect(cloudWithoutPreselectedSpace).toContain(
      "Replace `{space_id}` with the real selected Space ID before replying",
    );
    expect(localBootstrap).not.toContain("Open Busabase Dashboard");
    expect(localBootstrap).not.toContain("/dashboard/{space_id}/home");
  });
});

describe("Cloud setup prefers a connected Busabase MCP integration over CLI login", () => {
  it("keeps the MCP-aware additions within the setup context budget", () => {
    // Keep the full setup, including optional post-success choices, within the context budget.
    expect(Buffer.byteLength(cloudBootstrap, "utf8")).toBeLessThan(20_800);
    expect(Buffer.byteLength(cloudWithoutPreselectedSpace(), "utf8")).toBeLessThan(21_300);
  });

  it("puts the MCP check before any CLI login command, in document order", () => {
    const mcpCheckIndex = cloudBootstrap.indexOf("### 0a. MCP first");
    const cliLoginIndex = cloudBootstrap.indexOf("### 0b. CLI fallback");
    const firstLoginCommandIndex = cloudBootstrap.indexOf(
      "npx --yes busabase-cli@latest login --no-wait",
    );

    expect(mcpCheckIndex).toBeGreaterThan(-1);
    expect(cliLoginIndex).toBeGreaterThan(mcpCheckIndex);
    expect(firstLoginCommandIndex).toBeGreaterThan(cliLoginIndex);
  });

  it("never hardcodes MCP tool names — the host discovers and invokes its own tools", () => {
    const hardcodedToolNames = [
      "auth_verify",
      "bases_list",
      "nodes_list",
      "nodes_create_change_request",
      "bases_create_bulk_change_request",
      "onboarding_complete_bootstrap",
      "node_create",
      "node_files_change_request",
      "view_change_request",
      "record_query",
      "users_me",
      "members_invite",
      "members_create_invite_link",
    ];
    for (const doc of [cloudBootstrap, cloudWithoutPreselectedSpace()]) {
      for (const toolName of hardcodedToolNames) {
        expect(doc).not.toContain(`\`${toolName}\``);
      }
      expect(doc).toContain("assume tool names");
      expect(doc).toContain("reconnect it first if configured but disconnected");
      expect(doc).toContain("If verification succeeds, skip **0b** and keep MCP for this run");
    }
  });

  it("uses a new account's only Space, and a named one, without asking", () => {
    const doc = cloudWithoutPreselectedSpace();
    expect(doc).toContain("Use a Space the user named, or a verified configured target");
    expect(doc).toContain("A new account has exactly one, created by the sign-in");
  });

  it("falls back to CLI sign-in only when no MCP integration is available or it fails", () => {
    expect(cloudBootstrap).toContain("Otherwise use the\nCLI fallback");
    expect(cloudBootstrap).toContain("If verification succeeds, skip **0b** and keep MCP");
  });
});

describe("Cloud setup resolves the target Space the same way on either transport", () => {
  it("reads one identity check, whichever path connected", () => {
    for (const doc of [cloudBootstrap, cloudWithoutPreselectedSpace()]) {
      expect(doc).toContain("(on MCP, from the identity\ncheck)");
      expect(doc).toContain("Keep the same transport for the rest of the run");
    }
    expect(cloudBootstrap).toContain("The result must match it");
  });
});

describe("Cloud setup routes the rest of the document by whichever path connected", () => {
  it("commits to one transport for the rest of the session, without naming specific tools", () => {
    expect(cloudBootstrap).toContain("Keep the same transport for the rest of the run");
  });

  it("requires write access in the target Space to complete setup, on either transport", () => {
    expect(cloudBootstrap).toContain("Before the first write, require write access");
    expect(cloudBootstrap).toContain(
      "If anything is missing, stop before writing; ask the user to reconnect with\nmore access or approve CLI fallback",
    );
  });

  it("preflights semantic setup capabilities before the first MCP write", () => {
    expect(cloudBootstrap).toContain(
      "Before the first write, require write access plus capabilities to inspect, propose, check results,\nand complete bootstrap",
    );
  });

  it("routes Step 2 initialization by transport without naming specific MCP tools", () => {
    expect(cloudBootstrap).toContain("**MCP path:** skip the shell examples");
    expect(cloudBootstrap).toContain("seed with stable idempotency keys");
    expect(cloudBootstrap).toContain(
      "Require merged structure/records and `materialized: true` views",
    );
    expect(cloudBootstrap).toContain(
      "otherwise stop for\napproval and resume only after the approval result or a targeted View read confirms materialization",
    );
  });

  it("preserves the CLI path's existing curl/busabase-cli examples exactly, unconditionally", () => {
    expect(cloudBootstrap).toContain(
      'curl -X POST "$BUSABASE_BASE_URL/api/v1/nodes/change-requests"',
    );
    expect(cloudBootstrap).toContain('curl -X POST "$BUSABASE_BASE_URL/api/v1/bases"');
    expect(cloudBootstrap).toContain("/api/v1/onboarding/bootstrap-complete");
  });
});

describe("Cloud setup's final handoff installs skills without changing transport", () => {
  it("installs both permanent skills on the MCP path too", () => {
    expect(cloudBootstrap).toContain(
      "**Install the permanent skills** into the Harness's persistent skill store",
    );
    expect(cloudBootstrap).toMatch(
      /^npx skills add busabase\/skills --skill busabase busabase-app-creator --global --agent <current-agent> --yes$/m,
    );
    expect(cloudBootstrap).toContain("MCP remains the transport when it connected successfully");
    expect(cloudBootstrap).toContain("installing skills does not require CLI\ncredentials");
    expect(cloudBootstrap).toContain(
      "With no persistent store, skip the rest of this step and report connection success, not\npermanent installation",
    );
  });

  it("claims only what it verified", () => {
    expect(cloudBootstrap).toContain("Say only what you verified");
    expect(cloudBootstrap).toContain("Reading this document is not installation");
  });

  it("does not alter Personal Desktop's unconditional skills-install handoff", () => {
    expect(localBootstrap).not.toContain("MCP");
    expect(localBootstrap).not.toContain("CLI path");
    expect(localBootstrap).toMatch(
      /^npx skills add busabase\/skills --skill busabase busabase-app-creator --global --agent <current-agent> --yes$/m,
    );
    expect(localBootstrap).toContain(
      "One step left before everyday use. Install both permanent skills",
    );
  });
});

describe("post-setup choices", () => {
  it("offers invitations after setup success for new and existing spaces", () => {
    for (const doc of [cloudBootstrap, cloudWithoutPreselectedSpace()]) {
      const menu = doc.indexOf("## What would you like to do next?");
      expect(menu).toBeGreaterThan(doc.indexOf("## Step 2 — Tell them it works"));
      expect(doc.indexOf("members create-invite-link")).toBeGreaterThan(menu);
      expect(doc).not.toContain("**3d. Offer to invite teammates");
      expect(doc).not.toContain("| 👥 **Invite teammates**");
      expect(doc).toContain("new or existing space");
    }
  });

  it("keeps optional invitations separate from connecting another assistant", () => {
    // The role check sits above the menu so a member never sees "Bring a friend".
    const roleCheck =
      "List C only if `npx --yes busabase-cli@latest whoami --output json` shows `member.role` owner/admin; else omit it.";
    expect(cloudBootstrap).toContain(roleCheck);
    expect(cloudBootstrap.indexOf(roleCheck)).toBeLessThan(
      cloudBootstrap.indexOf("> **C. Bring a friend**"),
    );
    expect(renderOnboardingNextSteps({ mode: "cloud", transport: "mcp" })).toContain(
      "List C only if `auth_verify` shows `member.role` owner/admin; else omit it.",
    );
    expect(localBootstrap).not.toContain("List C only if");
    expect(cloudBootstrap).toContain("Each assistant");
    expect(cloudBootstrap).toContain("members create-invite-link");
    expect(cloudBootstrap).toContain("SETUP_SKILL.md?invite=…");
    expect(cloudBootstrap).toContain("Inviting people differs from connecting your own assistant");
  });

  it("invites by email after confirming addresses, and explains 403 and 404 apart", () => {
    expect(cloudBootstrap).toContain(
      "confirm each address and role (member unless asked), then run `npx --yes busabase-cli@latest members invite --email <address>` once per address",
    );
    expect(cloudBootstrap).toContain("403: not owner/admin, or admin needs a manage key");
    expect(cloudBootstrap).toContain(
      "404: this server cannot\ninvite by API — point to https://busabase.com/dashboard?settings=space&tab=people",
    );
    // Desktop has no members API: no invitation menu entry and no invitation commands.
    expect(localBootstrap).not.toContain("members invite");
    expect(localBootstrap).not.toContain("members create-invite-link");
    expect(localBootstrap).toContain("| 4 | 🎓 **Skills installed** | Step 4 |");
  });

  it("offers local collaboration without Cloud invitation APIs on Desktop", () => {
    expect(localBootstrap).toContain("Both assistants must run on this actual computer");
    expect(localBootstrap).not.toContain("members create-invite-link");
    expect(localBootstrap).not.toContain("members invite");
    expect(localBootstrap).not.toContain("**C. Bring a friend**");
    expect(localBootstrap).not.toContain("**D. Join a space");
  });
});

describe("runtime doc — inviting teammates", () => {
  it("teaches Cloud agents to confirm recipients and prefer a link", () => {
    expect(cloud).toContain("## Invite teammates");
    expect(cloud).toContain("**Before sending any invitation email**, list the exact addresses");
    expect(cloud).toContain("Never send silently, never guess an address.");
    expect(cloud).toContain("give the user its `url` to share");
    expect(cloud).toContain("Invite as `admin` only when the user explicitly asks.");
    expect(cloud).toContain("space-settings set-join-link --enabled");
    expect(cloud).toContain("npx --yes busabase-cli@latest members invite --email ada@example.com");
    expect(cloud).toContain("curl -X POST https://busabase.com/api/v1/members/invitations");
    expect(cloud).toContain(
      "https://busabase.com/dashboard?settings=space&tab=people` (Members settings)",
    );
  });

  it("leaves it out of the single-user local edition", () => {
    expect(local).not.toContain("## Invite teammates");
    expect(local).not.toContain("/api/v1/members");
  });
});

/**
 * Drift guard for the grep section — the doc is the only instruction most agents
 * ever read, so a rename in the contract that misses it costs every one of them a
 * failed call plus a retry before they recover.
 *
 * This is not hypothetical: 0.18.0 renamed the grep source `docs` → `nodes` and
 * 0.19.0 replaced `GET /docs/{nodeId}/lines` with `GET /nodes/{nodeId}/lines`, and
 * this doc kept teaching both for two releases. These assertions read the valid
 * names off `GrepSourceSchema` itself rather than hard-coding them, so the next
 * rename fails here instead of in a user's agent.
 */
describe("skill doc — grep surface stays in sync with the contract", () => {
  const validSources = new Set<string>(GrepSourceSchema.options);

  /** Every `"sources": ["a", "b"]` array the doc tells an agent to send. */
  const documentedSources = (doc: string): string[] =>
    [...doc.matchAll(/"sources":\s*\[([^\]]*)\]/g)].flatMap((match) =>
      [...match[1].matchAll(/"([^"]+)"/g)].map((inner) => inner[1]),
    );

  /** Every `source: "x"` the doc shows in a documented response shape. */
  const documentedResultSources = (doc: string): string[] =>
    [...doc.matchAll(/\bsource:\s*"([^"]+)"/g)].map((match) => match[1]);

  /** Every top-level key of a `"scope": { ... }` object the doc tells an agent to send. */
  const documentedScopeKeys = (doc: string): string[] =>
    [...doc.matchAll(/"scope":\s*\{\s*"([^"]+)"/g)].map((match) => match[1]);

  it("only tells agents to request grep sources the contract accepts", () => {
    const requested = documentedSources(cloud);
    expect(requested.length).toBeGreaterThan(0);
    for (const source of requested) expect(validSources).toContain(source);
  });

  it("only shows grep result sources the contract can return", () => {
    const shown = documentedResultSources(cloud);
    expect(shown.length).toBeGreaterThan(0);
    for (const source of shown) expect(validSources).toContain(source);
  });

  it("only scopes grep by a source the contract accepts", () => {
    const keys = documentedScopeKeys(cloud);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) expect(validSources).toContain(key);
  });

  it("points ranged node reads at the route that still exists", () => {
    expect(cloud).toContain("/api/v1/nodes/:nodeId/lines");
    // Retired in 0.19.0 — resolved doc nodes only, and 404s today.
    expect(cloud).not.toContain("/api/v1/docs/:nodeId/lines");
  });
});
