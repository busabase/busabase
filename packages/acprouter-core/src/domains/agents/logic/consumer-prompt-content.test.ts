import type * as acp from "@agentclientprotocol/sdk";
import { describe, expect, it } from "vitest";
import { CONSUMER_PROMPT_IMAGE_BYTES, validateConsumerPrompt } from "./consumer-prompt-content";

const image: acp.ContentBlock = {
  type: "image",
  data: Buffer.from("inline-image-bytes").toString("base64"),
  mimeType: "image/png",
};

describe("consumer native prompt content", () => {
  it("preserves text and inline-image order and exact media data", () => {
    const prompt: acp.ContentBlock[] = [
      { type: "text", text: "Inspect this image" },
      image,
      { type: "text", text: "Then describe its shapes" },
    ];
    expect(validateConsumerPrompt(prompt, { image: true })).toEqual(prompt);
  });

  it.each([null, {}, { image: false }])(
    "rejects media without affirmative native capability %j",
    (capabilities) => {
      expect(() => validateConsumerPrompt([image], capabilities)).toThrow(
        "not confirmed image support",
      );
    },
  );

  it("rejects unsupported formats and malformed base64 instead of dropping content", () => {
    for (const block of [
      { ...image, mimeType: "image/svg+xml" },
      { ...image, data: "not base64" },
      { ...image, data: "Zh==" },
    ])
      expect(() => validateConsumerPrompt([block], { image: true })).toThrow();
  });

  it("rejects excessive image count and aggregate decoded bytes", () => {
    expect(() =>
      validateConsumerPrompt(
        Array.from({ length: 5 }, () => image),
        { image: true },
      ),
    ).toThrow("up to four images");
    const data = Buffer.alloc(CONSUMER_PROMPT_IMAGE_BYTES / 2 + 1).toString("base64");
    expect(() =>
      validateConsumerPrompt(
        [
          { ...image, data },
          { ...image, data },
        ],
        { image: true },
      ),
    ).toThrow("10 MiB");
  });

  it("does not invent an audio fallback", () => {
    expect(() =>
      validateConsumerPrompt([{ type: "audio", data: "Zg==", mimeType: "audio/wav" }], {
        image: true,
      }),
    ).toThrow("supported image attachments only");
  });
});
