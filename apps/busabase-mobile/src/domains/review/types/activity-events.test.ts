import type { ActivityItemVO, AuditEventVO } from "busabase-contract/types";
import { describe, expect, it } from "vitest";
import { buildActivityEvents } from "./activity-events";

const audit = (
  action: AuditEventVO["action"],
  more: Partial<AuditEventVO> = {},
  task?: { id: string; title: string },
) =>
  ({
    kind: "audit",
    timestamp: "2026-12-28T03:04:16.000Z",
    auditEvent: {
      id: action,
      action,
      actorId: "u1",
      actor: { id: "u1", name: "阿哲", image: null },
      recordId: null,
      changeRequestId: null,
      metadata: {},
      createdAt: "2026-12-28T03:04:16.000Z",
      ...more,
    },
    task: task ?? null,
  }) as unknown as ActivityItemVO;

describe("the phone's activity", () => {
  it("says what was done with a task, and opens the task", () => {
    const task = { id: "tsk1", title: "招牌蛋糕涨到 108 元" };
    const [event] = buildActivityEvents([audit("task.created", {}, task)], "zh-CN");
    expect(event).toMatchObject({
      title: "招牌蛋糕涨到 108 元",
      byline: "阿哲 请人办一件事",
      href: { pathname: "/tasks/[id]", params: { id: "tsk1" } },
    });
  });

  it("never calls something it has no words for a merged change request", () => {
    for (const locale of ["en", "zh-CN"] as const) {
      const [event] = buildActivityEvents([audit("node.moved" as AuditEventVO["action"])], locale);
      expect(`${event?.title} ${event?.byline}`).not.toMatch(/merged|合并/);
      expect(event?.href).toBeNull();
    }
  });

  it("speaks the app's language", () => {
    const items = [audit("change_request.created", { changeRequestId: "crq1" })];
    expect(buildActivityEvents(items, "zh-CN")[0]?.title).toBe("已打开创建变更请求");
    expect(buildActivityEvents(items, "en")[0]?.title).toBe("Create change request opened");
  });
});
