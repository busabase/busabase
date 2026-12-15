import { describe, expect, it } from "vitest";
import {
  FORM_REQUIRED_WHITEBOARD_MESSAGE,
  FORM_WHITEBOARD_UNSUPPORTED_MESSAGE,
} from "../src/domains/form/utils/field-support-errors";
import { FORM_SIGN_IN_REQUIRED_MESSAGE } from "../src/domains/form/utils/submission-errors";
import { coreMessagesEn } from "../src/i18n";
import { coreMessagesByLocale } from "../src/i18n/catalog";
import { dashboardJa } from "../src/i18n/ja";
import { localizeCoreErrorMessage, presentCoreError } from "../src/i18n/localize-error";
import { dashboardZhCN } from "../src/i18n/zh-CN";
import { dashboardZhTW } from "../src/i18n/zh-TW";

describe("localizeCoreErrorMessage", () => {
  it("localizes the public form sign-in requirement in every supported locale", () => {
    for (const messages of Object.values(coreMessagesByLocale)) {
      expect(localizeCoreErrorMessage(messages, FORM_SIGN_IN_REQUIRED_MESSAGE)).toBe(
        messages.form.signInRequired,
      );
    }
    expect(localizeCoreErrorMessage(dashboardZhCN, FORM_SIGN_IN_REQUIRED_MESSAGE)).toBe(
      "此表单需要登录后填写并提交。",
    );
  });
  it("localizes known node permission errors", () => {
    expect(
      localizeCoreErrorMessage(coreMessagesEn, "Requires changeRequest access on this node"),
    ).toBe("Requires changeRequest access on this node");

    expect(
      localizeCoreErrorMessage(dashboardZhCN, "Requires changeRequest access on this node"),
    ).toBe("需要对此节点拥有提交变更权限");

    expect(localizeCoreErrorMessage(dashboardJa, "Requires write access on this node")).toBe(
      "このノードには書き込み権限が必要です",
    );
  });

  it("localizes anonymous read-only form submission errors", () => {
    const message = "Not available to anonymous visitors: core.forms.submit";

    for (const messages of Object.values(coreMessagesByLocale)) {
      expect(localizeCoreErrorMessage(messages, message)).toBe(
        messages.form.anonymousSubmitNotAllowed,
      );
    }
    expect(localizeCoreErrorMessage(dashboardZhCN, message)).toBe(
      "此表单当前仅开放查看，访客无法提交。请联系表单管理员开启提交权限。",
    );
  });

  it("leaves unknown errors unchanged", () => {
    expect(localizeCoreErrorMessage(dashboardZhCN, "Something else broke")).toBe(
      "Something else broke",
    );
  });

  it("localizes duplicate-form conflicts", () => {
    const message = "A form already exists for this node. Use the update form endpoint instead.";

    expect(localizeCoreErrorMessage(coreMessagesEn, message)).toBe(
      "A form already exists for this node. Update the existing form instead of creating another one.",
    );
    expect(localizeCoreErrorMessage(dashboardZhCN, message)).toBe(
      "这个节点已经存在表单，请更新现有表单，不要重复创建。",
    );
    expect(localizeCoreErrorMessage(dashboardJa, message)).toContain("既存のフォーム");
    expect(localizeCoreErrorMessage(dashboardZhTW, message)).toContain("現有表單");
  });

  it("localizes invalid form cursors", () => {
    const message = "The form cursor is invalid.";
    expect(localizeCoreErrorMessage(dashboardZhCN, message)).toBe(
      "表单分页链接无效，请刷新后重试。",
    );
    expect(localizeCoreErrorMessage(dashboardZhTW, message)).toBe(
      "表單分頁連結無效，請重新整理後再試。",
    );
  });

  it("localizes both whiteboard policy errors in every supported locale", () => {
    for (const messages of Object.values(coreMessagesByLocale)) {
      expect(localizeCoreErrorMessage(messages, FORM_WHITEBOARD_UNSUPPORTED_MESSAGE)).toBe(
        messages.form.whiteboardUnsupported,
      );
      expect(localizeCoreErrorMessage(messages, FORM_REQUIRED_WHITEBOARD_MESSAGE)).toBe(
        messages.form.requiredWhiteboard,
      );
    }
    expect(localizeCoreErrorMessage(dashboardZhCN, FORM_WHITEBOARD_UNSUPPORTED_MESSAGE)).toBe(
      "表单不支持填写白板。请让表单管理员移除白板字段绑定，再开放提交。",
    );
    expect(localizeCoreErrorMessage(dashboardZhCN, FORM_REQUIRED_WHITEBOARD_MESSAGE)).toBe(
      "目标 Base 的白板字段为必填，表单无法收集。请让 Base 管理员将白板改为选填，或选择其他 Base。",
    );
    expect(localizeCoreErrorMessage(coreMessagesEn, FORM_REQUIRED_WHITEBOARD_MESSAGE)).toContain(
      "make the whiteboard optional or choose a different Base",
    );
  });
});

describe("presentCoreError", () => {
  it("shows the real server reason in every locale", () => {
    const error = new Error("Failed to fetch: internal trace id 42");
    expect(presentCoreError(coreMessagesEn, "en", error, coreMessagesEn.form.submitFailed)).toBe(
      error.message,
    );
    expect(presentCoreError(dashboardZhCN, "zh-CN", error, dashboardZhCN.form.submitFailed)).toBe(
      error.message,
    );
    expect(presentCoreError(dashboardJa, "ja", error, dashboardJa.form.submitFailed)).toBe(
      error.message,
    );
  });

  it("trims and truncates long server reasons to 300 Unicode characters", () => {
    const message = `  ${"错".repeat(305)}  `;
    const presented = presentCoreError(
      dashboardZhCN,
      "zh-CN",
      new Error(message),
      dashboardZhCN.form.submitFailed,
    );

    expect(Array.from(presented)).toHaveLength(300);
    expect(presented).toBe(`${"错".repeat(299)}…`);
  });

  it("uses the fallback when no real reason is available", () => {
    expect(
      presentCoreError(dashboardZhCN, "zh-CN", new Error("  "), dashboardZhCN.form.submitFailed),
    ).toBe(dashboardZhCN.form.submitFailed);
    expect(
      presentCoreError(dashboardZhCN, "zh-CN", "not an error", dashboardZhCN.form.submitFailed),
    ).toBe(dashboardZhCN.form.submitFailed);
  });

  it("uses specific translated errors where the message has a known mapping", () => {
    expect(
      presentCoreError(
        dashboardZhCN,
        "zh-CN",
        new Error("Requires read access on this node"),
        dashboardZhCN.form.submitFailed,
      ),
    ).toBe(dashboardZhCN.permissions.requiresReadOnNode);
  });

  it("shows the archived-agent server reason instead of the generic translated fallback", () => {
    const error = new Error(
      "This agent is archived. Restore it from Space Settings to use it again.",
    );

    expect(
      presentCoreError(
        dashboardZhCN,
        "zh-CN",
        error,
        dashboardZhCN.agents.continueConversationFailed,
      ),
    ).toBe(error.message);
  });

  it("localizes a file-too-large refusal from its structured data, with the upgrade hint", () => {
    const MB = 1024 * 1024;
    const serverError = Object.assign(
      new Error("File size exceeds the maximum allowed size of 10 MB"),
      {
        data: {
          code: "FILE_TOO_LARGE",
          limit: 10 * MB,
          sizeBytes: 12 * MB,
          fileName: "demo.mov",
          upgradeLimit: 5 * 1024 * MB,
        },
      },
    );
    expect(presentCoreError(dashboardZhCN, "zh-CN", serverError, "fallback")).toBe(
      "「demo.mov」（12 MB）超过了单个文件 10 MB 的上限。 升级套餐后可上传最大 5 GB 的文件。",
    );
    // Self-hosted: no upgrade target → no upgrade hint.
    const ossError = Object.assign(new Error("too large"), {
      data: { code: "FILE_TOO_LARGE", limit: 5 * 1024 * MB },
    });
    expect(presentCoreError(coreMessagesEn, "en", ossError, "fallback")).toBe(
      "This file is larger than the 5 GB per-file limit.",
    );
  });
});
