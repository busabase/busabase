import { describe, expect, it, vi } from "vitest";
import { FileSizeLimitError, readResponseWithLimit } from "./read-response-with-limit";

const streamedResponse = (chunks: number[], contentLength?: string) => {
  const cancelled = vi.fn();
  let chunkIndex = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (chunkIndex === chunks.length) {
        controller.close();
        return;
      }
      const chunkSize = chunks[chunkIndex++];
      controller.enqueue(new Uint8Array(chunkSize).fill(chunkIndex));
    },
    cancel: cancelled,
  });
  return {
    response: new Response(stream, {
      headers: contentLength === undefined ? {} : { "content-length": contentLength },
    }),
    cancelled,
  };
};

describe("readResponseWithLimit", () => {
  it("combines streamed chunks up to and including the exact byte limit", async () => {
    const { response, cancelled } = streamedResponse([2, 3]);
    const bytes = await readResponseWithLimit(response, 5);
    expect(Array.from(new Uint8Array(bytes))).toEqual([1, 1, 2, 2, 2]);
    expect(cancelled).not.toHaveBeenCalled();
  });

  it("cancels a declared oversized body without reading any bytes", async () => {
    const { response, cancelled } = streamedResponse([2, 2], "100");
    const getReader = vi.spyOn(response.body!, "getReader");
    await expect(readResponseWithLimit(response, 5)).rejects.toMatchObject({
      name: "FileSizeLimitError",
      maxBytes: 5,
      receivedBytes: 100,
    });
    expect(getReader).not.toHaveBeenCalled();
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it.each([undefined, "1", "garbage"])(
    "cancels when the actual stream exceeds the limit despite Content-Length %s",
    async (contentLength) => {
      const { response, cancelled } = streamedResponse([3, 3, 100], contentLength);
      await expect(readResponseWithLimit(response, 5)).rejects.toMatchObject({
        maxBytes: 5,
        receivedBytes: 6,
      });
      expect(cancelled).toHaveBeenCalledOnce();
      expect(response.body?.locked).toBe(false);
    },
  );

  it("does not fall back to an unbounded arrayBuffer when no stream is available", async () => {
    const response = new Response(null);
    const arrayBuffer = vi.spyOn(response, "arrayBuffer");
    await expect(readResponseWithLimit(response, 5)).rejects.toThrow("readable body");
    expect(arrayBuffer).not.toHaveBeenCalled();
  });

  it("rejects a stream that errors and releases its lock", async () => {
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new Error("read failed"));
        },
      }),
    );
    await expect(readResponseWithLimit(response, 5)).rejects.toThrow("read failed");
    expect(response.body?.locked).toBe(false);
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY, 1.5])(
    "rejects invalid limit %s",
    async (maxBytes) => {
      const { response } = streamedResponse([2]);
      await expect(readResponseWithLimit(response, maxBytes)).rejects.toBeInstanceOf(RangeError);
    },
  );

  it("uses a distinct size-limit error type", () => {
    expect(new FileSizeLimitError(5, 6)).toBeInstanceOf(Error);
    expect(new FileSizeLimitError(5, 6).name).toBe("FileSizeLimitError");
  });
});
