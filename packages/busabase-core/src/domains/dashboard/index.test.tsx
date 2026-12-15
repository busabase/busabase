import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Router } from "wouter";
import { AGENT_CHAT_TAB_TYPE } from "./components/side-panel-sources";
import { BusabaseDashboard } from "./index";
import { getSidePanelTab } from "./side-panel-registry";

Object.assign(globalThis, { React });

const useChromelessLocation = (): [string, (path: string) => void] => [
  "/airapp/example",
  () => undefined,
];
const useChromelessSearch = () => "?chromeless=1";

describe("BusabaseDashboard chromeless mode", () => {
  it("renders without requiring the sidebar context", () => {
    const markup = renderToStaticMarkup(
      <Router hook={useChromelessLocation} searchHook={useChromelessSearch}>
        <BusabaseDashboard
          bases={[]}
          changeRequests={[]}
          chromeless
          nodes={[]}
          records={[]}
          views={[]}
        />
      </Router>,
    );

    expect(markup).toContain("data-dashboard-active-view");
  });
});

describe("BusabaseDashboard side-panel tabs", () => {
  // A node's "ask agent" action opens an agent-chat tab without the agent page ever loading.
  // The agent view itself loads on demand, so its tab must be registered by the workbench entry.
  it("registers the agent-chat tab without loading the agent page", () => {
    expect(getSidePanelTab(AGENT_CHAT_TAB_TYPE)).toBeTypeOf("function");
  });
});
