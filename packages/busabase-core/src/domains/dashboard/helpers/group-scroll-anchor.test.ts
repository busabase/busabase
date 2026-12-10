import { describe, expect, it } from "vitest";
import { anchoredScrollTop, type ScrollAnchorItem } from "./group-scroll-anchor";

const H = 40; // group header / footer
const R = 36; // record row

const header = (id: string): ScrollAnchorItem => ({ key: `group:${id}`, size: H });
const footer = (id: string): ScrollAnchorItem => ({ key: `footer:${id}`, size: H });
const rows = (id: string, count: number): ScrollAnchorItem[] =>
  Array.from({ length: count }, (_, index) => ({ key: `${id}:${index}`, size: R }));

describe("anchoredScrollTop", () => {
  it("leaves the position alone when nothing above the viewport changed", () => {
    const items = [header("a"), ...rows("a", 5), header("b"), ...rows("b", 5)];
    expect(
      anchoredScrollTop({
        previousItems: items,
        nextItems: [...items],
        previousMargin: 100,
        nextMargin: 100,
        scrollTop: 400,
      }),
    ).toBeNull();
  });

  it("does nothing when the list itself is not scrolled into", () => {
    const previousItems = [header("a"), header("b")];
    const nextItems = [header("a"), ...rows("a", 3), header("b")];
    expect(
      anchoredScrollTop({
        previousItems,
        nextItems,
        previousMargin: 100,
        nextMargin: 100,
        scrollTop: 100,
      }),
    ).toBeNull();
    expect(
      anchoredScrollTop({
        previousItems,
        nextItems,
        previousMargin: 100,
        nextMargin: 100,
        scrollTop: 20,
      }),
    ).toBeNull();
  });

  it("moves down by exactly the rows inserted above the anchor", () => {
    // Reading inside group b, 10px below its first row; group a then loads 3 rows.
    const previousItems = [header("a"), header("b"), ...rows("b", 20)];
    const nextItems = [header("a"), ...rows("a", 3), header("b"), ...rows("b", 20)];
    const offsetIntoB = H + H + 4 * R + 10; // header a, header b, four rows, 10px
    expect(
      anchoredScrollTop({
        previousItems,
        nextItems,
        previousMargin: 100,
        nextMargin: 100,
        scrollTop: 100 + offsetIntoB,
      }),
    ).toBe(100 + offsetIntoB + 3 * R);
  });

  it("anchors on the closest surviving item when the loading footer disappears", () => {
    // Viewport top is inside the footer of group a; it vanishes as its page lands.
    const previousItems = [header("a"), footer("a"), header("b"), ...rows("b", 5)];
    const nextItems = [header("a"), ...rows("a", 2), header("b"), ...rows("b", 5)];
    // 10px into the footer: the surviving anchor is header a (start 0, unchanged).
    expect(
      anchoredScrollTop({
        previousItems,
        nextItems,
        previousMargin: 0,
        nextMargin: 0,
        scrollTop: H + 10,
      }),
    ).toBeNull();
    // Further down, inside header b: header b moved by the rows that arrived.
    const intoB = H + H + 6; // header a, footer a, 6px into header b
    expect(
      anchoredScrollTop({
        previousItems,
        nextItems,
        previousMargin: 0,
        nextMargin: 0,
        scrollTop: intoB,
      }),
    ).toBe(H + 2 * R + 6);
  });

  it("falls back to the previous surviving item when the anchor row is removed", () => {
    // Group a loses row a:0 above the viewport and the row a:3 under it is
    // deleted too. The viewport top is inside a:3, which no longer exists, so the
    // anchor is a:2 and the position moves up by the one row removed above it.
    const previousItems = [header("a"), ...rows("a", 5)];
    const nextItems = previousItems.filter((item) => item.key !== "a:0" && item.key !== "a:3");
    const result = anchoredScrollTop({
      previousItems,
      nextItems,
      previousMargin: 0,
      nextMargin: 0,
      scrollTop: H + 3 * R + 5, // 5px into a:3
    });
    // a:2 started at H + 2R and now starts at H + R. The 5px + one row of the
    // removed a:3 above it is kept relative to the anchor.
    expect(result).toBe(H + R + (R + 5));
  });

  it("follows a changed list margin", () => {
    const previousItems = [header("a"), ...rows("a", 6)];
    const nextItems = [header("z"), header("a"), ...rows("a", 6)];
    const result = anchoredScrollTop({
      previousItems,
      nextItems,
      previousMargin: 100,
      nextMargin: 120,
      scrollTop: 100 + H + R + 8,
    });
    expect(result).toBe(120 + H + (H + R + 8));
  });

  it("returns null when no previous item survives", () => {
    expect(
      anchoredScrollTop({
        previousItems: [header("a"), ...rows("a", 3)],
        nextItems: [header("b"), ...rows("b", 3)],
        previousMargin: 0,
        nextMargin: 0,
        scrollTop: H + R,
      }),
    ).toBeNull();
  });
});
