import type * as acp from "@agentclientprotocol/sdk";
import { ORPCError } from "@orpc/server";

export const CONSUMER_PROMPT_IMAGE_BYTES = 10 * 1024 * 1024;
export const CONSUMER_PROMPT_IMAGE_COUNT = 4;
const imageTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

/** Preserve ACP content order and fail before dispatch instead of dropping media. */
export function validateConsumerPrompt(
  prompt: readonly acp.ContentBlock[],
  capabilities: acp.PromptCapabilities | null,
): acp.ContentBlock[] {
  let imageBytes = 0;
  let imageCount = 0;
  for (const block of prompt) {
    if (block.type === "text" || block.type === "resource_link") continue;
    if (block.type !== "image")
      throw new ORPCError("BAD_REQUEST", {
        message: "This Router consumer accepts text and supported image attachments only.",
      });
    if (capabilities?.image !== true)
      throw new ORPCError("PRECONDITION_FAILED", {
        message: "This native session has not confirmed image support. The image was not sent.",
      });
    imageCount++;
    if (!imageTypes.has(block.mimeType))
      throw new ORPCError("BAD_REQUEST", {
        message: "Use a PNG, JPEG, WebP or GIF image.",
      });
    if (
      !block.data ||
      block.data.length > Math.ceil(CONSUMER_PROMPT_IMAGE_BYTES / 3) * 4 ||
      block.data.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(block.data)
    )
      throw new ORPCError("BAD_REQUEST", { message: "Image data is invalid or too large." });
    const bytes = Buffer.from(block.data, "base64");
    if (bytes.toString("base64") !== block.data)
      throw new ORPCError("BAD_REQUEST", { message: "Image data must be canonical base64." });
    imageBytes += bytes.byteLength;
    if (imageCount > CONSUMER_PROMPT_IMAGE_COUNT || imageBytes > CONSUMER_PROMPT_IMAGE_BYTES)
      throw new ORPCError("BAD_REQUEST", {
        message: "Send up to four images totaling no more than 10 MiB.",
      });
  }
  return [...prompt];
}
