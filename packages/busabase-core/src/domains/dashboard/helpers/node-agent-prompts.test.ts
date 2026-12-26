import { describe, expect, it } from "vitest";
import type { CoreLocale } from "../../../i18n";
import { dashboardDe } from "../../../i18n/de";
import { dashboardEs } from "../../../i18n/es";
import { dashboardFr } from "../../../i18n/fr";
import { dashboardJa } from "../../../i18n/ja";
import { dashboardKo } from "../../../i18n/ko";
import type { CoreI18nMessages } from "../../../i18n/messages";
import { coreMessagesEn } from "../../../i18n/messages";
import { dashboardPt } from "../../../i18n/pt";
import { dashboardVi } from "../../../i18n/vi";
import { dashboardZhCN } from "../../../i18n/zh-CN";
import { dashboardZhTW } from "../../../i18n/zh-TW";
import {
  buildCreateNodePrompts,
  buildNodeAgentPrompts,
  type NodePromptContext,
  stripTargetPlaceholderLines,
} from "./node-agent-prompts";

/**
 * Scoping of the Agent-prompt set.
 *
 * The dialog is one component reused at four widths, so the ONLY thing that
 * distinguishes them is what `buildNodeAgentPrompts` returns: how the target
 * line names the thing, which curated scenarios apply, and which operations are
 * still meaningful. Getting that wrong is invisible in the UI — every scope
 * renders a plausible-looking list — so it is pinned here.
 *
 * The load-bearing case is `cell`: it is the intersection of `field` and
 * `record`, and the failure mode is silently offering it one of their prompt
 * sets ("clean up this column") while the user believes they pointed at one value.
 */

const BASE_CONTEXT: NodePromptContext = {
  nodeId: "nod_base_blog",
  nodeName: "Posts",
  nodeType: "base",
  spaceId: "local",
};

/** What `TARGET_LINE.en` renders for `BASE_CONTEXT` — the sentence every prompt,
 * curated or custom, has to open with unless the author placed it themselves. */
const TARGET_LINE_EN =
  'Target: the Busabase Base "Posts" (nodeId: nod_base_blog), in space "local" (spaceId: local).';

const build = (scope?: NodePromptContext["scope"]) =>
  buildNodeAgentPrompts({ ...BASE_CONTEXT, scope }, "en", coreMessagesEn);

const FIELD = { fieldName: "Title", fieldSlug: "title", fieldType: "text" } as const;
const RECORD = { recordId: "rec_1", recordTitle: "Launch plan" } as const;

describe("buildNodeAgentPrompts scoping", () => {
  it("keeps structured node target metadata for built-in, custom, and capability prompts", () => {
    const { scenarios, capabilities } = buildNodeAgentPrompts(
      {
        ...BASE_CONTEXT,
        customPrompts: [{ key: "review", label: "Review", body: "Read every record" }],
      },
      "en",
      coreMessagesEn,
    );
    expect(scenarios.some((prompt) => prompt.source === "custom-scenario")).toBe(true);
    for (const prompt of [...scenarios, ...capabilities]) {
      expect(prompt.nodeTarget).toEqual({
        nodeId: BASE_CONTEXT.nodeId,
        nodeName: BASE_CONTEXT.nodeName,
        nodeType: BASE_CONTEXT.nodeType,
      });
    }
  });
  it("names the whole node and offers the node's own scenarios by default", () => {
    const { scenarios, capabilities } = build();
    expect(scenarios.map((prompt) => prompt.key)).toContain("base-bulk-import");
    for (const prompt of scenarios) {
      expect(prompt.body).toContain('the Busabase Base "Posts" (nodeId: nod_base_blog)');
      expect(prompt.body).not.toContain("ONE field only");
      expect(prompt.body).not.toContain("ONE record only");
      expect(prompt.body).not.toContain("ONE value only");
    }
    // Unscoped keeps the generic node-tree operations.
    expect(capabilities.map((prompt) => prompt.key)).toContain("node_move");
  });

  it("field scope pins the column and drops node-tree operations", () => {
    const { scenarios, capabilities } = build({ kind: "field", ...FIELD });
    expect(scenarios.map((prompt) => prompt.key)).toEqual([
      "field-clean-values",
      "field-fill-blanks",
      "field-audit",
      "field-redesign",
    ]);
    expect(scenarios[0]?.body).toContain(
      'Work on ONE field only: "Title" (fieldSlug: title, type: text)',
    );
    const kinds = capabilities.map((prompt) => prompt.key);
    expect(kinds).not.toContain("node_move");
    expect(kinds).toContain("record_update");
  });

  it("record scope pins the row and keeps only record operations", () => {
    const { scenarios, capabilities } = build({ kind: "record", ...RECORD });
    expect(scenarios.map((prompt) => prompt.key)).toEqual([
      "record-read",
      "record-complete",
      "record-rewrite",
      "record-explain",
      "base-record-layout",
    ]);
    expect(scenarios[0]?.body).toContain(
      'Work on ONE record only: "Launch plan" (recordId: rec_1)',
    );
    for (const prompt of capabilities) {
      expect(prompt.key.startsWith("record_")).toBe(true);
    }
  });

  // The one that is easy to get wrong.
  it("a skill cell offers what a Skill node does, plus writing one for this record", () => {
    const { scenarios } = build({ kind: "cell", ...RECORD, ...FIELD, fieldType: "skill" });
    const nodeKeys = buildNodeAgentPrompts(
      { ...BASE_CONTEXT, nodeType: "skill" },
      "en",
      coreMessagesEn,
    ).scenarios.map((prompt) => prompt.key);
    const keys = scenarios.map((prompt) => prompt.key);
    expect(keys).toEqual([...nodeKeys, "skill-cell-write"]);
    // Every body names the one record it may touch.
    for (const { body } of scenarios) expect(body).toContain(RECORD.recordId);
  });

  it("adds the column's custom prompts to a skill cell, and to no other cell", () => {
    const customPrompts = [{ key: "accept", label: "Run acceptance", body: "Walk the list." }];
    const keysFor = (fieldType: string) =>
      buildNodeAgentPrompts(
        { ...BASE_CONTEXT, customPrompts, scope: { kind: "cell", ...RECORD, ...FIELD, fieldType } },
        "en",
        coreMessagesEn,
      ).scenarios;
    const custom = keysFor("skill").find((prompt) => prompt.key === "custom:accept");
    expect(custom?.body).toContain("Walk the list.");
    // One list for the column; the target line is what makes it this record's.
    expect(custom?.body).toContain(RECORD.recordId);
    expect(custom?.body).toContain(FIELD.fieldSlug);
    expect(keysFor("text").some((prompt) => prompt.source === "custom-scenario")).toBe(false);
  });

  it("cell scope pins BOTH coordinates and narrows to updating a value", () => {
    const { scenarios, capabilities } = build({ kind: "cell", ...RECORD, ...FIELD });

    expect(scenarios.map((prompt) => prompt.key)).toEqual([
      "cell-rewrite",
      "cell-derive",
      "cell-explain",
    ]);
    const body = scenarios[0]?.body ?? "";
    expect(body).toContain('the "Title" field (fieldSlug: title, type: text)');
    expect(body).toContain('the record "Launch plan" (recordId: rec_1)');
    // Both fences, so the agent cannot read it as "the column" or "the row".
    expect(body).toContain("Do not touch any other field of this record");
    expect(body).toContain("do not touch this field on any other record");

    // Creating or deleting a record is a different scope wearing the same word.
    expect(capabilities.map((prompt) => prompt.key)).toEqual(["record_update"]);
  });

  /**
   * Scenario keys declared `intent: "read-only"`. `NodePrompt` deliberately does
   * not carry `intent` (the renderer has no use for it once the footer is
   * built), so the tests name them.
   */
  const MUTATION_EXEMPT = new Set([
    "base-find",
    "base-summarize",
    "field-audit",
    "record-read",
    "record-explain",
    "cell-explain",
  ]);

  it("keeps the merge-policy guidance on mutating scenarios and every capability", () => {
    for (const scope of [
      undefined,
      { kind: "field", ...FIELD } as const,
      { kind: "record", ...RECORD } as const,
      { kind: "cell", ...RECORD, ...FIELD } as const,
    ]) {
      const { scenarios, capabilities } = build(scope);
      // Named rather than positional. This used to assert on `scenarios[0]`,
      // which passed only because the first entry happened to be a mutating one
      // — so the day a read-only scenario was promoted to the top of a list, the
      // test failed without a single mutating prompt having lost its guidance.
      const mutating = scenarios.filter((prompt) => !MUTATION_EXEMPT.has(prompt.key));
      expect(mutating.length).toBeGreaterThan(0);
      for (const prompt of mutating) {
        expect(prompt.body).toContain("don't choose a merge policy yourself");
      }
      for (const prompt of capabilities) {
        expect(prompt.body).toContain("don't choose a merge policy yourself");
      }
    }
  });

  it("leaves the merge-policy line OFF read-only scenarios, so 'read-only' means it", () => {
    const { scenarios } = build();
    const readOnly = scenarios.filter((prompt) => MUTATION_EXEMPT.has(prompt.key));
    expect(readOnly.map((prompt) => prompt.key)).toEqual(["base-find", "base-summarize"]);
    for (const prompt of readOnly) {
      expect(prompt.body).not.toContain("don't choose a merge policy yourself");
    }
  });
});

/**
 * Every node type has to offer USING the thing, not only maintaining it.
 *
 * This list was maintenance-only for its whole life, and the Skill node made it
 * obvious: its single scenario was "Improve this skill", so the one node type
 * that exists to BE run offered no way to run it. The same shape was in the
 * others — a Doc you could redraft but not ask, a Drive you could reorganise but
 * not search, a Base you could summarise but not query, an AirApp you could
 * modify but not understand.
 *
 * Pinned by key, because the failure mode is silent: a list with the "use it"
 * entry deleted still renders, still looks complete, and just quietly sends
 * everyone back to editing.
 */
describe("using the node, not only maintaining it", () => {
  const scenarioKeys = (nodeType: string) =>
    buildNodeAgentPrompts(
      { nodeId: "nod_x", nodeName: "X", nodeType, spaceId: "local" },
      "en",
      coreMessagesEn,
    ).scenarios.map((prompt) => prompt.key);

  it.each([
    ["skill", "skill-run"],
    ["doc", "doc-ask"],
    ["drive", "drive-find"],
    ["base", "base-find"],
    ["airapp", "airapp-explain"],
  ])("%s offers %s", (nodeType, expectedKey) => {
    expect(scenarioKeys(nodeType)).toContain(expectedKey);
  });

  it("puts running a Skill first, because that is what the list is opened for", () => {
    // Not just present — first. The Skill node opens straight onto this list
    // (its detail view leads with the Agent-prompts tab), and the first entry is
    // the one already selected when it renders.
    expect(scenarioKeys("skill")[0]).toBe("skill-run");
  });

  it("still offers improving a Skill, for the person who authored it", () => {
    expect(scenarioKeys("skill")).toContain("skill-improve");
  });

  it("offers to make a Skill's overview page, pointing the agent at the skill-readme guide", () => {
    for (const locale of ["en", "zh-CN"] as const) {
      const prompt = buildNodeAgentPrompts(
        { nodeId: "nod_x", nodeName: "X", nodeType: "skill", spaceId: "local" },
        locale,
        coreMessagesEn,
      ).scenarios.find((entry) => entry.key === "skill-overview-page");
      expect(prompt?.intent).toBe("change");
      expect(prompt?.body).toContain("README.html");
      expect(prompt?.body).toContain("skill-readme");
      expect(prompt?.body).toContain("busabase_guide");
      expect(prompt?.body).toContain("busabase-cli guide skill-readme");
    }
  });
});

const DOC_CONTEXT: NodePromptContext = {
  nodeId: "nod_doc_launch",
  nodeName: "Launch brief",
  nodeType: "doc",
  spaceId: "spc_acme",
  spaceName: "Acme",
};

const LOCALE_EXPECTATIONS: Record<
  CoreLocale,
  {
    messages: CoreI18nMessages;
    label: string;
    readInFull: string;
    readOnly: string;
    ready: string;
    replyLanguage: string;
    approvalInstruction: string;
    contentGroup: string;
  }
> = {
  en: {
    messages: coreMessagesEn,
    label: "Read doc",
    readInFull: "Read this document's current content in full",
    readOnly: "do not modify the document, create a ChangeRequest, or merge anything",
    ready: "briefly confirm that you are ready",
    replyLanguage: "Reply to me in English",
    approvalInstruction: "Submit the change as a ChangeRequest",
    contentGroup: "Content",
  },
  "zh-CN": {
    messages: dashboardZhCN,
    label: "读取文档",
    readInFull: "完整读取这篇文档的当前内容",
    readOnly: "不要修改文档，不要创建 ChangeRequest，也不要合并任何内容",
    ready: "简短确认你已经准备好",
    replyLanguage: "请用简体中文回复我",
    approvalInstruction: "以 ChangeRequest 提交改动",
    contentGroup: "内容",
  },
  "zh-TW": {
    messages: dashboardZhTW,
    label: "讀取文件",
    readInFull: "完整讀取這篇文件的目前內容",
    readOnly: "不要修改文件，不要建立 ChangeRequest，也不要合併任何內容",
    ready: "簡短確認你已經準備好",
    replyLanguage: "請用繁體中文回覆我",
    approvalInstruction: "以 ChangeRequest 提交變更",
    contentGroup: "內容",
  },
  ja: {
    messages: dashboardJa,
    label: "文書を読む",
    readInFull: "この文書の現在の内容をすべて読み",
    readOnly: "文書を変更したり、ChangeRequest を作成したり、何かをマージしたりしないでください",
    ready: "準備ができたことを簡潔に確認してください",
    replyLanguage: "日本語で返信してください",
    approvalInstruction: "変更は ChangeRequest として提出し",
    contentGroup: "コンテンツ",
  },
  ko: {
    messages: dashboardKo,
    label: "문서 읽기",
    readInFull: "이 문서의 현재 내용을 처음부터 끝까지 읽고",
    readOnly: "문서를 수정하거나 ChangeRequest를 만들거나 무언가를 병합하지 마세요",
    ready: "준비되었음을 간단히 알려 주세요",
    replyLanguage: "한국어로 답변해 주세요",
    approvalInstruction: "변경 사항을 제출하고",
    contentGroup: "콘텐츠",
  },
  es: {
    messages: dashboardEs,
    label: "Leer documento",
    readInFull: "Lee el contenido actual de este documento completo",
    readOnly: "no modifiques el documento, no crees ninguna ChangeRequest ni fusiones nada",
    ready: "confirma brevemente que estás listo",
    replyLanguage: "Responde en español",
    approvalInstruction: "Envía el cambio y deja que",
    contentGroup: "Contenido",
  },
  pt: {
    messages: dashboardPt,
    label: "Ler documento",
    readInFull: "Leia o conteúdo atual deste documento por completo",
    readOnly: "não modifique o documento, não crie nenhuma ChangeRequest nem mescle nada",
    ready: "confirme brevemente que você está pronto",
    replyLanguage: "Responda em português",
    approvalInstruction: "Envie a alteração e deixe",
    contentGroup: "Conteúdo",
  },
  vi: {
    messages: dashboardVi,
    label: "Đọc tài liệu",
    readInFull: "đọc toàn bộ nội dung hiện tại của tài liệu này",
    readOnly: "đừng sửa tài liệu, đừng tạo ChangeRequest và đừng hợp nhất bất cứ thứ gì",
    ready: "xác nhận ngắn gọn là bạn đã sẵn sàng",
    replyLanguage: "Hãy trả lời tôi bằng tiếng Việt",
    approvalInstruction: "Hãy gửi thay đổi và để Busabase",
    contentGroup: "Nội dung",
  },
  fr: {
    messages: dashboardFr,
    label: "Lire le document",
    readInFull: "Lisez en entier le contenu actuel de ce document",
    readOnly: "ne modifiez pas le document, ne créez pas de ChangeRequest et ne fusionnez rien",
    ready: "confirmez brièvement que vous êtes prêt",
    replyLanguage: "Répondez-moi en français",
    approvalInstruction: "Soumettez la modification et laissez",
    contentGroup: "Contenu",
  },
  de: {
    messages: dashboardDe,
    label: "Dokument lesen",
    readInFull: "Lesen Sie den aktuellen Inhalt dieses Dokuments vollständig",
    readOnly:
      "Ändern Sie das Dokument nicht, erstellen Sie keine ChangeRequest und führen Sie nichts zusammen",
    ready: "Bestätigen Sie nach dem Lesen kurz, dass Sie bereit sind",
    replyLanguage: "Antworten Sie mir auf Deutsch",
    approvalInstruction: "Reichen Sie die Änderung ein",
    contentGroup: "Inhalt",
  },
};

/**
 * Feature 3 — per-node custom scenario prompts (node-agent-prompts-v2.md §7.3).
 *
 * `customPrompts`, when present and valid, follows the node type's built-in
 * scenarios for the whole-node dialog only; the capability
 * tier and every scoped (field/record/cell) dialog are untouched. Read-time
 * validation must fail SAFE — corrupt or malformed data falls back to the type
 * default rather than crashing or rendering garbage (§10's failure matrix).
 */
describe("buildNodeAgentPrompts custom scenario prompts", () => {
  const CUSTOM_PROMPTS = [
    {
      key: "weekly-severity-summary",
      intent: "read-only" as const,
      label: { en: "Weekly severity summary", "zh-CN": "本周按严重程度汇总" },
      body: {
        en: "Summarize tickets opened in {target} in the last 7 days, grouped by severity.",
        "zh-CN": "汇总 {target} 最近 7 天新建的工单，按严重程度分组。",
      },
    },
    {
      key: "draft-response",
      label: "Draft a response to the selected ticket",
      body: "Draft a reply to the ticket currently selected in {target}, matching our support tone.",
    },
  ];

  it("keeps type defaults and appends the node's custom scenarios", () => {
    const { scenarios, capabilities } = buildNodeAgentPrompts(
      { ...BASE_CONTEXT, customPrompts: CUSTOM_PROMPTS },
      "en",
      coreMessagesEn,
    );
    expect(scenarios.map((prompt) => prompt.key)).toContain("base-bulk-import");
    expect(scenarios.slice(-2).map((prompt) => prompt.key)).toEqual([
      "custom:weekly-severity-summary",
      "custom:draft-response",
    ]);
    // Capability tier is derived from the type registry, never authored — must
    // be bit-for-bit identical to the no-custom-prompts case.
    expect(capabilities).toEqual(build().capabilities);
  });

  it("marks built-in and custom scenarios without hiding either source", () => {
    const { scenarios } = buildNodeAgentPrompts(
      { ...BASE_CONTEXT, customPrompts: CUSTOM_PROMPTS },
      "en",
      coreMessagesEn,
    );

    expect(scenarios.some((prompt) => prompt.source === "built-in-scenario")).toBe(true);
    expect(
      scenarios.filter((prompt) => prompt.source === "custom-scenario").map((prompt) => prompt.key),
    ).toEqual(["custom:weekly-severity-summary", "custom:draft-response"]);
  });

  it("marks the default list as built-in when the node has no custom prompts", () => {
    const { scenarios } = build();
    expect(scenarios.every((prompt) => prompt.source === "built-in-scenario")).toBe(true);
  });

  it("does not include custom prompts in a scoped dialog", () => {
    const { scenarios } = buildNodeAgentPrompts(
      {
        ...BASE_CONTEXT,
        customPrompts: CUSTOM_PROMPTS,
        scope: { kind: "record", recordId: "rec_1" },
      },
      "en",
      coreMessagesEn,
    );
    expect(scenarios.every((prompt) => prompt.source !== "custom-scenario")).toBe(true);
  });

  it("opens every custom prompt with the same target line a curated prompt receives", () => {
    const { scenarios } = buildNodeAgentPrompts(
      { ...BASE_CONTEXT, customPrompts: CUSTOM_PROMPTS },
      "en",
      coreMessagesEn,
    );
    const summary = scenarios.find((prompt) => prompt.key === "custom:weekly-severity-summary");
    expect(summary?.target).toBe(TARGET_LINE_EN);
    // The author wrote `{target}` mid-sentence before the target became fixed:
    // the sentence now reads with the node's name, and the full target line
    // (with its ids) is the paragraph above it.
    expect(summary?.body).toContain(
      `${TARGET_LINE_EN}\n\nSummarize tickets opened in "Posts" in the last 7 days, grouped by severity.`,
    );
    expect(summary?.body).not.toContain("{target}");
  });

  it("prepends the target line when the author's body has no placeholder", () => {
    const { scenarios } = buildNodeAgentPrompts(
      {
        ...BASE_CONTEXT,
        customPrompts: [
          { key: "no-placeholder", label: "Triage", body: "Triage everything received today." },
        ],
      },
      "en",
      coreMessagesEn,
    );
    const triage = scenarios.find((prompt) => prompt.key === "custom:no-placeholder");
    // Same sentence a curated prompt opens with, then the author's text as its
    // own paragraph — an agent must never have to guess which node it is on.
    expect(triage?.body.startsWith(TARGET_LINE_EN)).toBe(true);
    expect(triage?.body).toContain(`${TARGET_LINE_EN}\n\nTriage everything received today.`);
    // The author's own text survives verbatim, and the shared footer still lands.
    expect(triage?.body).toContain("let Busabase apply my permissions");
  });

  it("drops a line that is only the old placeholder, so the node is never named twice", () => {
    const { scenarios } = buildNodeAgentPrompts(
      {
        ...BASE_CONTEXT,
        customPrompts: [
          { key: "own-line", label: "Own line", body: "{target}\n\nTriage today." },
          { key: "own-line-stop", label: "With stop", body: "  {target}.  \nTriage today." },
          { key: "only", label: "Only", body: "{target}" },
        ],
      },
      "en",
      coreMessagesEn,
    );
    const body = (key: string) => scenarios.find((prompt) => prompt.key === key)?.body ?? "";
    for (const key of ["custom:own-line", "custom:own-line-stop"]) {
      expect(body(key)).toContain(`${TARGET_LINE_EN}\n\nTriage today.`);
      expect(body(key).split(TARGET_LINE_EN)).toHaveLength(2);
      expect(body(key)).not.toContain('"Posts".');
    }
    // A body that was nothing but the placeholder still names its node.
    expect(body("custom:only").startsWith(TARGET_LINE_EN)).toBe(true);
    expect(body("custom:only")).not.toContain("{target}");
  });

  it("keeps the author's own paragraphs when it drops a placeholder line", () => {
    expect(stripTargetPlaceholderLines("{target}\n\nFirst.\n\nSecond.")).toBe("First.\n\nSecond.");
    expect(stripTargetPlaceholderLines("First.\n\n{target}\n\nSecond.")).toBe("First.\n\nSecond.");
    expect(stripTargetPlaceholderLines("Inspect {target} today.")).toBe("Inspect {target} today.");
  });

  it("opens every locale with the target line, even a half-translated body", () => {
    const customPrompts = [
      {
        key: "half-translated",
        label: { en: "Triage", "zh-CN": "分诊" },
        // The placeholder was only remembered in one locale.
        body: { en: "Triage {target} now.", "zh-CN": "现在分诊。" },
      },
    ];
    const en = buildNodeAgentPrompts({ ...BASE_CONTEXT, customPrompts }, "en", coreMessagesEn);
    const zh = buildNodeAgentPrompts({ ...BASE_CONTEXT, customPrompts }, "zh-CN", dashboardZhCN);
    const enCustom = en.scenarios.find((prompt) => prompt.key === "custom:half-translated");
    const zhCustom = zh.scenarios.find((prompt) => prompt.key === "custom:half-translated");
    expect(enCustom?.body).toContain(`${TARGET_LINE_EN}\n\nTriage "Posts" now.`);
    expect(zhCustom?.body.startsWith("目标：Busabase 的 ")).toBe(true);
    expect(zhCustom?.body).toContain("（nodeId: nod_base_blog）");
    expect(zhCustom?.body).toContain("现在分诊。");
  });

  it("reads a mid-sentence placeholder as the quoted name, so a closing stop stays single", () => {
    const customPrompts = [
      {
        key: "inspect",
        label: "Inspect",
        body: { en: "1. Inspect {target}.\n2. Report back.", "zh-CN": "检查{target}。然后汇报。" },
      },
    ];
    const en = buildNodeAgentPrompts({ ...BASE_CONTEXT, customPrompts }, "en", coreMessagesEn);
    const zh = buildNodeAgentPrompts({ ...BASE_CONTEXT, customPrompts }, "zh-CN", dashboardZhCN);
    const enBody = en.scenarios.find((prompt) => prompt.key === "custom:inspect")?.body ?? "";
    const zhBody = zh.scenarios.find((prompt) => prompt.key === "custom:inspect")?.body ?? "";

    expect(enBody).toContain(`${TARGET_LINE_EN}\n\n1. Inspect "Posts".\n2. Report back.`);
    expect(enBody).not.toContain("..");
    expect(zhBody).toContain("\n\n检查「Posts」。然后汇报。");
    expect(zhBody).not.toContain("。。");
  });

  it("inserts a node name containing `$` literally", () => {
    const { scenarios } = buildNodeAgentPrompts(
      {
        ...BASE_CONTEXT,
        nodeName: "Budget $$ $&",
        customPrompts: [{ key: "audit", label: "Audit", body: "Audit {target}" }],
      },
      "en",
      coreMessagesEn,
    );
    const audit = scenarios.find((prompt) => prompt.key === "custom:audit");
    expect(audit?.body).toContain('Target: the Busabase Base "Budget $$ $&"');
    expect(audit?.body).toContain('\n\nAudit "Budget $$ $&"');
  });

  it("resolves the plain-string iString form for every locale (no translation supplied)", () => {
    const { scenarios } = buildNodeAgentPrompts(
      { ...BASE_CONTEXT, customPrompts: CUSTOM_PROMPTS },
      "zh-CN",
      dashboardZhCN,
    );
    const draft = scenarios.find((prompt) => prompt.key === "custom:draft-response");
    expect(draft?.label).toBe("Draft a response to the selected ticket");
    expect(draft?.body).toContain("Draft a reply to the ticket currently selected in");
  });

  it("uses the requested locale when a translation is supplied", () => {
    const { scenarios } = buildNodeAgentPrompts(
      { ...BASE_CONTEXT, customPrompts: CUSTOM_PROMPTS },
      "zh-CN",
      dashboardZhCN,
    );
    const summary = scenarios.find((prompt) => prompt.key === "custom:weekly-severity-summary");
    expect(summary?.label).toBe("本周按严重程度汇总");
    expect(summary?.body).toContain("汇总");
  });

  it("keeps read-only prompts free of the merge-policy instruction and applies it when intent is omitted", () => {
    const { scenarios } = buildNodeAgentPrompts(
      { ...BASE_CONTEXT, customPrompts: CUSTOM_PROMPTS },
      "en",
      coreMessagesEn,
    );
    const summary = scenarios.find((prompt) => prompt.key === "custom:weekly-severity-summary");
    const draft = scenarios.find((prompt) => prompt.key === "custom:draft-response");
    expect(summary?.body).not.toContain("let Busabase apply my permissions");
    // Omitted `intent` must default to `change`, same as a curated prompt with
    // no `intent` — a custom prompt cannot silently drop the merge-policy line
    // and leave the agent free to force a merge (or force a review).
    expect(draft?.body).toContain("let Busabase apply my permissions");
  });

  it("falls through to the type default when customPrompts is absent", () => {
    const withNoMetadata = buildNodeAgentPrompts(BASE_CONTEXT, "en", coreMessagesEn);
    const withEmptyMetadata = buildNodeAgentPrompts({ ...BASE_CONTEXT }, "en", coreMessagesEn);
    expect(withEmptyMetadata.scenarios.map((p) => p.key)).toEqual(
      withNoMetadata.scenarios.map((p) => p.key),
    );
  });

  it("falls through to the type default when agentPrompts is an empty array", () => {
    const { scenarios } = buildNodeAgentPrompts(
      { ...BASE_CONTEXT, customPrompts: [] },
      "en",
      coreMessagesEn,
    );
    expect(scenarios.map((prompt) => prompt.key)).toContain("base-bulk-import");
  });

  it("falls through safely when agentPrompts is not an array (corrupt jsonb)", () => {
    const { scenarios } = buildNodeAgentPrompts(
      { ...BASE_CONTEXT, customPrompts: { not: "an array" } as never },
      "en",
      coreMessagesEn,
    );
    expect(scenarios.map((prompt) => prompt.key)).toContain("base-bulk-import");
  });

  it("falls through safely when an entry fails schema validation (e.g. a bad manual edit)", () => {
    const { scenarios } = buildNodeAgentPrompts(
      {
        ...BASE_CONTEXT,
        customPrompts: [{ key: "broken", label: 12345, body: "Body about {target}" }] as never,
      },
      "en",
      coreMessagesEn,
    );
    expect(scenarios.map((prompt) => prompt.key)).toContain("base-bulk-import");
  });

  it("falls through safely on duplicate keys within the custom list", () => {
    const { scenarios } = buildNodeAgentPrompts(
      {
        ...BASE_CONTEXT,
        customPrompts: [
          { key: "dup", label: "One", body: "Body one about {target}" },
          { key: "dup", label: "Two", body: "Body two about {target}" },
        ],
      },
      "en",
      coreMessagesEn,
    );
    expect(scenarios.map((prompt) => prompt.key)).toContain("base-bulk-import");
  });

  it("never crashes when the custom list itself is malformed junk", () => {
    expect(() =>
      buildNodeAgentPrompts(
        { ...BASE_CONTEXT, customPrompts: "just a string" as never },
        "en",
        coreMessagesEn,
      ),
    ).not.toThrow();
  });

  it("does NOT apply a node's custom prompts to a field/record/cell-scoped dialog", () => {
    const customPrompts = CUSTOM_PROMPTS;
    const fieldScoped = buildNodeAgentPrompts(
      { ...BASE_CONTEXT, customPrompts, scope: { kind: "field", ...FIELD } },
      "en",
      coreMessagesEn,
    );
    expect(fieldScoped.scenarios.map((p) => p.key)).toEqual([
      "field-clean-values",
      "field-fill-blanks",
      "field-audit",
      "field-redesign",
    ]);

    const recordScoped = buildNodeAgentPrompts(
      { ...BASE_CONTEXT, customPrompts, scope: { kind: "record", ...RECORD } },
      "en",
      coreMessagesEn,
    );
    expect(recordScoped.scenarios.map((p) => p.key)).toEqual([
      "record-read",
      "record-complete",
      "record-rewrite",
      "record-explain",
      "base-record-layout",
    ]);

    const cellScoped = buildNodeAgentPrompts(
      { ...BASE_CONTEXT, customPrompts, scope: { kind: "cell", ...RECORD, ...FIELD } },
      "en",
      coreMessagesEn,
    );
    expect(cellScoped.scenarios.map((p) => p.key)).toEqual([
      "cell-rewrite",
      "cell-derive",
      "cell-explain",
    ]);
  });

  it("does not affect a node type that has no default scenarios either (still additive-only)", () => {
    const { scenarios } = buildNodeAgentPrompts(
      { ...BASE_CONTEXT, nodeType: "folder" },
      "en",
      coreMessagesEn,
    );
    expect(scenarios).toEqual([]);
  });
});

describe("Doc read prompt", () => {
  it("is a Content capability rather than a scenario and keeps the merge-policy line on mutating Doc prompts", () => {
    const { scenarios, capabilities } = buildNodeAgentPrompts(DOC_CONTEXT, "en", coreMessagesEn);

    expect(scenarios.map((prompt) => prompt.key)).toEqual(["doc-ask", "doc-draft", "doc-review"]);
    expect(scenarios.map((prompt) => prompt.key)).not.toContain("doc-read");
    const contentPrompts = capabilities.filter((prompt) => prompt.group === "Content");
    expect(contentPrompts[0]?.key).toBe("doc-read");
    expect(contentPrompts[0]?.tier).toBe("capability");
    expect(contentPrompts[0]?.body).not.toContain("let Busabase apply my permissions");
    expect(scenarios.find((prompt) => prompt.key === "doc-draft")?.body).toContain(
      "Submit the change and let Busabase apply my permissions",
    );
  });

  it.each(Object.entries(LOCALE_EXPECTATIONS))(
    "builds a complete, read-only %s prompt with target IDs and reply guidance",
    (locale, expected) => {
      const { capabilities } = buildNodeAgentPrompts(
        DOC_CONTEXT,
        locale as CoreLocale,
        expected.messages,
      );
      const prompt = capabilities.find((candidate) => candidate.key === "doc-read");

      expect(prompt?.label).toBe(expected.label);
      expect(prompt?.group).toBe(expected.contentGroup);
      expect(prompt?.body).toContain("nodeId: nod_doc_launch");
      expect(prompt?.body).toContain("spaceId: spc_acme");
      expect(prompt?.body).toContain(expected.readInFull);
      expect(prompt?.body).toContain(expected.readOnly);
      expect(prompt?.body).toContain(expected.ready);
      expect(prompt?.body).toContain(expected.replyLanguage);
      expect(prompt?.body).not.toContain(expected.approvalInstruction);
    },
  );
});

// Reading the space's global instructions is the busabase skill's job (SKILL.md,
// MCP server instructions, generated guides) — every task prompt assumes that
// skill is installed, so repeating the rule here would only add noise.
describe("space instructions stay out of task prompts", () => {
  it("leaves the read rule to the busabase skill on read-only, write, scoped and create prompts", () => {
    const sets = [
      buildNodeAgentPrompts(BASE_CONTEXT, "en", coreMessagesEn),
      buildNodeAgentPrompts(
        { ...BASE_CONTEXT, scope: { kind: "field", ...FIELD } },
        "en",
        coreMessagesEn,
      ),
      buildNodeAgentPrompts(
        { ...BASE_CONTEXT, scope: { kind: "record", ...RECORD } },
        "en",
        coreMessagesEn,
      ),
      buildNodeAgentPrompts(
        { ...BASE_CONTEXT, scope: { kind: "cell", ...FIELD, ...RECORD } },
        "en",
        coreMessagesEn,
      ),
      buildNodeAgentPrompts(
        {
          ...BASE_CONTEXT,
          customPrompts: [
            { key: "review", label: "Review", body: "Review {target}", intent: "read-only" },
          ],
        },
        "en",
        coreMessagesEn,
      ),
      buildCreateNodePrompts({ spaceId: "spc_acme", spaceName: "Acme" }, "en"),
    ];
    for (const { scenarios, capabilities } of sets) {
      expect(scenarios.length + capabilities.length).toBeGreaterThan(0);
      for (const prompt of [...scenarios, ...capabilities]) {
        expect(prompt.body, prompt.key).not.toContain("space_instructions_get");
        expect(prompt.body, prompt.key).not.toContain("space-instructions");
      }
    }
  });
});
