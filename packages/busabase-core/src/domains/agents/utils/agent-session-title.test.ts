import {
  AGENT_SESSION_TITLE_MAX,
  RenameAgentSessionInputSchema,
} from "busabase-contract/domains/agents/types";
import { describe, expect, it } from "vitest";
import {
  agentSessionTitleFromAgent,
  agentSessionTitleFromPerson,
  agentSessionTitleFromPrompt,
} from "./agent-session-title";

const count = (text: string) =>
  [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].length;

describe("agentSessionTitleFromPrompt", () => {
  it.each([
    ["Clean up the leads table", "Clean up the leads table"],
    ["\n\n  把客户表里重复的公司合并  \n\n先列出来给我看", "把客户表里重复的公司合并"],
    ["Fix   the\tprice\u0000 list", "Fix the price list"],
    ["## Weekly **report**\nbody", "Weekly report"],
    ["> - [ ] Check `orders` and [the doc](https://x.test/a)", "Check orders and the doc"],
    ["1. First step\n2. Second", "First step"],
    ["```sql\nselect 1\n```", "select 1"],
    ["---\n***\n===\nReal line", "Real line"],
    ["<context>\nSummarize it\n</context>", "Summarize it"],
    ["![chart](a.png)", "chart"],
    ["Use snake_case_name and 2 * 3 * 4", "Use snake_case_name and 2 * 3 * 4"],
    ["__init__ is *not* _important_", "init is not important"],
    ["...\nreally?", "really?"],
    ["👍", "👍"],
    ["2027 budget", "2027 budget"],
  ])("names %j %j", (prompt, title) => {
    expect(agentSessionTitleFromPrompt(prompt)).toBe(title);
  });

  it.each(["", "  \n\t ", "```\n```", "---"])("finds no title in %j", (prompt) => {
    expect(agentSessionTitleFromPrompt(prompt)).toBeNull();
  });

  it("cuts a long line at the end of a word", () => {
    const title = agentSessionTitleFromPrompt(`${"word ".repeat(30)}end`);
    expect(title).toBe(`${"word ".repeat(12).trim()}…`);
  });

  it("cuts text without spaces at the limit", () => {
    expect(agentSessionTitleFromPrompt("合".repeat(200))).toBe(`${"合".repeat(60)}…`);
  });

  it("never cuts through an emoji or a combined letter, and stays renamable", () => {
    for (const unit of ["👨‍👩‍👧‍👦", "🇨🇳", "e\u0301", "𠮷"]) {
      const title = agentSessionTitleFromPrompt(unit.repeat(200)) ?? "";
      expect(title.endsWith("…")).toBe(true);
      expect(title.slice(0, -1).replaceAll(unit, "")).toBe("");
      expect(count(title)).toBeLessThanOrEqual(61);
      expect(RenameAgentSessionInputSchema.safeParse({ sessionId: "s", title }).success).toBe(true);
    }
  });

  it("stays quick on a hostile paste", () => {
    const started = performance.now();
    for (const unit of ["[", "*a", "_a ", "`", "> ", "<a", "- - "]) {
      agentSessionTitleFromPrompt(unit.repeat(500_000));
    }
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("agentSessionTitleFromAgent", () => {
  it("takes one line of what the agent sent", () => {
    expect(agentSessionTitleFromAgent("  Merge\nduplicate companies ")).toBe(
      "Merge duplicate companies",
    );
  });

  it.each([null, undefined, 3, "", "  ", "New session", "new chat", "Untitled"])(
    "treats %j as no title",
    (title) => {
      expect(agentSessionTitleFromAgent(title)).toBeNull();
    },
  );

  it("holds a long one to what a person may type", () => {
    const title = agentSessionTitleFromAgent("合".repeat(500)) ?? "";
    expect(title).toHaveLength(AGENT_SESSION_TITLE_MAX);
  });
});

it("keeps a person's wording, on one line", () => {
  expect(agentSessionTitleFromPerson(" **Q3**\n pricing ")).toBe("**Q3** pricing");
  expect(agentSessionTitleFromPerson("\u0000")).toBeNull();
});
