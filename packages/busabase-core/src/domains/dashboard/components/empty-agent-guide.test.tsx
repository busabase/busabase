import { listNodeTypes } from "busabase-contract/domains";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Router } from "wouter";
import { CoreI18nProvider } from "../../../i18n";
import { nodeIconForType } from "../helpers/node-icons";
import { EmptyAgentGuide } from "./empty-agent-guide";
import { HomeGuideContext, type HomeGuideMode } from "./home-guide-context";
import { NodeTypeTour } from "./node-type-tour";

// The template CTA is a SPALink, so it needs a wouter location that does not
// reach for `window` under `renderToStaticMarkup` (see dashboard-shell.test).
const useStaticLocation = (): [string, (path: string) => void] => ["/home", () => undefined];
const useStaticSearch = () => "";

const render = (node: ReactNode, locale: "en" | "zh-CN" = "en") =>
  renderToStaticMarkup(
    <Router hook={useStaticLocation} searchHook={useStaticSearch}>
      <CoreI18nProvider locale={locale}>{node}</CoreI18nProvider>
    </Router>,
  );

describe("EmptyAgentGuide", () => {
  it("leads with the template path and demotes connecting an agent to a text link", () => {
    const markup = render(<EmptyAgentGuide edition="cloud" lang="en" onCreateNode={() => {}} />);

    // The primary action is the one that fills the workspace today. Asserting
    // on the class is the point: if "Start from a template" ever loses
    // `bg-primary` to something else on this card, the ordering this component
    // exists to fix has silently regressed.
    const templateLink = markup.match(/<a[^>]*href="\/templates"[^>]*>/)?.[0] ?? "";
    expect(templateLink).toContain("bg-primary");
    expect(markup).toContain("Start from a template");

    // Connecting an agent is step two, so it must NOT render as a filled button.
    const connectButton =
      [...markup.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].find((match) =>
        match[2]?.includes("Connect your agent"),
      )?.[1] ?? "";
    expect(connectButton).toContain("text-muted-foreground");
    expect(connectButton).not.toContain("bg-primary");

    // The old copy pointed at "the UI buttons" — a sidebar "+" a first-time
    // visitor cannot find. It is now a real button, so the hint must be gone.
    expect(markup).not.toContain("Or use the UI buttons to create manually.");
  });

  it("offers the manual create button only when the host provides one", () => {
    expect(render(<EmptyAgentGuide onCreateNode={() => {}} />)).toContain(
      "Create a Base or document",
    );
    // A host with no New-item modal (an embed) must not paint a dead button.
    expect(render(<EmptyAgentGuide />)).not.toContain("Create a Base or document");
    // …but the template path never depends on the host, so it always survives.
    expect(render(<EmptyAgentGuide />)).toContain('href="/templates"');
  });

  it("localizes every action on the card", () => {
    const markup = render(<EmptyAgentGuide onCreateNode={() => {}} />, "zh-CN");

    expect(markup).toContain("从模板开始");
    expect(markup).toContain("新建 Base 或文档");
    expect(markup).toContain("连接你的 Agent");
  });

  it("leads with connecting the agent, with the cue, when the host asks for it", () => {
    const markup = render(
      <EmptyAgentGuide
        agentCue={{ onDismiss: () => {} }}
        edition="cloud"
        onCreateNode={() => {}}
      />,
    );

    const buttons = [...markup.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)];
    const connect = buttons.find((match) => match[2]?.includes("Connect your agent"))?.[1] ?? "";
    // The agent CTA is now the filled primary and carries the attention ring…
    expect(connect).toContain("bg-ai");
    expect(connect).toContain('data-agent-cue="ring"');
    // …and the template is still one tap away, but no longer the primary.
    const templateLink = markup.match(/<a[^>]*href="\/templates"[^>]*>/)?.[0] ?? "";
    expect(templateLink).not.toContain("bg-primary");
    expect(markup).toContain("Create a Base or document");
    // The user can always say no.
    expect(buttons.some((match) => match[2]?.includes("Not now"))).toBe(true);
    // One pulsing button, one bubble pointing at it.
    expect(markup.match(/data-agent-cue="ring"/g)).toHaveLength(1);
    expect(markup.match(/data-agent-cue="bubble"/g)).toHaveLength(1);
  });

  it("keeps the template-first layout, with no cue, when the host omits it", () => {
    const markup = render(<EmptyAgentGuide onCreateNode={() => {}} />);
    expect(markup).not.toContain("data-agent-cue");
    expect(markup).not.toContain("Not now");
  });

  it("localizes the cue copy", () => {
    const markup = render(<EmptyAgentGuide agentCue={{ onDismiss: () => {} }} />, "zh-CN");
    expect(markup).toContain("连接你的 Agent");
    expect(markup).toContain("推荐的第一步");
    expect(markup).toContain("以后再说");
  });
});

describe("EmptyAgentGuide as Home's Getting started", () => {
  const inHome = (
    node: ReactNode,
    audience: HomeGuideMode["audience"],
    startCollapsed?: boolean,
  ) => (
    <HomeGuideContext.Provider value={{ audience, onDismiss: () => {}, startCollapsed }}>
      {node}
    </HomeGuideContext.Provider>
  );

  it("keeps the template-first actions for an empty space, swapping the four Bases for real node types", () => {
    const markup = render(inHome(<EmptyAgentGuide onCreateNode={() => {}} />, "newSpace"));
    const templateLink = markup.match(/<a[^>]*href="\/templates"[^>]*>/)?.[0] ?? "";
    expect(templateLink).toContain("bg-primary");
    expect(markup).toContain("Create a Base or document");
    expect(markup).toContain('data-node-type="base"');
    expect(markup).not.toContain("Knowledge Base");
    expect(markup).toContain('aria-label="Close getting started"');
  });

  it("keeps Cloud's agent-first cue for an empty space", () => {
    const markup = render(
      inHome(
        <EmptyAgentGuide agentCue={{ onDismiss: () => {} }} onCreateNode={() => {}} />,
        "newSpace",
      ),
    );
    expect(markup.match(/data-agent-cue="ring"/g)).toHaveLength(1);
    expect(markup).toContain('href="/templates"');
    expect(markup).toContain('data-node-type="doc"');
  });

  it("drops the template and manual-create paths for an invited member, keeping Connect your agent", () => {
    for (const agentCue of [undefined, { onDismiss: () => {} }]) {
      const markup = render(
        inHome(<EmptyAgentGuide agentCue={agentCue} onCreateNode={() => {}} />, "member"),
      );
      expect(markup).toContain("Getting started");
      expect(markup).not.toContain('href="/templates"');
      expect(markup).not.toContain("Create a Base or document");
      expect(markup).toContain("Connect your agent");
      // No pulsing cue in somebody else's populated space.
      expect(markup).not.toContain("data-agent-cue");
    }
  });

  it("renders the member card as one closable row when Home starts it collapsed", () => {
    const markup = render(inHome(<EmptyAgentGuide onCreateNode={() => {}} />, "member", true));
    expect(markup).toContain('data-getting-started-state="collapsed"');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain("Getting started");
    expect(markup).toContain('aria-label="Close getting started"');
    // Nothing below the row until it is expanded.
    expect(markup).not.toContain("data-node-type=");
    expect(markup).not.toContain("Connect your agent");
  });

  it("localizes the member card, calling the Agent 智能体", () => {
    const markup = render(inHome(<EmptyAgentGuide />, "member"), "zh-CN");
    expect(markup).toContain("快速上手");
    expect(markup).toContain("智能体");
  });
});

describe("NodeTypeTour", () => {
  it("draws each type with the exact icon the sidebar uses, and a preview", () => {
    const markup = render(<NodeTypeTour />);
    const featured = ["folder", "base", "doc", "airapp", "skill", "drive"];
    for (const type of featured) {
      const item = markup.match(new RegExp(`<li[^>]*data-node-type="${type}"[\\s\\S]*?</li>`))?.[0];
      expect(item, type).toBeTruthy();
      expect(item).toContain(
        renderToStaticMarkup(
          createElement(nodeIconForType(type), {
            "aria-hidden": "true",
            className: "size-4 shrink-0 text-muted-foreground",
          }),
        ),
      );
      // A drawing, not just the glyph.
      expect(item?.match(/<svg/g)?.length ?? 0, type).toBeGreaterThanOrEqual(2);
    }
  });

  it("lists every creatable type, the rest one click behind More types", () => {
    const markup = render(<NodeTypeTour />);
    const creatable = listNodeTypes().filter(
      (definition) => definition.capabilities.creatable && !definition.capabilities.hidden,
    );
    const shown = markup.match(/data-node-type="/g)?.length ?? 0;
    expect(shown).toBe(6);
    expect(markup).toContain(`More types (${creatable.length - 6})`);
  });
});
