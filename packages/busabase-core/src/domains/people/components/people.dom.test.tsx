// @vitest-environment jsdom

import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BusabaseORPCClient } from "busabase-contract/api-client/react-query";
import type { PersonVO } from "busabase-contract/domains/people/types";
import type { UserRefVO } from "busabase-contract/types";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { AgentMentionStatus } from "../../dashboard/components/comments";
import { useSidePanelStore } from "../../dashboard/store/side-panel-store";
import { AgentLink } from "./agent-name";
import { IdentityCardsProvider } from "./identity-cards";
import { PersonName } from "./person-name";
import { PersonPage } from "./person-page";

const LIN: UserRefVO = { id: "usr_lin", name: "Lin", email: "lin@example.com", image: null };
const ABOUT_LIN: PersonVO = {
  id: LIN.id,
  name: "Lin",
  image: null,
  role: "admin",
  email: null,
  formerMember: false,
  groups: [{ id: "t1", name: "Design" }],
};

const serve = (person: PersonVO | null = ABOUT_LIN) => {
  const server = {
    spaces: {
      person: vi.fn(async () => {
        if (!person) throw Object.assign(new Error("nobody"), { code: "NOT_FOUND" });
        return person;
      }),
      members: vi.fn(async () => [LIN]),
      teams: vi.fn(async () => []),
    },
    tasks: {
      list: vi.fn(async (_input: unknown) => ({ items: [], total: 3, page: 1, pageSize: 1 })),
    },
    comments: { mentionable: vi.fn(async () => [LIN]) },
    changeRequests: { list: vi.fn(async () => ({ changeRequests: [], nextCursor: null })) },
    agents: {
      connections: {
        list: vi.fn(async () => [
          { slug: "buda:one", connected: true, transport: "remote-websocket" },
        ]),
        detail: vi.fn(async () => ({ connectedBy: LIN })),
      },
    },
  };
  return { orpc: createTanstackQueryUtils(server as unknown as BusabaseORPCClient), server };
};

const show = (node: ReactNode, orpc?: ReturnType<typeof serve>["orpc"], viewerId = "usr_me") =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CoreI18nProvider locale="en">
        <IdentityCardsProvider orpc={orpc} viewerId={viewerId}>
          {node}
        </IdentityCardsProvider>
      </CoreI18nProvider>
    </QueryClientProvider>,
  );

const findCard = () =>
  waitFor(() => {
    const card = document.querySelector<HTMLElement>("[data-identity-card]");
    if (!card) throw new Error("no card");
    return card;
  });
/** jsdom has no PointerEvent, and the card asks what kind of pointer it was. */
const point = (element: Element, type: string, pointerType: string) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "pointerType", { value: pointerType });
  fireEvent(element, event);
};
const hover = (element: Element) => point(element, "pointerover", "mouse");

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("the name of a person", () => {
  it("is only a word where there are no cards, as on a public page", () => {
    show(<PersonName user={LIN} />);
    expect(screen.getByText("Lin").tagName).toBe("SPAN");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("leads to their page, and says who they are without their email or id", async () => {
    const { orpc } = serve();
    show(<PersonName user={LIN} />, orpc);
    const name = screen.getByRole("link", { name: "Lin" });
    expect(name.getAttribute("href")).toBe("/members/usr_lin");
    hover(name);
    const card = await findCard();
    await waitFor(() => expect(card.textContent).toContain("Admin · Design"));
    await waitFor(() => expect(card.textContent).toContain("Open tasks: 3"));
    expect(card.textContent).not.toMatch(/@|usr_lin/);
  });

  it("opens the card on a tap, and the page from there", async () => {
    const { orpc } = serve();
    show(<PersonName user={LIN} />, orpc);
    const name = screen.getByRole("link", { name: "Lin" });
    point(name, "pointerdown", "touch");
    fireEvent.click(name);
    await findCard();
    expect(window.location.pathname).toBe("/");
    fireEvent.click(screen.getByText("View details"));
    expect(window.location.pathname).toBe("/members/usr_lin");
    expect(document.querySelector("[data-identity-card]")).toBeNull();
  });

  it("leaves a press to the cell it stands in, and keeps one in the card from it", async () => {
    const { orpc } = serve();
    const onCell = vi.fn();
    show(
      // biome-ignore lint/a11y: stands for a cell that is pressed for its own reason.
      <div onClick={onCell}>
        <PersonName user={LIN} within />
      </div>,
      orpc,
    );
    expect(screen.queryByRole("link")).toBeNull();
    fireEvent.click(screen.getByText("Lin"));
    expect(onCell).toHaveBeenCalledTimes(1);
    hover(screen.getByText("Lin"));
    fireEvent.click((await findCard()).querySelector("p") as HTMLElement);
    expect(onCell).toHaveBeenCalledTimes(1);
  });

  it("asks nobody who left, and not the reader themself", async () => {
    const { orpc, server } = serve();
    const view = show(<PersonName user={{ ...LIN, formerMember: true }} />, orpc);
    hover(screen.getByRole("link"));
    expect((await findCard()).textContent).toContain("Left this space");
    expect(screen.queryByRole("button")).toBeNull();
    expect(server.tasks.list).not.toHaveBeenCalled();
    view.unmount();

    show(<PersonName user={LIN} />, orpc, LIN.id);
    hover(screen.getByRole("link"));
    await findCard();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("has nothing behind an id that nobody could name", () => {
    const { orpc } = serve();
    show(
      <>
        <PersonName fallbackId="usr_gone" user={null} />
        <PersonName user={{ ...LIN, id: "agent", name: "Agent" }} />
      </>,
      orpc,
    );
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("starts a task for them that stays when the card goes", async () => {
    const { orpc } = serve();
    show(<PersonName user={LIN} />, orpc);
    hover(screen.getByRole("link", { name: "Lin" }));
    fireEvent.click(await screen.findByText("Ask them to do something"));
    const dialog = await screen.findByRole("dialog", {}, { timeout: 10_000 });
    expect(document.querySelector("[data-identity-card]")).toBeNull();
    expect(dialog.textContent).toContain("Lin");
  });
});

describe("the name of an agent", () => {
  it("leads to its page and its chat, and says who connected it", async () => {
    const { orpc } = serve();
    show(<AgentLink agent={{ name: "Claude Code", slug: "buda:one" }} />, orpc);
    const name = screen.getByRole("link", { name: "Claude Code" });
    expect(name.getAttribute("href")).toBe("/agents/buda:one");
    hover(name);
    const card = await findCard();
    await waitFor(() => expect(card.textContent).toContain("Connected by Lin"));
    fireEvent.click(screen.getByRole("button", { name: "Chat" }));
    expect(useSidePanelStore.getState().tabs.at(-1)?.title).toBe("Claude Code");
  });

  it.each([
    ["queued", null, "Starting Helper…"],
    ["linked", null, "Helper was asked to help."],
    ["failed", "no credit left", "Helper couldn't start — no credit left"],
  ] as const)("has the card where a comment says it is %s", (dispatchStatus, error, sentence) => {
    const mention = {
      type: "agent" as const,
      id: "m1",
      targetId: "buda:one",
      label: "Helper",
      start: 0,
      end: 7,
      dispatchStatus,
      sessionId: null,
      error,
    };
    show(<AgentMentionStatus mentions={[mention]} />, serve().orpc);
    const name = screen.getByRole("link", { name: "Helper" });
    expect(name.getAttribute("href")).toBe("/agents/buda:one");
    expect(name.closest("span:not([data-slot])")?.textContent).toBe(sentence);
  });

  it("is only a word to everybody but the owner of the computer it runs on", async () => {
    const { orpc, server } = serve();
    const codex = { name: "Codex", slug: "computer:c1:codex-acp" };
    show(<AgentLink agent={codex} />, orpc);
    await waitFor(() => expect(server.agents.connections.list).toHaveBeenCalled());
    await new Promise((done) => setTimeout(done, 20));
    expect(screen.getByText("Codex").tagName).toBe("SPAN");
    expect(screen.queryByRole("link")).toBeNull();

    cleanup();
    server.agents.connections.list.mockResolvedValue([
      { slug: codex.slug, connected: true, transport: "remote-websocket" },
    ]);
    show(<AgentLink agent={codex} />, orpc);
    const name = await screen.findByRole("link", { name: "Codex" });
    expect(name.getAttribute("href")).toBe("/agents/computer:c1:codex-acp");
  });

  it("offers no chat with one that is not connected any more", async () => {
    const { orpc, server } = serve();
    show(<AgentLink agent={{ name: "Old one", slug: "buda:gone" }} />, orpc);
    hover(screen.getByRole("link"));
    await waitFor(() => expect(document.body.textContent).toContain("Disconnected"));
    expect(screen.queryByRole("button")).toBeNull();
    expect(server.agents.connections.detail).not.toHaveBeenCalled();
  });
});

describe("the page of a person", () => {
  it("shows an email only when the server gives it", async () => {
    const { orpc } = serve({ ...ABOUT_LIN, email: "lin@example.com" });
    show(<PersonPage id={LIN.id} orpc={orpc} />, orpc);
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("Lin");
    expect(screen.getByText("lin@example.com")).toBeTruthy();
    expect(await screen.findByText("No changes yet.")).toBeTruthy();
  });

  it("says so when nobody is there", async () => {
    const { orpc } = serve(null);
    show(<PersonPage id="usr_x" orpc={orpc} />, orpc);
    expect(await screen.findByText("This person is not here")).toBeTruthy();
  });
});
