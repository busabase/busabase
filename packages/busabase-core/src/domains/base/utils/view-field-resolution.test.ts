import type { BaseFieldVO } from "busabase-contract/types";
import { describe, expect, it } from "vitest";
import { resolveCoverField } from "./view-field-resolution";

const field = (slug: string, type: BaseFieldVO["type"]) => ({ slug, type }) as BaseFieldVO;

describe("resolveCoverField", () => {
  const skill = field("playbook", "skill");
  const drive = field("docs", "drive");

  it("never takes a card's cover from a skill column", () => {
    expect(resolveCoverField(null, [skill], undefined)).toBeNull();
    expect(resolveCoverField(null, [skill], "playbook")).toBeNull();
    expect(resolveCoverField(null, [skill, drive], undefined)).toBe(drive);
  });
});
