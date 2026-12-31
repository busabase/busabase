// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { type ActivityEvent, ActivityRow } from "./activity";

vi.mock("openlib/ui/dashboard", () => ({
  SPALink: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));

const event: ActivityEvent = {
  id: "audit:1",
  actorName: "Alice",
  actionLabel: "changed the space instructions",
  title: "This space",
  body: "",
  href: null,
  timestamp: "2026-12-30T12:00:00.000Z",
  tone: "audit",
};

describe("ActivityRow", () => {
  it("is a link only when there is something to open", () => {
    const { rerender } = render(<ActivityRow event={event} />);
    expect(screen.getByText("This space")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();

    rerender(<ActivityRow event={{ ...event, href: "/doc/plan" }} />);
    expect(screen.getByRole("link").getAttribute("href")).toBe("/doc/plan");
  });
});
