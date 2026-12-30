// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AGENT_PROMPT_CLIPBOARD_MIME } from "busabase-contract/domains/agents/prompt-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider, type CoreLocale, coreMessagesEn } from "../../../i18n";
import type { NodePrompt } from "../helpers/node-agent-prompts";
import { renderAgentLocator } from "../hooks/use-copy-locator";
import type { AgentIntegrationTarget } from "./agent-install-panel";
import { AgentPromptsView } from "./agent-prompts-view";

/**
 * The preview shows everything that will be copied, connection check included,
 * so these need a real DOM and a real click on Copy: the clipboard is the only
 * thing that can prove the preview and the copied text are the same.
 */
const prompt: NodePrompt = {
  key: "folder-summarize",
  tier: "scenario",
  source: "built-in-scenario",
  group: "Content",
  label: "Summarize this folder",
  body: 'Target: the Busabase Folder "Coder" (nodeId: nod_coder).\n\nReply to me in English.',
};

const framedPrompt: NodePrompt = {
  ...prompt,
  key: "folder-review",
  label: "Review this folder",
  body: 'Target: the Busabase Folder "Coder" (nodeId: nod_coder).\n\nReview every draft in it.\n\nReply to me in English.',
  target: 'Target: the Busabase Folder "Coder" (nodeId: nod_coder).',
  footer: "Reply to me in English.",
};

const previewSegments = () =>
  [...screen.getByTestId("agent-prompts-preview").querySelectorAll("p")].map((node) => ({
    kind: node.dataset.segment,
    text: node.textContent,
  }));

const secondPrompt: NodePrompt = {
  ...prompt,
  key: "folder-outline",
  label: "Outline this folder",
  body: 'Target: the Busabase Folder "Writer" (nodeId: nod_writer).',
};

let written: string[] = [];

beforeEach(() => {
  written = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: (text: string) => {
        written.push(text);
        return Promise.resolve();
      },
    },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (document as unknown as { execCommand?: unknown }).execCommand;
});

const renderView = (
  agentIntegration?: AgentIntegrationTarget,
  scenarios: NodePrompt[] = [prompt],
  locale: CoreLocale = "en",
) =>
  render(
    <CoreI18nProvider locale={locale}>
      <AgentPromptsView
        agentIntegration={agentIntegration}
        askAgent={null}
        capabilities={[]}
        onHandedOff={() => {}}
        scenarios={scenarios}
      />
    </CoreI18nProvider>,
  );

const copy = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  await vi.waitFor(() => expect(written).toHaveLength(1));
  return written[0] as string;
};

/**
 * Two scenarios (their own section) plus two capabilities split across two
 * capability groups (two more sections) — enough sections to prove
 * ArrowDown/ArrowUp cross section boundaries rather than stopping at the
 * end of whichever section currently has focus.
 */
const scenarioA: NodePrompt = {
  key: "scenario-a",
  tier: "scenario",
  source: "built-in-scenario",
  group: "Content",
  label: "Scenario A",
  body: "Body A",
};
const scenarioB: NodePrompt = {
  key: "scenario-b",
  tier: "scenario",
  source: "built-in-scenario",
  group: "Content",
  label: "Scenario B",
  body: "Body B",
};
const capabilityC: NodePrompt = {
  key: "capability-c",
  tier: "capability",
  source: "capability",
  group: "Read",
  label: "Capability C",
  body: "Body C",
};
const capabilityD: NodePrompt = {
  key: "capability-d",
  tier: "capability",
  source: "capability",
  group: "Write",
  label: "Capability D",
  body: "Body D",
};
const customScenario: NodePrompt = {
  key: "custom:custom-a",
  customKey: "custom-a",
  tier: "scenario",
  source: "custom-scenario",
  group: "Content",
  label: "Custom A",
  body: "Custom body",
};

const renderNavigableView = () =>
  render(
    <CoreI18nProvider locale="en">
      <AgentPromptsView
        askAgent={null}
        capabilities={[capabilityC, capabilityD]}
        onHandedOff={() => {}}
        scenarios={[scenarioA, scenarioB]}
      />
    </CoreI18nProvider>,
  );

describe("AgentPromptsView keyboard navigation", () => {
  it("ArrowDown moves selection and focus to the next prompt, across section boundaries", () => {
    renderNavigableView();

    const first = screen.getByRole("button", { name: "Scenario A" });
    const second = screen.getByRole("button", { name: "Scenario B" });
    const scrollIntoView = vi.fn();
    Object.defineProperty(second, "scrollIntoView", { value: scrollIntoView });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });

    expect(document.activeElement).toBe(second);
    expect(second.getAttribute("aria-current")).toBe("true");
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });

    fireEvent.keyDown(second, { key: "ArrowDown" });
    const third = screen.getByRole("button", { name: "Capability C" });
    expect(document.activeElement).toBe(third);
    expect(third.getAttribute("aria-current")).toBe("true");
  });

  it("ArrowUp moves selection and focus to the previous prompt", () => {
    renderNavigableView();

    const third = screen.getByRole("button", { name: "Capability C" });
    fireEvent.click(third);
    third.focus();
    fireEvent.keyDown(third, { key: "ArrowUp" });

    const second = screen.getByRole("button", { name: "Scenario B" });
    expect(document.activeElement).toBe(second);
  });

  it("wraps around at both ends of the flattened list", () => {
    renderNavigableView();

    const last = screen.getByRole("button", { name: "Capability D" });
    fireEvent.click(last);
    last.focus();
    fireEvent.keyDown(last, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Scenario A" }));

    const first = screen.getByRole("button", { name: "Scenario A" });
    fireEvent.keyDown(first, { key: "ArrowUp" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Capability D" }));
  });

  it("keeps prompt buttons in the native Tab order while marking the active one", () => {
    renderNavigableView();

    expect(screen.getByRole("button", { name: "Scenario A" }).tabIndex).toBe(0);
    expect(screen.getByRole("button", { name: "Scenario B" }).tabIndex).toBe(0);
    expect(screen.getByRole("button", { name: "Capability C" }).tabIndex).toBe(0);
    expect(screen.getByRole("button", { name: "Capability D" }).tabIndex).toBe(0);
    expect(screen.getByRole("button", { name: "Scenario A" }).getAttribute("aria-current")).toBe(
      "true",
    );
  });

  it("does not hijack arrow keys from auxiliary controls inside the prompt list", () => {
    render(
      <CoreI18nProvider locale="en">
        <AgentPromptsView
          askAgent={null}
          capabilities={[capabilityC]}
          management={{
            canSave: true,
            customPrompts: [],
            save: vi.fn(),
            saving: false,
          }}
          onHandedOff={() => {}}
          scenarios={[scenarioA, scenarioB]}
        />
      </CoreI18nProvider>,
    );

    const addPrompt = screen.getByRole("button", { name: "Add prompt" });
    addPrompt.focus();
    fireEvent.keyDown(addPrompt, { key: "ArrowDown" });

    expect(document.activeElement).toBe(addPrompt);
    expect(screen.getByRole("button", { name: "Scenario A" }).getAttribute("aria-current")).toBe(
      "true",
    );
  });

  it("keeps the persistent actions menu keyboard-accessible without changing the active prompt", () => {
    render(
      <CoreI18nProvider locale="en">
        <AgentPromptsView
          askAgent={null}
          capabilities={[capabilityC]}
          management={{
            canSave: true,
            customPrompts: [
              { key: "custom-a", label: "Custom A", body: "Custom body", intent: "read-only" },
            ],
            save: vi.fn(),
            saving: false,
          }}
          onHandedOff={() => {}}
          scenarios={[customScenario, scenarioA]}
        />
      </CoreI18nProvider>,
    );

    const customPrompt = screen.getByRole("button", { name: "Custom A" });
    const actions = screen.getByRole("button", { name: "More actions" });
    actions.focus();
    fireEvent.keyDown(actions, { key: "ArrowDown" });

    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Copy prompt" }));
    expect(customPrompt.getAttribute("aria-current")).toBe("true");
  });
});

describe("AgentPromptsView copy", () => {
  it("copies one complete preview snapshot with structured scenario, target and source metadata", async () => {
    const captured: Record<string, string> = {};
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: vi.fn(() => {
        const event = new Event("copy", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "clipboardData", {
          value: {
            setData: (mime: string, value: string) => {
              captured[mime] = value;
            },
          },
        });
        document.dispatchEvent(event);
        return true;
      }),
    });
    renderView({ edition: "cloud", targetSpaceId: "spc_acme" }, [
      {
        ...framedPrompt,
        nodeTarget: { nodeId: "nod_coder", nodeName: "Coder", nodeType: "folder" },
      },
    ]);
    const expectedText = previewSegments()
      .map((segment) => segment.text)
      .join("\n\n");
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await screen.findByRole("button", { name: "Copied" });
    expect(captured["text/plain"]).toBe(expectedText);
    expect(JSON.parse(captured[AGENT_PROMPT_CLIPBOARD_MIME])).toEqual({
      version: 1,
      kind: "busabase-agent-prompt",
      scenario: { id: framedPrompt.key, title: framedPrompt.label },
      target: { nodeId: "nod_coder", nodeName: "Coder", nodeType: "folder" },
      source: { edition: "cloud", origin: window.location.origin, spaceId: "spc_acme" },
      segments: previewSegments(),
    });
    expect(written).toEqual([]);
    delete (document as unknown as { execCommand?: unknown }).execCommand;
  });

  it.each([
    ["en", "Copy", "Couldn't copy automatically — select the prompt preview and copy it manually."],
    [
      "ja",
      "Copy",
      "自動コピーに失敗しました——プロンプトのプレビューを選択して手動でコピーしてください。",
    ],
    ["zh-CN", "Copy", "自动复制失败——请选中提示词预览并手动复制。"],
    ["zh-TW", "Copy", "自動複製失敗——請選取提示詞預覽並手動複製。"],
  ] as const)("shows accurate manual-copy guidance in %s", async (locale, copyLabel, message) => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: () => Promise.reject(new Error("denied")),
      },
    });
    renderView(undefined, [prompt], locale);

    fireEvent.click(screen.getByRole("button", { name: copyLabel }));

    expect(await screen.findByText(message)).toBeTruthy();
  });

  it("labels and focuses the readonly prompt preview when clipboard write rejects", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: () => Promise.reject(new Error("denied")),
      },
    });
    renderView(undefined);

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await screen.findByText(/select the prompt preview and copy it manually/);

    const snippet = screen.getByRole("textbox", { name: prompt.label });
    expect(snippet.getAttribute("aria-readonly")).toBe("true");
    expect(document.activeElement).toBe(snippet);
    // The whole preview is already selected, ready to copy by hand.
    expect(window.getSelection()?.toString()).toContain("nod_coder");
  });

  it("clears stale success and failure feedback when a new prompt is selected", async () => {
    renderView(undefined, [prompt, secondPrompt]);

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: secondPrompt.label }));

    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
    expect(screen.queryByText(/select the prompt preview and copy it manually/)).toBeNull();
    expect(screen.getByRole("textbox", { name: secondPrompt.label }).textContent).toBe(
      secondPrompt.body,
    );
  });

  it("removes stale success when a later clipboard write rejects", async () => {
    let calls = 0;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: () => {
          calls += 1;
          return calls === 1 ? Promise.resolve() : Promise.reject(new Error("denied"));
        },
      },
    });
    renderView(undefined);

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    fireEvent.click(await screen.findByRole("button", { name: "Copied" }));
    await screen.findByText(/select the prompt preview and copy it manually/);

    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
  });

  it("cleans up the pending success timeout when the view unmounts", async () => {
    const setTimeout = vi.spyOn(window, "setTimeout");
    const clearTimeout = vi.spyOn(window, "clearTimeout");
    const { unmount } = renderView(undefined);

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await screen.findByRole("button", { name: "Copied" });
    const copyTimerIndex = setTimeout.mock.calls.findIndex(([, delay]) => delay === 1800);
    const copyTimer = setTimeout.mock.results[copyTimerIndex]?.value;
    expect(copyTimerIndex).toBeGreaterThanOrEqual(0);
    clearTimeout.mockClear();
    unmount();

    expect(clearTimeout).toHaveBeenCalledWith(copyTimer);
  });

  it("keeps an icon-and-label primary Copy control below the prompt body", () => {
    renderView(undefined);

    const copyButton = screen.getByRole("button", { name: "Copy" });
    const textarea = screen.getByRole("textbox");
    expect(copyButton.textContent).toBe("Copy");
    expect(copyButton.className).toContain("h-7");
    expect(copyButton.className).toContain("text-xs");
    expect(
      textarea.compareDocumentPosition(copyButton) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("uses the same copy state from the header menu and the primary Copy button", async () => {
    renderView(undefined);

    fireEvent.pointerDown(screen.getByRole("button", { name: "More actions" }), {
      button: 0,
      ctrlKey: false,
      pointerType: "mouse",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy prompt" }));

    await vi.waitFor(() => expect(written).toHaveLength(1));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
  });

  it("marks the selected prompt with aria-current for accessible inline selection", () => {
    renderView(undefined);

    const activeButton = screen.getByRole("button", { name: prompt.label });
    expect(activeButton.getAttribute("aria-current")).toBe("true");
  });

  it("copies the preview's text plus a connection check bound to the target space", async () => {
    renderView({ edition: "cloud", targetSpaceId: "spc_acme" });

    const text = await copy();

    // The target line stays the first thing a human can select off the top.
    expect(text.startsWith(prompt.body)).toBe(true);
    expect(text).toContain(
      "Before you begin, make sure the busabase skill, the Busabase MCP or busabase-cli reaches the target space",
    );
    // Rebuilt from the live browser origin, never a host's SSR placeholder.
    expect(text).toContain(`${window.location.origin}/SETUP_SKILL.md?space=spc_acme`);
  });

  it("never leaks a cloud space id into Desktop guidance", async () => {
    renderView({ edition: "desktop", targetSpaceId: "spc_acme" });

    const text = await copy();

    expect(text).toContain("edition=desktop");
    expect(text).not.toContain("spc_acme");
    expect(text).not.toContain("space=");
  });

  it("copies the body alone when no host wired an edition", async () => {
    // The chromeless mobile WebView and SSR-only hosts land here. Emitting a
    // guessed setup URL would point someone's agent at the wrong Busabase,
    // which is worse than handing it no guide at all.
    renderView(undefined);

    expect(await copy()).toBe(prompt.body);
  });

  it("copies the lead, the node's agent address and the task, and nothing else", async () => {
    const guided: NodePrompt = {
      ...framedPrompt,
      guide: {
        lead: 'Follow this address to work on the Busabase Folder "Coder":',
        target: { nodeType: "folder", nodeId: "nod_coder" },
      },
    };
    renderView({ edition: "cloud", targetSpaceId: "spc_acme" }, [guided]);

    const opening = `Follow this address to work on the Busabase Folder "Coder":\n${window.location.origin}/dashboard/spc_acme/folder/nod_coder.skill`;
    expect(previewSegments().map((segment) => segment.kind)).toEqual(["target", "task"]);
    expect(await copy()).toBe(`${opening}\n\nReview every draft in it.`);
    expect(screen.queryByTestId("agent-prompts-included")).toBeNull();
    // The card shows, and copies, the same opening.
    expect(screen.getByTestId("agent-prompts-locator-card").textContent).toContain(opening);
    fireEvent.click(screen.getByRole("button", { name: "Copy locator" }));
    await vi.waitFor(() => expect(written.at(-1)).toBe(opening));
  });

  it("previews exactly what is copied, with the task set apart from its framing", async () => {
    renderView({ edition: "cloud", targetSpaceId: "spc_acme" }, [framedPrompt]);

    const segments = previewSegments();
    expect(segments.map((segment) => segment.kind)).toEqual([
      "target",
      "task",
      "footer",
      "connection",
    ]);
    expect(segments[1]?.text).toBe("Review every draft in it.");

    const text = await copy();
    expect(text).toBe(segments.map((segment) => segment.text).join("\n\n"));
  });

  it("keeps Ctrl/Cmd+A inside the preview instead of selecting the whole page", () => {
    renderView({ edition: "cloud", targetSpaceId: "spc_acme" }, [framedPrompt]);
    const preview = screen.getByTestId("agent-prompts-preview");

    for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
      window.getSelection()?.removeAllRanges();
      const event = new KeyboardEvent("keydown", {
        key: "a",
        bubbles: true,
        cancelable: true,
        ...modifier,
      });
      preview.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(true);
      const range = window.getSelection()?.getRangeAt(0);
      expect(range && preview.contains(range.commonAncestorContainer)).toBe(true);
      expect(window.getSelection()?.toString()).toContain("Review every draft in it.");
      expect(window.getSelection()?.toString()).not.toContain("Built-in");
    }
  });

  it("does not show connection-check metadata in the compact prompt surface", () => {
    renderView({ edition: "cloud", targetSpaceId: "spc_acme" });

    expect(screen.queryByText(/also appends a short connection check/)).toBeNull();
  });
});

const TARGET = 'Target: the Busabase Base "Posts" (nodeId: nod_posts).';
const FOOTER = "Reply to me in English.";
const outcomePrompt: NodePrompt = {
  key: "base-summarize",
  tier: "scenario",
  source: "built-in-scenario",
  group: "Content",
  label: "Summarize and report",
  intent: "read-only",
  outcome: "A summary at the length you pick.",
  target: TARGET,
  footer: FOOTER,
  body: `${TARGET}\n\nSummarize. Length: a few bullet points.\n\n${FOOTER}`,
  bodyTemplate: `${TARGET}\n\nSummarize. Length: {{slot:Length|a few bullet points|a few bullet points,one short paragraph}}.\n\n${FOOTER}`,
};

describe("AgentPromptsView outcome-first preview", () => {
  it("leads with the outcome and keeps the full prompt one click away", () => {
    renderView({ edition: "cloud", targetSpaceId: "spc_acme" }, [outcomePrompt]);

    expect(screen.getByTestId("agent-prompts-outcome").textContent).toContain(
      "A summary at the length you pick.",
    );
    const preview = screen.getByTestId("agent-prompts-preview");
    expect(preview.className).toContain("hidden");

    const toggle = screen.getByRole("button", { name: "Show full prompt" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(preview.className).not.toContain("hidden");
    expect(screen.getByRole("button", { name: "Hide full prompt" })).toBeTruthy();
  });

  it("copies the chosen fill-in value and never the raw slot syntax", async () => {
    renderView({ edition: "cloud", targetSpaceId: "spc_acme" }, [outcomePrompt]);

    fireEvent.change(screen.getByRole("combobox", { name: "Length" }), {
      target: { value: "one short paragraph" },
    });
    const text = await copy();

    expect(text).toContain("Summarize. Length: one short paragraph.");
    expect(text).not.toContain("{{slot:");
    expect(text).not.toContain("a few bullet points");
  });

  it("copies the default when the blank is left alone", async () => {
    renderView(undefined, [outcomePrompt]);

    expect(await copy()).toBe(outcomePrompt.body);
  });

  it("folds reply language and the connection check into one Included line", async () => {
    renderView({ edition: "cloud", targetSpaceId: "spc_acme" }, [framedPrompt]);

    const included = screen.getByTestId("agent-prompts-included") as HTMLDetailsElement;
    expect(included.open).toBe(false);
    expect(included.querySelector("summary")?.textContent).toBe(
      "Included: merge policy · reply language · connection check",
    );
    // Folded, not dropped: Copy still sends every segment.
    const text = await copy();
    expect(text).toContain("Reply to me in English.");
    expect(text).toContain("Before you begin,");
  });

  it("leaves merge policy out of the Included line for a read-only prompt", () => {
    renderView({ edition: "cloud", targetSpaceId: "spc_acme" }, [
      { ...framedPrompt, intent: "read-only" },
    ]);

    expect(screen.getByTestId("agent-prompts-included").querySelector("summary")?.textContent).toBe(
      "Included: reply language · connection check",
    );
  });

  it("describes a non-node footer without implying node merge rules", async () => {
    const vaultPrompt: NodePrompt = {
      ...framedPrompt,
      body: "Target: Vault\n\nGuide me through the Vault UI.\n\nKeep other items unchanged.",
      target: "Target: Vault",
      footer: "Keep other items unchanged.",
      intent: "change",
    };
    render(
      <CoreI18nProvider locale="en">
        <AgentPromptsView
          askAgent={null}
          capabilities={[]}
          footerSummary="Scope and permissions"
          onHandedOff={() => {}}
          scenarios={[vaultPrompt]}
        />
      </CoreI18nProvider>,
    );
    expect(screen.getByTestId("agent-prompts-included").querySelector("summary")?.textContent).toBe(
      "Included: Scope and permissions",
    );
    expect(await copy()).toBe(vaultPrompt.body);
  });

  it("unfolds everything when the clipboard refuses, so it can be copied by hand", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error("denied")) },
    });
    renderView({ edition: "cloud", targetSpaceId: "spc_acme" }, [outcomePrompt]);

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await screen.findByText(/select the prompt preview and copy it manually/);

    expect(screen.getByTestId("agent-prompts-preview").className).not.toContain("hidden");
    expect((screen.getByTestId("agent-prompts-included") as HTMLDetailsElement).open).toBe(true);
    // The manual-copy selection carries the resolved text, not a <select>.
    expect(screen.queryByRole("combobox", { name: "Length" })).toBeNull();
    expect(window.getSelection()?.toString()).toContain("Length: a few bullet points.");
  });
});

describe("AgentPromptsView locator card", () => {
  it("shows a compact sentence but copies the full instance and workspace locator", async () => {
    const target = "Busabase Vault / Team A (spaceId: org_team_a) / https://cloud.example.test";
    const displayTarget = "Busabase Vault · Team A (space ID: org_team_a)";
    render(
      <CoreI18nProvider locale="en">
        <AgentPromptsView
          agentIntegration={{
            edition: "cloud",
            promptOrigin: "https://cloud.example.test",
            targetSpaceId: "org_team_a",
          }}
          askAgent={null}
          capabilities={[]}
          locator={{ target, displayTarget, exampleKind: "other" }}
          onHandedOff={() => {}}
          scenarios={[{ ...framedPrompt, target, body: `${target}\n\nExplain Vault.` }]}
        />
      </CoreI18nProvider>,
    );
    const card = screen.getByTestId("agent-prompts-locator-card");
    const label = card.querySelector("p");
    expect(label?.textContent).toBe(displayTarget);
    expect(label?.title).toBe(target);
    expect(label?.className).not.toContain("line-clamp");
    expect(card.textContent).not.toContain("https://cloud.example.test");
    fireEvent.click(screen.getByRole("button", { name: "Copy locator" }));
    await vi.waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]).toContain(target);
    expect(written[0]).toContain("space=org_team_a");
    expect(written[0]).toContain("https://cloud.example.test/SETUP_SKILL.md");
  });

  it("copies the target line plus the connection check", async () => {
    renderView({ edition: "cloud", targetSpaceId: "spc_acme" }, [framedPrompt]);

    const card = screen.getByTestId("agent-prompts-locator-card");
    expect(card.textContent).toContain(framedPrompt.target);
    fireEvent.click(screen.getByRole("button", { name: "Copy locator" }));

    await vi.waitFor(() => expect(written).toHaveLength(1));
    const [target, connection] = (written[0] as string).split("\n\n");
    expect(target).toBe(framedPrompt.target);
    expect(connection).toMatch(
      /^Before you begin, make sure the busabase skill, the Busabase MCP or busabase-cli/,
    );
  });

  it("is absent when the prompts carry no target", () => {
    renderView(undefined, [prompt]);

    expect(screen.queryByTestId("agent-prompts-locator-card")).toBeNull();
  });
});

describe("AgentPromptsView recently used", () => {
  const RECENT_KEY = "busabase:agent-prompts:recent:base:node";

  afterEach(() => {
    window.localStorage.removeItem(RECENT_KEY);
  });

  const renderWithRecents = () =>
    render(
      <CoreI18nProvider locale="en">
        <AgentPromptsView
          askAgent={null}
          capabilities={[capabilityC, capabilityD]}
          onHandedOff={() => {}}
          recents={{ kind: "node", nodeType: "base", scopeKind: "node" }}
          scenarios={[scenarioA, scenarioB]}
        />
      </CoreI18nProvider>,
    );

  it("lists the last used prompt first, under Recently used, and selects it", async () => {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(["capability-d"]));
    renderWithRecents();

    await screen.findByText("Recently used");
    const buttons = screen
      .getAllByRole("button")
      .filter((button) =>
        ["Scenario A", "Scenario B", "Capability C", "Capability D"].includes(
          button.textContent ?? "",
        ),
      );
    expect(buttons.map((button) => button.textContent)).toEqual([
      "Capability D",
      "Scenario A",
      "Scenario B",
      "Capability C",
    ]);
    expect(screen.getByRole("button", { name: "Capability D" }).getAttribute("aria-current")).toBe(
      "true",
    );
  });

  it("remembers a copied prompt for next time without reshuffling the open list", async () => {
    renderWithRecents();

    fireEvent.click(screen.getByRole("button", { name: "Scenario B" }));
    await copy();

    expect(JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? "[]")).toEqual(["scenario-b"]);
    expect(screen.queryByText("Recently used")).toBeNull();
  });
});

describe("Cloud prompt host", () => {
  it("copies the configured host for node prompts and locator examples while preserving targets", async () => {
    const integration: AgentIntegrationTarget = {
      edition: "cloud",
      targetSpaceId: "space_original",
      promptOrigin: "https://app.preview.example:8443",
    };
    renderView(integration, [framedPrompt]);
    const copied = await copy();
    expect(copied).toContain(
      "https://app.preview.example:8443/SETUP_SKILL.md?space=space_original",
    );
    expect(copied).toContain("nod_coder");
    expect(copied).not.toContain(window.location.origin);
    const locator = renderAgentLocator(
      { messages: coreMessagesEn, locale: "en", integration },
      {
        target: "Target: nod_coder in space_original",
        exampleKind: "other",
      },
      "Summarize it",
    );
    expect(locator).toContain(
      "https://app.preview.example:8443/SETUP_SKILL.md?space=space_original",
    );
    expect(locator).toContain("nod_coder");
    expect(locator).toContain("Summarize it");
  });

  it("blocks node and locator prompt handoff if Cloud has no configured origin", () => {
    const integration: AgentIntegrationTarget = { edition: "cloud", promptOrigin: null };
    renderView(integration);
    expect(screen.queryByRole("button", { name: "Copy" })).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("unavailable");
    expect(() =>
      renderAgentLocator(
        { messages: coreMessagesEn, locale: "en", integration },
        {
          target: "nod_coder",
          exampleKind: "other",
        },
      ),
    ).toThrow("Agent prompt origin is unavailable");
  });
});
