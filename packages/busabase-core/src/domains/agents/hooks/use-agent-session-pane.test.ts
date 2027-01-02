import { describe, expect, it } from "vitest";
import {
  parseSessionPane,
  SESSION_PANE_DEFAULT_WIDTH,
  SESSION_PANE_MAX_WIDTH,
  SESSION_PANE_MIN_WIDTH,
} from "./use-agent-session-pane";

const closed = { pinned: false, width: SESSION_PANE_DEFAULT_WIDTH };

describe("the remembered session list", () => {
  it("starts closed, and stays closed when what was stored makes no sense", () => {
    for (const stored of [null, "", "{", "null", "[]", '{"pinned":"yes","width":"wide"}'])
      expect(parseSessionPane(stored)).toEqual(closed);
  });

  it("comes back as it was left", () => {
    expect(parseSessionPane('{"pinned":true,"width":340}')).toEqual({ pinned: true, width: 340 });
  });

  it("never comes back too narrow to read or too wide to chat beside", () => {
    expect(parseSessionPane('{"pinned":true,"width":12}').width).toBe(SESSION_PANE_MIN_WIDTH);
    expect(parseSessionPane('{"pinned":true,"width":9000}').width).toBe(SESSION_PANE_MAX_WIDTH);
  });
});
