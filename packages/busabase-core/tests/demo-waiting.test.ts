import { createRouterClient } from "@orpc/server";
import { describe, expect, it } from "vitest";
import { busabaseDemoRouter } from "../src/router-demo";

describe("demo mode — what waits for the visitor", () => {
  const client = createRouterClient(busabaseDemoRouter);

  it("is what the review page of the demo shows, and as much of it", async () => {
    const [waiting, { review: count }, inReview] = await Promise.all([
      client.waiting.list({ limit: 5 }),
      client.changeRequests.reviewCount(),
      client.changeRequests.list({ status: ["in_review"] }),
    ]);

    expect(count).toBeGreaterThan(5);
    expect(waiting.needsYou.count).toBe(count);
    expect(waiting.needsYou.items).toHaveLength(5);
    const ids = new Set(inReview.changeRequests.map(({ id }) => id));
    for (const item of waiting.needsYou.items) {
      expect(ids.has(item.id)).toBe(true);
      expect(item).toMatchObject({ kind: "change_request", href: `/inbox/${item.id}` });
      expect(item.text).toBeTruthy();
      expect(item.from?.name).toBeTruthy();
    }
    // "Through" what it was proposed, as the review page says it.
    expect(waiting.needsYou.items.map(({ via }) => via)).toContainEqual(expect.any(String));
    expect(waiting.youWaitFor.count + waiting.answered.count).toBe(0);
  });
});
