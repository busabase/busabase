import { afterEach, describe, expect, it, vi } from "vitest";
import { claimFolderModeIntro, FOLDER_MODE_INTRO_STORAGE_KEY } from "./folder-mode-intro";

const memoryStorage = (): Storage => {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key);
    },
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("claimFolderModeIntro", () => {
  it("answers yes once per browser, then no", () => {
    const storage = memoryStorage();
    vi.stubGlobal("window", { localStorage: storage });

    expect(claimFolderModeIntro()).toBe(true);
    expect(storage.getItem(FOLDER_MODE_INTRO_STORAGE_KEY)).toBe("1");
    expect(claimFolderModeIntro()).toBe(false);
    expect(claimFolderModeIntro()).toBe(false);
  });

  it("stays quiet when storage throws instead of showing the tip every time", () => {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => {
          throw new Error("denied");
        },
      },
    });

    expect(claimFolderModeIntro()).toBe(false);
  });
});
