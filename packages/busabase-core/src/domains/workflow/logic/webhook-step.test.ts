import { describe, expect, it } from "vitest";
import { buildWorkflowWebhookHeaders } from "./webhook-step";

describe("buildWorkflowWebhookHeaders", () => {
  it("sends the step's headers on top of the defaults", () => {
    const headers = buildWorkflowWebhookHeaders([
      { name: "Authorization", value: "Bearer abc" },
      { name: "Content-Type", value: "application/vnd.api+json" },
    ]);
    expect(headers.authorization).toBe("Bearer abc");
    expect(headers["content-type"]).toBe("application/vnd.api+json");
    expect(headers["user-agent"]).toBe("Busabase-Workflow/1");
  });

  it("skips empty rows and headers the client sets itself", () => {
    const headers = buildWorkflowWebhookHeaders([
      { name: "  ", value: "ignored" },
      { name: "Host", value: "evil.example" },
      { name: "X-Busabase-Event", value: "spoofed" },
    ]);
    expect(Object.keys(headers).sort()).toEqual(["content-type", "user-agent", "x-busabase-event"]);
    expect(headers["x-busabase-event"]).toBe("workflow.step");
  });

  it("adds the signature header only when the step signs, and a step cannot set its own", () => {
    const signed = buildWorkflowWebhookHeaders(
      [{ name: "X-Busabase-Signature", value: "t=1,v1=forged" }],
      "t=1700000000,v1=abc",
    );
    expect(signed["x-busabase-signature"]).toBe("t=1700000000,v1=abc");
    // Without a secret the header is not sent at all, even if the step wrote one.
    const unsigned = buildWorkflowWebhookHeaders([
      { name: "X-Busabase-Signature", value: "t=1,v1=forged" },
    ]);
    expect(unsigned["x-busabase-signature"]).toBeUndefined();
  });

  it("fills {{secrets.NAME}} in header values when it sends, leaving an unknown name as written", () => {
    const headers = buildWorkflowWebhookHeaders(
      [
        { name: "Authorization", value: "Bearer {{ secrets.WECOM_KEY }}" },
        { name: "X-Pair", value: "{{secrets.A_ID}}:{{secrets.A_ID}}" },
        { name: "X-Other", value: "{{secrets.MISSING}}" },
      ],
      undefined,
      { WECOM_KEY: "key-123456", A_ID: "abcd" },
    );
    expect(headers.authorization).toBe("Bearer key-123456");
    expect(headers["x-pair"]).toBe("abcd:abcd");
    expect(headers["x-other"]).toBe("{{secrets.MISSING}}");
  });
});
