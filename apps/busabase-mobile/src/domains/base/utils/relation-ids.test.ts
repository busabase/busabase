import type { BaseFieldVO } from "busabase-contract/types";
import { describe, expect, it } from "vitest";
import { collectRelationRecordIds } from "./relation-ids";

const field = (slug: string, type: BaseFieldVO["type"]) =>
  ({ id: `fld_${slug}`, slug, name: slug, type, options: {} }) as unknown as BaseFieldVO;

describe("collectRelationRecordIds", () => {
  it("gathers every linked id across rows once, ignoring non-relation fields", () => {
    const fields = [
      field("title", "text"),
      field("customer", "relation"),
      field("owner", "member"),
    ];
    const ids = collectRelationRecordIds(
      [
        { title: "rec_not_a_link", customer: ["rec_a", "rec_b"], owner: ["usr_1"] },
        { customer: ["rec_b", "rec_c"] },
        // Older payloads stored the array JSON-encoded.
        { customer: '["rec_d"]' },
        undefined,
      ],
      fields,
    );
    expect(ids).toEqual(["rec_a", "rec_b", "rec_c", "rec_d"]);
  });

  it("returns nothing when the Base has no relation field", () => {
    expect(collectRelationRecordIds([{ title: "x" }], [field("title", "text")])).toEqual([]);
  });
});
