import { describe, expect, it, vi } from "vitest";
import { DRAWER_DESTINATIONS, isDrawerAction, isDrawerItemActive } from "./drawer-nav-destinations";

vi.mock("lucide-react-native", () => ({
  Activity: () => null,
  Archive: () => null,
  Bot: () => null,
  CalendarDays: () => null,
  FileText: () => null,
  GitPullRequest: () => null,
  Github: () => null,
  Images: () => null,
  Inbox: () => null,
  LayoutGrid: () => null,
  ListTodo: () => null,
  MessageCircle: () => null,
  Network: () => null,
  Shapes: () => null,
  Table2: () => null,
}));

const assetsDestination = DRAWER_DESTINATIONS.find(
  (destination) => !isDrawerAction(destination) && destination.key === "assets",
);

describe("asset navigation", () => {
  it("keeps the Assets destination active on the singular detail route", () => {
    expect(assetsDestination).toBeDefined();
    if (!assetsDestination) return;

    expect(isDrawerItemActive("/asset/ast_123", assetsDestination)).toBe(true);
    expect(isDrawerItemActive("/drawer/assets", assetsDestination)).toBe(true);
    expect(isDrawerItemActive("/assets/ast_123", assetsDestination)).toBe(false);
  });
});

const appsDestination = DRAWER_DESTINATIONS.find(
  (destination) => !isDrawerAction(destination) && destination.key === "apps",
);
const templatesDestination = DRAWER_DESTINATIONS.find(
  (destination) => !isDrawerAction(destination) && destination.key === "templates",
);

describe("App Launcher / Templates navigation", () => {
  it("lists both, since web reaches them contextually and this drawer has no contextual slot for them", () => {
    expect(appsDestination).toBeDefined();
    expect(templatesDestination).toBeDefined();
  });

  it("keeps App Launcher active on an opened AirApp, not just its own list route", () => {
    if (!appsDestination) return;
    expect(isDrawerItemActive("/drawer/apps", appsDestination)).toBe(true);
    expect(isDrawerItemActive("/airapp/nod_123", appsDestination)).toBe(true);
    expect(isDrawerItemActive("/drawer/templates", appsDestination)).toBe(false);
  });

  it("keeps Templates active on a template's detail route, not just the gallery", () => {
    if (!templatesDestination) return;
    expect(isDrawerItemActive("/drawer/templates", templatesDestination)).toBe(true);
    expect(isDrawerItemActive("/templates/crm-starter", templatesDestination)).toBe(true);
    expect(isDrawerItemActive("/drawer/apps", templatesDestination)).toBe(false);
  });
});

const agentsDestination = DRAWER_DESTINATIONS.find(
  (destination) => !isDrawerAction(destination) && destination.key === "agents",
);

describe("Agents navigation", () => {
  it("keeps Agents active on a connection's session list and chat routes, not just the connections list", () => {
    expect(agentsDestination).toBeDefined();
    if (!agentsDestination) return;
    expect(isDrawerItemActive("/drawer/agents", agentsDestination)).toBe(true);
    expect(isDrawerItemActive("/agents/buda", agentsDestination)).toBe(true);
    expect(isDrawerItemActive("/agents/buda/ses_123", agentsDestination)).toBe(true);
    expect(isDrawerItemActive("/drawer/apps", agentsDestination)).toBe(false);
  });
});

const find = (wanted: string) => {
  const found = DRAWER_DESTINATIONS.find(({ key }) => key === wanted);
  if (!found || isDrawerAction(found)) throw new Error(`No destination ${wanted}`);
  return found;
};

describe("Tasks and the calendar", () => {
  it("has both in the menu, and says how the one screen should look", () => {
    const layout = (key: string) =>
      new URL(find(key).href, "http://app").searchParams.get("layout");
    expect(layout("tasks")).toBe("list");
    expect(layout("calendar")).toBe("calendar");
  });

  it("marks one of them, not both, while somebody is there", () => {
    for (const at of ["/drawer/tasks", "/tasks/tsk_123"]) {
      expect(isDrawerItemActive(at, find("tasks"))).toBe(true);
      expect(isDrawerItemActive(at, find("calendar"))).toBe(false);
    }
  });
});

describe("the screens about working together", () => {
  it("has the Inbox, the changes and the comments, each by itself", () => {
    const active = (at: string) =>
      ["inbox", "changeRequests", "comments"].filter((key) => isDrawerItemActive(at, find(key)));
    expect(active("/drawer/inbox")).toEqual(["inbox"]);
    expect(active("/drawer/change-requests")).toEqual(["changeRequests"]);
    expect(active("/change-requests/crq_1")).toEqual(["changeRequests"]);
    expect(active("/drawer/comments")).toEqual(["comments"]);
    // The comments on one document belong to that document.
    expect(active("/comments/nod_1")).toEqual([]);
  });
});
