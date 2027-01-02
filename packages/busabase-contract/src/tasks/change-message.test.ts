import { describe, expect, it } from "vitest";
import { BUSABASE_TASKS } from "./index";
import type { TaskParam } from "./types";

const messageParams = BUSABASE_TASKS.flatMap((task) =>
  task.params
    .filter((param: TaskParam) => param.name === "message")
    .map((param: TaskParam) => [task.name, param.description ?? ""] as const),
);

describe("the message an agent writes for a reviewer", () => {
  it.each(messageParams)("%s asks for it in words a person can follow", (_name, description) => {
    expect(description).toContain("No ids, batch numbers or internal codes");
    expect(description).toContain("Same language as the content you change");
  });
});
