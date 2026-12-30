import { listNodeTypes } from "busabase-contract/domains";
import { describe, expect, it } from "vitest";
import { CORE_LOCALES } from "../../../i18n/locales";
import { coreMessagesEn } from "../../../i18n/messages";
import { parseNodeSkillUrl } from "../../../node-skill-url";
import { renderPromptSegments } from "./agent-prompt-dispatch";
import {
  buildCreateNodePrompts,
  buildNodeAgentPrompts,
  type NodePrompt,
  type NodePromptScope,
} from "./node-agent-prompts";
import { nodeGuide, renderAgentGuide } from "./node-guide";

const HOST = { edition: "cloud", origin: "https://busabase.com", spaceId: "org_acme" } as const;
const BASE = { nodeType: "base", nodeName: "客户", nodeId: "nod_c", spaceId: "org_acme" };
const SCOPES: NodePromptScope[] = [
  { kind: "node" },
  { kind: "record", recordId: "rec_1", recordTitle: "南风" },
  { kind: "field", fieldName: "负责人", fieldSlug: "owner" },
  { kind: "cell", recordId: "rec_1", fieldName: "负责人", fieldSlug: "owner" },
  { kind: "cell", recordId: "rec_1", fieldName: "技能", fieldSlug: "sk", fieldType: "skill" },
];

const segmentsOf = (prompt: NodePrompt) =>
  renderPromptSegments({
    body: prompt.body,
    target: prompt.target,
    footer: prompt.footer,
    guideText: renderAgentGuide(prompt.guide, HOST),
    setupUrl: "https://busabase.com/SETUP_SKILL.md",
    leadIn: "",
    connectionCheck: "",
    fmt: (template) => template,
  });

describe("short node prompts", () => {
  it.each(CORE_LOCALES)("shortens every built-in prompt in every scope (%s)", (locale) => {
    const all = [
      ...listNodeTypes().flatMap(({ type }) => {
        const { scenarios, capabilities } = buildNodeAgentPrompts(
          { ...BASE, nodeType: type },
          locale,
          coreMessagesEn,
        );
        return [...scenarios, ...capabilities];
      }),
      ...SCOPES.flatMap((scope) => {
        const { scenarios, capabilities } = buildNodeAgentPrompts(
          { ...BASE, scope },
          locale,
          coreMessagesEn,
        );
        return [...scenarios, ...capabilities];
      }),
      ...Object.values(buildCreateNodePrompts({ spaceId: "org_acme" }, locale)).flat(),
      ...Object.values(
        buildCreateNodePrompts({ parentNodeId: "nod_f", parentName: "项目" }, locale),
      ).flat(),
    ];
    for (const prompt of all) {
      const [target, task, ...rest] = segmentsOf(prompt);
      expect([target?.kind, task?.kind, rest.length], prompt.key).toEqual(["target", "task", 0]);
      const [lead, address, ...extra] = (target?.text ?? "").split("\n");
      expect(lead).toContain("Busabase");
      expect(extra).toEqual([]);
      const url = new URL(address as string);
      expect(parseNodeSkillUrl(url.pathname, url.searchParams), prompt.key).not.toBeNull();
      // The old target line must not survive next to the new one.
      expect(task?.text).not.toContain("nodeId:");
    }
  });

  it("states the fence in the sentence itself when the scope is narrow", () => {
    expect(nodeGuide({ ...BASE, scope: SCOPES[1] }, "zh-CN").lead).toBe(
      "照这个网址，只处理 Busabase 的 Base「客户」里的一条记录「南风」，其他记录不要动：",
    );
    expect(nodeGuide({ ...BASE, scope: SCOPES[3] }, "en").lead).toContain(
      "Leave everything else alone:",
    );
  });

  it("points a layout prompt opened from a record at the whole Base", () => {
    const layout = buildNodeAgentPrompts(
      { ...BASE, scope: SCOPES[1] },
      "en",
      coreMessagesEn,
    ).scenarios.find((prompt) => prompt.key === "base-record-layout");
    expect(layout?.guide?.target).toEqual({ nodeType: "base", nodeId: "nod_c" });
  });

  it("builds no address from a guessed host", () => {
    const guide = nodeGuide(BASE, "en");
    expect(renderAgentGuide(guide, {})).toBeUndefined();
    expect(
      renderAgentGuide(guide, { edition: "cloud", origin: null, spaceId: "x" }),
    ).toBeUndefined();
    expect(
      renderAgentGuide(
        { ...guide, spaceId: undefined },
        { edition: "cloud", origin: "https://a.b" },
      ),
    ).toBeUndefined();
    expect(
      renderAgentGuide(guide, {
        edition: "desktop",
        origin: "http://localhost:15419",
        spaceId: "x",
      }),
    ).toContain("http://localhost:15419/dashboard/local/base/nod_c.skill");
  });
});
