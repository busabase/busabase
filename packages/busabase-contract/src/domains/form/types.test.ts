import { describe, expect, it } from "vitest";
import {
  CreateFormInputSchema,
  FormShareInputSchema,
  FormShareSchema,
  FormVOSchema,
  UpdateFormInputSchema,
} from "./types";

describe("Form collection limit", () => {
  it.each(["direct", "review"] as const)(
    "preserves %s submission mode in quota inputs and stored responses",
    (submissionMode) => {
      const share = { isPublic: true, anonymousSubmit: true, submitLimit: 30_000, submissionMode };
      expect(FormShareInputSchema.parse(share)).toMatchObject(share);
      expect(
        CreateFormInputSchema.parse({
          nodeId: "form-1",
          targetBaseId: "base-1",
          name: "RSVP",
          share,
        }).share,
      ).toMatchObject(share);
      expect(UpdateFormInputSchema.parse({ share }).share).toMatchObject(share);
      expect(FormShareSchema.parse({ ...share, submitLimit: 50_000 })).toMatchObject({
        submissionMode,
        submitLimit: 50_000,
      });
    },
  );

  it.each([1, 30_000])("accepts %s submissions when creating or updating a form", (submitLimit) => {
    const share = { isPublic: true, anonymousSubmit: true, submitLimit };
    expect(FormShareSchema.parse(share).submitLimit).toBe(submitLimit);
    expect(
      CreateFormInputSchema.parse({ nodeId: "form-1", targetBaseId: "base-1", name: "RSVP", share })
        .share.submitLimit,
    ).toBe(submitLimit);
    expect(UpdateFormInputSchema.parse({ share }).share?.submitLimit).toBe(submitLimit);
  });

  it.each([0, -1, 1.5, 30_001, 50_000, 2_147_483_647])(
    "rejects %s submissions at both write boundaries",
    (submitLimit) => {
      const share = { isPublic: true, anonymousSubmit: true, submitLimit };
      expect(FormShareInputSchema.safeParse(share).success).toBe(false);
      expect(
        CreateFormInputSchema.safeParse({
          nodeId: "form-1",
          targetBaseId: "base-1",
          name: "RSVP",
          share,
        }).success,
      ).toBe(false);
      expect(UpdateFormInputSchema.safeParse({ share }).success).toBe(false);
    },
  );

  it.each([0, -1, 1.5, 2_147_483_648])("rejects malformed stored quotas of %s", (submitLimit) => {
    expect(FormShareSchema.safeParse({ submitLimit }).success).toBe(false);
  });

  it("reads a stored 50,000 quota without allowing it as a new configuration", () => {
    const share = { isPublic: true, anonymousSubmit: true, submitLimit: 50_000 };
    const stored = FormVOSchema.parse({
      id: "form-1",
      nodeId: "node-1",
      spaceId: "space-1",
      targetBaseId: "base-1",
      name: "Existing form",
      description: "",
      bindings: [],
      page: {},
      share,
      submissionCount: 12,
      status: "active",
      createdBy: "owner",
      createdAt: "2026-12-08T00:00:00.000Z",
      updatedAt: "2026-12-08T00:00:00.000Z",
    });
    expect(stored.share.submitLimit).toBe(50_000);
    expect(UpdateFormInputSchema.parse({ name: "Renamed" })).toEqual({ name: "Renamed" });
    expect(UpdateFormInputSchema.safeParse({ share }).success).toBe(false);
  });

  it("keeps unlimited collection available without an artificial numeric quota", () => {
    expect(
      FormShareSchema.parse({ isPublic: true, anonymousSubmit: true }).submitLimit,
    ).toBeUndefined();
  });
});
