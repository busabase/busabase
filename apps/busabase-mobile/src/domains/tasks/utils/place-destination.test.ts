import { describe, expect, it } from "vitest";
import { placeDestination } from "./place-destination";

const place = { nodeId: "nod1", recordId: null, name: "Poster", href: "/doc/poster-ab12" };

describe("placeDestination", () => {
  it("opens a page by its id and a Base by its slug", () => {
    expect(placeDestination(place)).toEqual({
      pathname: "/doc/[nodeId]",
      params: { nodeId: "nod1" },
    });
    expect(placeDestination({ ...place, href: "/base/%E5%AE%A2%E6%88%B7" })).toEqual({
      pathname: "/base/[slug]",
      params: { slug: "客户" },
    });
  });

  it("opens the record, not the Base it is in", () => {
    expect(placeDestination({ ...place, href: "/base/crm/rec1", recordId: "rec1" })).toEqual({
      pathname: "/records/[id]",
      params: { id: "rec1" },
    });
  });

  it("goes nowhere without a page the reader and this app can open", () => {
    expect(placeDestination(null)).toBeNull();
    expect(placeDestination({ ...place, href: null })).toBeNull();
    expect(placeDestination({ ...place, href: "/graph/x" })).toBeNull();
  });
});
