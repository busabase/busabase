import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileFetchService } from "./FileFetchService";
import { FileSizeLimitError } from "./read-response-with-limit";

const service = FileFetchService.getInstance();
const fetchFile = vi.fn<typeof fetch>();

beforeEach(() => {
  service.clearCache();
  vi.stubGlobal("fetch", fetchFile);
});

afterEach(() => {
  service.clearCache();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("FileFetchService byte limits", () => {
  it("caches successful bounded responses and reuses them within the same limit", async () => {
    fetchFile.mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3])));
    const first = await service.fetchAsArrayBuffer("/small.svg", 3);
    const second = await service.fetchAsArrayBuffer("/small.svg", 3);
    expect(first).toBe(second);
    expect(first.byteLength).toBe(3);
    expect(fetchFile).toHaveBeenCalledOnce();
    expect(service.isCached("/small.svg")).toBe(true);
  });

  it("does not cache rejected bytes and can retry the same URL", async () => {
    fetchFile
      .mockResolvedValueOnce(new Response(new Uint8Array(6)))
      .mockResolvedValueOnce(new Response(new Uint8Array(2)));
    await expect(service.fetchAsArrayBuffer("/retry.svg", 5)).rejects.toBeInstanceOf(
      FileSizeLimitError,
    );
    expect(service.isCached("/retry.svg")).toBe(false);
    expect((await service.fetchAsArrayBuffer("/retry.svg", 5)).byteLength).toBe(2);
    expect(fetchFile).toHaveBeenCalledTimes(2);
  });

  it("rejects an oversized existing cache entry without refetching or copying it", async () => {
    fetchFile.mockResolvedValueOnce(new Response(new Uint8Array(6)));
    await service.fetchAsArrayBuffer("/cached.svg");
    await expect(service.fetchAsArrayBuffer("/cached.svg", 5)).rejects.toMatchObject({
      maxBytes: 5,
      receivedBytes: 6,
    });
    expect(fetchFile).toHaveBeenCalledOnce();
  });

  it("deduplicates requests with the same byte limit", async () => {
    fetchFile.mockResolvedValueOnce(new Response(new Uint8Array(3)));
    const [first, second] = await Promise.all([
      service.fetchAsArrayBuffer("/concurrent.svg", 5),
      service.fetchAsArrayBuffer("/concurrent.svg", 5),
    ]);
    expect(first).toBe(second);
    expect(fetchFile).toHaveBeenCalledOnce();
  });

  it("never reuses an unbounded in-flight request for a bounded preview", async () => {
    let resolveUnlimited!: (response: Response) => void;
    fetchFile
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveUnlimited = resolve;
          }),
      )
      .mockResolvedValueOnce(new Response(new Uint8Array(6)));
    const unlimited = service.fetchAsArrayBuffer("/mixed.svg");
    await expect(service.fetchAsArrayBuffer("/mixed.svg", 5)).rejects.toBeInstanceOf(
      FileSizeLimitError,
    );
    expect(fetchFile).toHaveBeenCalledTimes(2);
    expect(service.isCached("/mixed.svg")).toBe(false);
    resolveUnlimited(new Response(new Uint8Array(6)));
    expect((await unlimited).byteLength).toBe(6);
  });

  it("does not let a more permissive in-flight request bypass a smaller limit", async () => {
    fetchFile
      .mockResolvedValueOnce(new Response(new Uint8Array(6)))
      .mockResolvedValueOnce(new Response(new Uint8Array(6)));
    const permissive = service.fetchAsArrayBuffer("/different-limits.svg", 10);
    await expect(service.fetchAsArrayBuffer("/different-limits.svg", 5)).rejects.toBeInstanceOf(
      FileSizeLimitError,
    );
    expect((await permissive).byteLength).toBe(6);
    expect(fetchFile).toHaveBeenCalledTimes(2);
  });

  it("keeps the existing unbounded fetch API available", async () => {
    fetchFile.mockResolvedValueOnce(new Response(new Uint8Array([65, 66])));
    expect(await service.fetchAsText("/plain.txt")).toBe("AB");
    expect((await service.fetchAsBlob("/plain.txt")).size).toBe(2);
    expect(fetchFile).toHaveBeenCalledOnce();
  });
});
