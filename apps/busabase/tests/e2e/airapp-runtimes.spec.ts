import { readFile } from "node:fs/promises";
import { AIRAPP_DEMO_FUMADOCS } from "busabase-core/domains/airapp/demo-content";
import { AIRAPP_DEMO_PYTHON_INFERRED } from "busabase-core/domains/airapp/demo-content-runtimes";
import { type APIRequestContext, expect, json, type Page, test, unique } from "./_fixtures";

/**
 * Browser coverage for the multi-language runtime.
 *
 * Everything below is only observable in a real browser: the engine is chosen
 * client-side before the runner is constructed, the Nodepod engine *is* the
 * browser, and the preview only proves anything once an iframe actually renders
 * the app's own markup. Unit tests of `resolveRunPlan` cannot see any of it.
 *
 * The Python case runs a real `python3 -m venv` + `pip install` server-side, so
 * it needs the host to have Python and needs PyPI reachable.
 */

interface AirAppNodeVO {
  node: { id: string; slug: string; name: string; type: string };
  files: Array<{ path: string; name: string }>;
}

test.setTimeout(300_000);
const RUN_READY_TIMEOUT = 180_000;

const slugify = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

const createFromDemo = async (
  request: APIRequestContext,
  files: Array<{ path: string; content: string }>,
  namePrefix: string,
) => {
  const name = unique(namePrefix);
  const slug = slugify(name);
  const created = await json<AirAppNodeVO>(
    await request.post("/api/v1/file-trees", {
      data: { type: "airapp", autoMerge: true, slug, name, files },
    }),
  );
  return { name, slug, nodeId: created.node.id };
};

const preview = (page: Page) =>
  page.locator('[data-dashboard-active-view] iframe[title="AirApp preview"]:visible');

/**
 * A zero-dependency Node app whose only job is to ask before acting. Busabase
 * frames AirApps in a sandboxed iframe; without `allow-modals` the browser
 * skips `window.confirm` and it returns false at once, so this button would
 * silently answer "declined" instead of asking.
 */
const CONFIRM_PAGE = [
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Confirm</title></head><body>',
  '<button id="delete" type="button">Delete draft</button><p id="answer">not asked</p>',
  "<script>",
  'document.getElementById("delete").addEventListener("click", () => {',
  '  const accepted = window.confirm("Delete this draft?");',
  '  document.getElementById("answer").textContent = accepted ? "accepted" : "declined";',
  "});",
  "</script></body></html>",
].join("\n");
const onePageApp = (name: string, page: string) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name,
      private: true,
      type: "module",
      scripts: { dev: "node server.js" },
    }),
  },
  {
    path: "server.js",
    content: [
      'import http from "node:http";',
      "const port = Number(process.env.PORT || 3000);",
      `const page = ${JSON.stringify(page)};`,
      "http",
      "  .createServer((_req, res) => {",
      '    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });',
      "    res.end(page);",
      "  })",
      '  .listen(port, () => console.log("listening on port " + port));',
    ].join("\n"),
  },
];

/**
 * An "Export" button as apps write it: a Blob behind an `<a download>`. Without
 * `allow-downloads` the browser drops the file and the app cannot tell, so it
 * says "Exported" while nothing was saved.
 */
const EXPORT_PAGE = [
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Export</title></head><body>',
  '<button id="export" type="button">Export table</button><p id="answer">not exported</p>',
  "<script>",
  'document.getElementById("export").addEventListener("click", () => {',
  '  const link = document.createElement("a");',
  '  link.href = URL.createObjectURL(new Blob(["name,total\\nAda,42\\n"], { type: "text/csv" }));',
  '  link.download = "summary.csv";',
  "  link.click();",
  '  document.getElementById("answer").textContent = "Exported";',
  "});",
  "</script></body></html>",
].join("\n");

const openLogs = async (page: Page) => {
  await page.getByRole("tab", { name: "Logs" }).click();
};

test.describe("AirApp runtimes", () => {
  test("runs a Python AirApp end to end, on the engine that can host it", async ({
    page,
    request,
  }) => {
    // A self-hosted server declares itself `SELF-HOSTED` at boot, so the host
    // engine is available with no configuration — which is what makes a Python
    // AirApp runnable here at all.
    const app = await createFromDemo(
      request,
      AIRAPP_DEMO_PYTHON_INFERRED.files,
      "e2e python inferred",
    );

    await page.goto(`/dashboard/local/airapp/${app.slug}`);
    await openLogs(page);

    // 1. The runtime was inferred, and the app was told so. Inference nobody can
    //    see is indistinguishable from a bug when it guesses wrong.
    await expect(page.getByText(/inferred "python" from requirements\.txt/)).toBeVisible({
      timeout: RUN_READY_TIMEOUT,
    });

    // 2. And the engine was NOT the stored default: auto-run would otherwise
    //    have started a Python app in the browser — a JavaScript-only runtime —
    //    and failed every time.
    await expect(page.getByText(/engine "local" selected for runtime "python"/)).toBeVisible();

    // 3. It really installed and started: uvicorn's own banner, which no Node
    //    log pattern would have matched.
    await expect(page.getByText(/Uvicorn running on/)).toBeVisible({
      timeout: RUN_READY_TIMEOUT,
    });

    // 4. And the preview serves the app's own markup through the same-origin
    //    reverse proxy — the assertion the logs cannot make, and the only one
    //    that catches a COEP-blocked frame (clean 200, nothing rendered).
    await page.getByRole("tab", { name: "App" }).click();
    await expect(preview(page)).toBeVisible({ timeout: RUN_READY_TIMEOUT });
    await expect(
      page
        .frameLocator('[data-dashboard-active-view] iframe[title="AirApp preview"]:visible')
        .getByRole("heading", { name: "Running on Python" }),
    ).toBeVisible({ timeout: RUN_READY_TIMEOUT });
  });

  test("does not fall back when a required Remote engine is unavailable", async ({
    page,
    request,
  }) => {
    const app = await createFromDemo(
      request,
      AIRAPP_DEMO_FUMADOCS.files,
      "e2e fumadocs requires remote",
    );

    await page.goto(`/dashboard/local/airapp/${app.slug}`);

    await expect(
      page.getByText(
        "This AirApp requires a cloud sandbox, but Sandock is not configured on this deployment.",
      ),
    ).toBeVisible({ timeout: RUN_READY_TIMEOUT });
    await expect(preview(page)).toHaveCount(0);

    await openLogs(page);
    await expect(page.getByText(/\$ npm install/)).toHaveCount(0);
    await expect(page.locator('[data-airapp-run-status="error"]:visible')).toHaveCount(1);
  });

  test("accepts an airapp.json still pinned to a retired engine name", async ({
    page,
    request,
  }) => {
    // An `airapp.json` lives in someone else's repository. Busabase renamed
    // these values and cannot rewrite those files, so `nodepod` must still
    // resolve rather than fail the app over a rename it had no part in.
    const app = await createFromDemo(
      request,
      [{ path: "airapp.json", content: JSON.stringify({ preferredEngine: "nodepod" }, null, 2) }],
      "e2e legacy engine name",
    );

    await page.goto(`/dashboard/local/airapp/${app.slug}`);
    await openLogs(page);

    // No manifest error, and it runs.
    await expect(page.getByText(/preferredEngine/)).toHaveCount(0);
    await expect(page.getByText(/\$ npm install/)).toBeVisible({ timeout: RUN_READY_TIMEOUT });
    // And the log says the manifest was read. It used to say "no airapp.json"
    // here — a line the reader can check and find false, which is what sent
    // someone debugging a manifest that was in fact working.
    await expect(page.getByText(/airapp\.json declares no "runtime"/)).toBeVisible();
    await expect(page.getByText(/no airapp\.json/)).toHaveCount(0);
  });

  test("rejects the removed engine at authoring time, naming it specifically", async ({
    request,
  }) => {
    // Where this actually surfaces, verified rather than assumed: the write-time
    // validator refuses the manifest, so the author is told at the moment they
    // save it — not after navigating to a node that then fails to run. `srt` was
    // a real engine, not a typo, so being told only "must be one of browser,
    // local, remote" would leave them diffing two lists and none the wiser.
    const response = await request.post("/api/v1/file-trees", {
      data: {
        type: "airapp",
        autoMerge: true,
        slug: slugify(unique("e2e removed engine")),
        name: unique("e2e removed engine"),
        files: [
          { path: "airapp.json", content: JSON.stringify({ preferredEngine: "srt" }, null, 2) },
        ],
      },
    });

    expect(response.status()).toBe(422);
    const body = await response.json();
    expect(body.code).toBe("AIRAPP_NOT_RUNNABLE");
    expect(body.data.reason).toContain("an engine that has been removed");
    expect(body.data.reason).toContain('Use "remote" for isolated execution');
  });

  test("leaves a plain Node AirApp on the in-browser engine", async ({ page, request }) => {
    // The regression this guards: a Node app with no airapp.json must keep
    // resolving to the same engine and the same commands as before any of this.
    const app = await createFromDemo(request, [], "e2e node default");

    await page.goto(`/dashboard/local/airapp/${app.slug}`);
    await openLogs(page);

    await expect(page.getByText(/inferred "node" from package\.json/)).toBeVisible({
      timeout: RUN_READY_TIMEOUT,
    });
    await expect(page.getByText(/\$ npm install/)).toBeVisible();
    // No engine note: the stored default was already the right engine, so
    // nothing was overridden.
    await expect(page.getByText(/engine ".*" selected for runtime/)).toHaveCount(0);

    await page.getByRole("tab", { name: "App" }).click();
    await expect(preview(page)).toBeVisible({ timeout: RUN_READY_TIMEOUT });
  });
});

test.describe("AirApp preview dialogs", () => {
  test("an app's window.confirm reaches the member in the workbench", async ({ page, request }) => {
    const app = await createFromDemo(
      request,
      onePageApp("confirm-dialog-app", CONFIRM_PAGE),
      "e2e confirm dialog",
    );
    const dialogs: string[] = [];
    page.on("dialog", async (dialog) => {
      dialogs.push(dialog.message());
      await dialog.accept();
    });

    await page.goto(`/dashboard/local/airapp/${app.slug}`);
    await expect(preview(page)).toBeVisible({ timeout: RUN_READY_TIMEOUT });
    const frame = page.frameLocator(
      '[data-dashboard-active-view] iframe[title="AirApp preview"]:visible',
    );
    await frame.getByRole("button", { name: "Delete draft" }).click({ timeout: RUN_READY_TIMEOUT });

    // "declined" with no dialog is the sandbox swallowing confirm().
    await expect(frame.locator("#answer")).toHaveText("accepted");
    expect(dialogs).toEqual(["Delete this draft?"]);
    await preview(page).screenshot({ path: test.info().outputPath("confirm-answer.png") });
  });
});

test.describe("AirApp preview downloads", () => {
  test("an app's export button saves its file for the member in the workbench", async ({
    page,
    request,
  }) => {
    const app = await createFromDemo(
      request,
      onePageApp("export-app", EXPORT_PAGE),
      "e2e export file",
    );

    await page.goto(`/dashboard/local/airapp/${app.slug}`);
    await expect(preview(page)).toBeVisible({ timeout: RUN_READY_TIMEOUT });
    const frame = page.frameLocator(
      '[data-dashboard-active-view] iframe[title="AirApp preview"]:visible',
    );
    const button = frame.getByRole("button", { name: "Export table" });
    await expect(button).toBeVisible({ timeout: RUN_READY_TIMEOUT });

    // The app says "Exported" either way; only the file itself proves it.
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 15_000 }),
      button.click(),
    ]);
    await expect(frame.locator("#answer")).toHaveText("Exported");
    expect(download.suggestedFilename()).toBe("summary.csv");
    expect(await readFile(await download.path(), "utf8")).toBe("name,total\nAda,42\n");
  });
});

test.describe("AirApp run lifecycle", () => {
  test("keeps a run alive across navigation and ends it only on Stop", async ({
    page,
    request,
  }) => {
    const app = await createFromDemo(request, [], "e2e lifecycle");

    await page.goto(`/dashboard/local/airapp/${app.slug}`);
    await expect(preview(page)).toBeVisible({ timeout: RUN_READY_TIMEOUT });

    // Navigating away must not stop the app — that decision belongs to the
    // user, and throwing away a finished install because someone clicked
    // elsewhere is the behaviour this replaced.
    await page.goto("/dashboard/local/home");
    await expect(page.getByRole("link", { name: "Home" }).first()).toBeVisible();

    await page.goto(`/dashboard/local/airapp/${app.slug}`);
    await expect(preview(page)).toBeVisible({ timeout: RUN_READY_TIMEOUT });

    const previewMenu = page
      .locator("[data-airapp-preview-controls]")
      .getByRole("button", { name: "More actions", exact: true });
    await previewMenu.click();
    await page.getByRole("menuitem", { name: "Stop" }).click();
    await expect(preview(page)).toHaveCount(0, { timeout: 30_000 });

    // Once stopped, the menu no longer offers Stop — that is how the panel
    // says "nothing is running here".
    await previewMenu.click();
    await expect(page.getByRole("menu")).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Stop" })).toHaveCount(0, {
      timeout: 30_000,
    });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
  });
});
