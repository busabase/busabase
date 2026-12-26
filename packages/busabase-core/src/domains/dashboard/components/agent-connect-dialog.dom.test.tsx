// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { type AgentConnectSpaceProps, AgentIntegrationDialog } from "./agent-skill-button";

/**
 * One "Connect agents" dialog for every way into it. Cloud passes the space's name
 * row (shown above both tabs) and an "Invite teammates" panel; Desktop and the
 * open-source build have no members, pass neither, and must get the old single
 * view — no name row, no tabs, no error.
 */
const renderDialog = (props: AgentConnectSpaceProps = {}) =>
  render(
    <CoreI18nProvider locale="en">
      <AgentIntegrationDialog
        defaultOrigin="https://app.busabase.com"
        edition="cloud"
        editionConfirmed
        onOpenChange={() => {}}
        open
        {...props}
      />
    </CoreI18nProvider>,
  );

// Radix switches tabs on mousedown, not on a synthesized click.
const pickTab = (testId: string) => fireEvent.mouseDown(screen.getByTestId(testId));

const nameRow = <div data-testid="name-row">/nanfeng</div>;
const invitePanel = <div data-testid="invite-panel">invite teammates panel</div>;

describe("AgentIntegrationDialog — Connect agents", () => {
  afterEach(cleanup);

  it("is titled Connect agents", () => {
    renderDialog();
    expect(screen.getByRole("heading", { name: "Connect agents" })).toBeTruthy();
  });

  it("keeps Desktop's single view: no name row and no tabs", () => {
    renderDialog();
    expect(screen.queryByTestId("agent-connect-tab-myself")).toBeNull();
    expect(screen.queryByTestId("agent-connect-tab-invite")).toBeNull();
    expect(screen.queryByTestId("name-row")).toBeNull();
    // The connect-my-agent content itself is still there.
    expect(screen.getByRole("tab", { name: "MCP" })).toBeTruthy();
  });

  it("shows Me and Invite teammates when the host has an invite panel", () => {
    renderDialog({ inviteTeammates: invitePanel, spaceHeader: nameRow });
    expect(screen.getByTestId("agent-connect-tab-myself").textContent).toBe("Me");
    expect(screen.getByTestId("agent-connect-tab-invite").textContent).toBe("Invite teammates");
    expect(screen.queryByTestId("invite-panel")).toBeNull();

    pickTab("agent-connect-tab-invite");
    expect(screen.getByTestId("invite-panel")).toBeTruthy();
  });

  it("keeps the name row above the tabs, on both of them", () => {
    renderDialog({ inviteTeammates: invitePanel, spaceHeader: nameRow });
    const row = screen.getByTestId("name-row");
    const tabs = screen.getByTestId("agent-connect-tab-myself");
    // The row comes first in document order, outside the tab panels.
    expect(row.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    pickTab("agent-connect-tab-invite");
    expect(screen.getByTestId("name-row")).toBe(row);
  });

  it("never calls the feature a skill in its tab labels", () => {
    renderDialog({ inviteTeammates: invitePanel, spaceHeader: nameRow });
    for (const id of ["agent-connect-tab-myself", "agent-connect-tab-invite"]) {
      expect(screen.getByTestId(id).textContent?.toLowerCase()).not.toContain("skill");
    }
  });
});
