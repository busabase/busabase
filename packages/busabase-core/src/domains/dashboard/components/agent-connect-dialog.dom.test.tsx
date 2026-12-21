// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { type AgentConnectSpaceProps, AgentIntegrationDialog } from "./agent-skill-button";

/**
 * One "Connect agents" dialog for every way into it. Cloud passes an "Invite
 * teammates" panel and the space's agent name; Desktop and the open-source build
 * have no members, pass neither, and must get the old single view — no tabs, no
 * notice, no error.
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

const invitePanel = <div data-testid="invite-panel">invite teammates panel</div>;

describe("AgentIntegrationDialog — Connect agents", () => {
  afterEach(cleanup);

  it("is titled Connect agents", () => {
    renderDialog();
    expect(screen.getByRole("heading", { name: "Connect agents" })).toBeTruthy();
  });

  it("keeps Desktop's single view: no tabs and no space-name notice", () => {
    renderDialog();
    expect(screen.queryByTestId("agent-connect-tab-myself")).toBeNull();
    expect(screen.queryByTestId("agent-connect-tab-invite")).toBeNull();
    expect(screen.queryByTestId("agent-connect-space-name")).toBeNull();
    expect(screen.queryByTestId("agent-connect-space-name-missing")).toBeNull();
    // The connect-my-agent content itself is still there.
    expect(screen.getByRole("tab", { name: "MCP" })).toBeTruthy();
  });

  it("shows Me and Invite teammates when the host has an invite panel", () => {
    renderDialog({ inviteTeammates: invitePanel, spaceAgentName: "chayan" });
    expect(screen.getByTestId("agent-connect-tab-myself").textContent).toBe("Me");
    expect(screen.getByTestId("agent-connect-tab-invite").textContent).toBe("Invite teammates");
    expect(screen.queryByTestId("invite-panel")).toBeNull();

    pickTab("agent-connect-tab-invite");
    expect(screen.getByTestId("invite-panel")).toBeTruthy();
  });

  it("tells the person what to type once the space has a name", () => {
    renderDialog({ inviteTeammates: invitePanel, spaceAgentName: "chayan" });
    expect(screen.getByTestId("agent-connect-space-name").textContent).toBe(
      "Once it is set up, type /chayan in your agent to work in this space.",
    );
  });

  it("asks a member to get an admin to name the space", () => {
    renderDialog({ inviteTeammates: invitePanel, spaceAgentName: null, canNameSpace: false });
    const notice = screen.getByTestId("agent-connect-space-name-missing");
    expect(notice.textContent).toContain("Ask an admin to give this space a name");
    expect(screen.queryByRole("button", { name: "Name it" })).toBeNull();
  });

  it("sends an admin straight to the invite tab to name it", () => {
    renderDialog({ inviteTeammates: invitePanel, spaceAgentName: null, canNameSpace: true });
    expect(screen.queryByTestId("invite-panel")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Name it" }));
    expect(screen.getByTestId("invite-panel")).toBeTruthy();
  });

  it("never calls the feature a skill in its own labels", () => {
    renderDialog({ inviteTeammates: invitePanel, spaceAgentName: "chayan" });
    for (const id of [
      "agent-connect-tab-myself",
      "agent-connect-tab-invite",
      "agent-connect-space-name",
    ]) {
      expect(screen.getByTestId(id).textContent?.toLowerCase()).not.toContain("skill");
    }
  });
});
