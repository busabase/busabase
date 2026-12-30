import { describe, expect, it } from "vitest";
import { pickDateLocale, pickDeviceLocale, readIosLanguage } from "./device-locale";

describe("pickDeviceLocale", () => {
  it("follows the device, and what dates are written in when it does not say", () => {
    expect(pickDeviceLocale("zh_CN", "en-US")).toBe("zh-CN");
    expect(pickDeviceLocale("en_US", "zh-Hans-CN")).toBe("en");
    expect(pickDeviceLocale(undefined, "zh-Hans-CN")).toBe("zh-CN");
    expect(pickDeviceLocale(undefined, "de-DE")).toBe("en");
    expect(pickDeviceLocale(undefined, undefined)).toBe("en");
  });
});

describe("readIosLanguage", () => {
  const phone = (settings: Record<string, unknown>) =>
    pickDeviceLocale(
      readIosLanguage((key) => settings[key]),
      "en-CN",
    );

  it("is what the iPhone is set to, although iOS says English to the app", () => {
    expect(phone({ AppleLanguages: ["zh-Hans-CN", "en-CN"], AppleLocale: "zh_CN" })).toBe("zh-CN");
    expect(phone({ AppleLocale: "zh_CN" })).toBe("zh-CN");
    // In English in China, and an iPhone that says nothing.
    expect(phone({ AppleLanguages: ["en-CN"], AppleLocale: "zh_CN" })).toBe("en");
    expect(phone({})).toBe("en");
  });
});

describe("pickDateLocale", () => {
  it("is the app's language, written the way the phone writes it when that is the same one", () => {
    expect(pickDateLocale("zh-CN", "en-CN")).toBe("zh-CN");
    expect(pickDateLocale("en", "zh-Hans-CN")).toBe("en");
    expect(pickDateLocale("en", "de-DE")).toBe("en");
    expect(pickDateLocale("en", "en-GB")).toBe("en-GB");
    expect(pickDateLocale("zh-CN", "zh-Hans-SG")).toBe("zh-Hans-SG");
  });
});
