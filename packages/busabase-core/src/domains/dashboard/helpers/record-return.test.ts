import { describe, expect, it } from "vitest";
import { recordDestinations } from "./record-return";

describe("record window destinations", () => {
  const search =
    "space=acme&recordFind=Tokyo&recordPage=3&recordPageSize=25&fromView=clients&layout=billing&record=r1";
  it("keeps the collection query and separates viewing the row from closing it", () => {
    const targets = recordDestinations("crm", "r1", "clients", search, false);
    const collectionQuery = "space=acme&recordFind=Tokyo&recordPage=3&recordPageSize=25";
    expect(targets.collection).toBe(`/base/crm/clients?${collectionQuery}`);
    expect(targets.dialog).toBe(`${targets.collection}&record=r1&layout=billing`);
    expect(targets.page).toBe(`/base/crm/r1?${collectionQuery}&fromView=clients&layout=billing`);
    expect(targets.edit).toBe(
      `/base/crm/r1/edit?${collectionQuery}&fromView=clients&layout=billing`,
    );
  });
  it("drops stale find, view and page state when falling back to the default view", () => {
    const targets = recordDestinations(
      "crm",
      "r1",
      null,
      `${search}&recordFindField=name&recordFindScope=old`,
      true,
    );
    expect(targets.collection).toBe("/base/crm?space=acme&recordPageSize=25");
    expect(targets.dialog).toBe(`${targets.collection}&record=r1&layout=billing`);
  });
  it("can collapse a direct record link over the Base's default view", () => {
    const targets = recordDestinations("crm", "r1", null, "", false);
    expect(targets.dialog).toBe("/base/crm?record=r1");
    expect(targets.collection).toBe("/base/crm");
  });
});
