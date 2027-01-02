// @vitest-environment jsdom

import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BusabaseORPCClient } from "busabase-contract/api-client/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { ActivityView } from "./activity-view";

const person = (id: string, name: string) => ({ id, name, email: `${id}@x.co`, image: null });
const BEN = person("ben", "Ben");
const MEI = person("mei", "Mei");

const event = (actor: typeof BEN, title: string, createdAt: string) => ({
  kind: "audit",
  timestamp: createdAt,
  auditEvent: {
    id: title,
    action: "task.completed",
    actorId: actor.id,
    actor,
    metadata: {},
    createdAt,
    sourceAttribution: null,
  },
  record: null,
  task: { id: title, title },
});

const open = (search = "", members = [BEN, MEI]) => {
  window.history.replaceState(null, "", `/activity${search}`);
  const items = [
    event(BEN, "Call the printer", new Date().toISOString()),
    event(MEI, "Order paper", "2020-05-04T12:00:00.000Z"),
  ];
  const listPaged = vi.fn(async (input: { actorId?: string; type?: string; from?: string }) => ({
    items: items.filter(
      ({ auditEvent, timestamp }) =>
        (!input.actorId || auditEvent.actorId === input.actorId) &&
        (!input.type || input.type === "tasks") &&
        (!input.from || timestamp >= input.from),
    ),
    nextCursor: null,
  }));
  const orpc = createTanstackQueryUtils({
    activity: { listPaged },
    spaces: { members: vi.fn(async () => members) },
  } as unknown as BusabaseORPCClient);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CoreI18nProvider locale="en">
        <ActivityView orpc={orpc} />
      </CoreI18nProvider>
    </QueryClientProvider>,
  );
  return { listPaged };
};

afterEach(cleanup);

describe("ActivityView", () => {
  it("shows what one person did, and says so in the address", async () => {
    open();
    await screen.findByText("Order paper");
    fireEvent.click(await screen.findByRole("button", { name: "Person" }));
    fireEvent.change(screen.getByLabelText("Find a person"), { target: { value: "be" } });
    fireEvent.click(screen.getByRole("button", { name: /Ben/ }));

    await waitFor(() => expect(screen.queryByText("Order paper")).toBeNull());
    expect(await screen.findByText("Call the printer")).toBeTruthy();
    expect(window.location.search).toBe("?activityBy=ben");

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await screen.findByText("Order paper")).toBeTruthy();
    expect(window.location.search).toBe("");
  });

  it("opens with what a link asks for, and has a way out when nothing matches", async () => {
    const { listPaged } = open("?activityBy=mei&activityType=comments&activityTime=week&space=s");
    expect(await screen.findByText("Nothing matches")).toBeTruthy();
    expect(listPaged).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: "mei", from: expect.any(String), type: "comments" }),
      expect.anything(),
    );
    fireEvent.click(screen.getAllByRole("button", { name: "Clear filters" })[1]);
    expect(await screen.findByText("Order paper")).toBeTruthy();
    expect(window.location.search).toBe("?space=s");
  });

  it("puts a day above its events", async () => {
    open();
    expect(await screen.findByRole("heading", { name: "Today" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: /May 4, 2020/ })).toBeTruthy();
  });

  it("offers nobody to choose to somebody who is alone", async () => {
    open("", [BEN]);
    await screen.findByText("Order paper");
    expect(screen.queryByRole("button", { name: "Person" })).toBeNull();
    expect(screen.getByRole("button", { name: "Type" })).toBeTruthy();
  });
});
