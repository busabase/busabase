/**
 * @vitest-environment jsdom
 */

import { cleanup, render, screen } from "@testing-library/react";
import { SidebarProvider } from "kui/sidebar";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NavUser } from "./NavUser";

beforeEach(() => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("NavUser avatar size", () => {
  // 32px, like the space avatar at the top of the same sidebar.
  it.each([true, false])("is 32px (sidebar open: %s)", (open) => {
    render(
      <SidebarProvider defaultOpen={open}>
        <NavUser user={{ name: "Bob", email: "bob@example.com", avatar: "" }} onSignOut={vi.fn()} />
      </SidebarProvider>,
    );
    const avatar = screen.getByRole("button", { name: /Bob/ }).querySelector(".rounded-full");
    expect(avatar?.classList.contains("h-8")).toBe(true);
    expect(avatar?.classList.contains("w-8")).toBe(true);
  });
});
