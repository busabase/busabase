import { beforeEach, describe, expect, it, vi } from "vitest";

const { platform, sizes, launchImageLibraryAsync, getDocumentAsync } = vi.hoisted(() => ({
  platform: { OS: "android" },
  sizes: new Map<string, number>(),
  launchImageLibraryAsync: vi.fn(),
  getDocumentAsync: vi.fn(),
}));
vi.mock("react-native", () => ({ Platform: platform }));
vi.mock("expo-image-picker", () => ({ launchImageLibraryAsync }));
vi.mock("expo-document-picker", () => ({ getDocumentAsync }));
vi.mock("expo-file-system", () => ({
  File: class {
    constructor(private readonly uri: string) {}
    get size() {
      return sizes.get(this.uri) ?? 0;
    }
  },
}));

const { pickDocument, pickPhoto } = await import("./pick-files");

const photo = {
  uri: "file:///cache/a.png",
  fileName: "site.png",
  mimeType: "image/png",
  fileSize: 39417,
};

describe("picking a file to upload", () => {
  beforeEach(() => {
    platform.OS = "android";
    sizes.clear();
  });

  it("announces the size of the re-compressed copy, not the original photo's", async () => {
    sizes.set(photo.uri, 26621);
    launchImageLibraryAsync.mockResolvedValue({ canceled: false, assets: [photo] });
    expect(await pickPhoto(0.9)).toEqual({
      uri: photo.uri,
      name: "site.png",
      mimeType: "image/png",
      size: 26621,
    });
  });

  it("falls back to the reported size when the file cannot be measured, and in a browser", async () => {
    launchImageLibraryAsync.mockResolvedValue({ canceled: false, assets: [photo] });
    expect((await pickPhoto(1))?.size).toBe(39417);
    platform.OS = "web";
    sizes.set(photo.uri, 1);
    expect((await pickPhoto(1))?.size).toBe(39417);
  });

  it("returns nothing when the reader backs out", async () => {
    launchImageLibraryAsync.mockResolvedValue({ canceled: true, assets: null });
    getDocumentAsync.mockResolvedValue({ canceled: true, assets: null });
    expect(await pickPhoto(1)).toBeNull();
    expect(await pickDocument()).toBeNull();
  });
});
