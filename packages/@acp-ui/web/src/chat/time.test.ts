import { describe, expect, it } from "vitest";
import { chatDateGroup, formatChatDateTime, formatChatTime } from "./time";

const now = new Date(2027, 0, 2, 0, 30);
const at = (...parts: [number, number, number, number, number]) => new Date(...parts);

describe("time in a chat", () => {
  it("counts back from now, and never forward", () => {
    const ago = (seconds: number) => formatChatTime(new Date(+now - seconds * 1_000), "en", +now);
    expect(ago(20)).toBe("now");
    expect(ago(5 * 60)).toBe("5 min. ago");
    expect(ago(3 * 3_600)).toBe("3 hr. ago");
    expect(ago(86_400)).toBe("yesterday");
    expect(ago(-30)).toBe("now");
  });

  it("calls a day by its name on the calendar, as the list's headings do", () => {
    // 47 hours before Saturday 20:00 is Thursday: not yesterday, though two full days have not passed.
    const evening = new Date(2027, 0, 2, 20, 0);
    const thursday = at(2026, 11, 31, 21, 0);
    expect(chatDateGroup(thursday, evening)).toBe("earlier");
    expect(formatChatTime(thursday, "en", +evening)).toBe("2 days ago");
    expect(formatChatTime(at(2027, 0, 1, 9, 0), "en", +evening)).toBe("yesterday");
  });

  it("speaks the viewer's language", () => {
    expect(formatChatTime(new Date(+now - 300_000), "zh-CN", +now)).toBe("5分钟前");
  });

  it("stays quiet about a date it cannot read", () => {
    expect(formatChatTime("nonsense")).toBe("");
    expect(formatChatDateTime("nonsense")).toBe("");
  });

  it("groups by calendar day, not by hours passed", () => {
    expect(chatDateGroup(at(2027, 0, 2, 0, 1), now)).toBe("today");
    // 40 minutes ago, but on the other side of midnight.
    expect(chatDateGroup(at(2027, 0, 1, 23, 50), now)).toBe("yesterday");
    expect(chatDateGroup(at(2027, 0, 1, 0, 0), now)).toBe("yesterday");
    expect(chatDateGroup(at(2026, 11, 31, 23, 59), now)).toBe("earlier");
  });
});
