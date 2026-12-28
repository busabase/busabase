import { describe, expect, it } from "vitest";
import { pickDeviceLocale } from "./device-locale";

describe("pickDeviceLocale", () => {
  it("follows the device, and what dates are written in when it does not say", () => {
    expect(pickDeviceLocale("zh_CN", "en-US")).toBe("zh-CN");
    expect(pickDeviceLocale("en_US", "zh-Hans-CN")).toBe("en");
    expect(pickDeviceLocale(undefined, "zh-Hans-CN")).toBe("zh-CN");
    expect(pickDeviceLocale(undefined, "de-DE")).toBe("en");
    expect(pickDeviceLocale(undefined, undefined)).toBe("en");
  });
});
