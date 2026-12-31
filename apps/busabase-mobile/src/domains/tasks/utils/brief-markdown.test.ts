import MarkdownIt from "markdown-it";
import { describe, expect, it } from "vitest";
import { en } from "~/i18n/en";
import { briefMarkdown, taskWebUrl } from "./brief-markdown";

const DIAGRAM =
  "Before\n\n```mermaid\nflowchart TD\naccTitle: Who does [what]\nA --> B\n```\nAfter";
const URL = "https://busabase.com/dashboard/orgn1/tasks/tsk1";

describe("a brief on the phone", () => {
  it("links a diagram it cannot draw to the page that draws it", () => {
    expect(briefMarkdown(DIAGRAM, URL, en.tasks)).toBe(
      `Before\n\n[See on the web: Who does what](${URL})  \nAfter`,
    );
  });

  it("names the diagram where there is no page to open", () => {
    expect(briefMarkdown(DIAGRAM, null, en.tasks)).toBe(
      "Before\n\nDiagram: Who does what  \nAfter",
    );
  });

  it("leaves other code and plain text as written", () => {
    const text = "Run this:\n\n```sh\nls\npwd\n```";
    expect(briefMarkdown(text, URL, en.tasks)).toBe(text);
  });
});

describe("what somebody typed, with the phone's parser", () => {
  const words = (text: string) =>
    new MarkdownIt()
      .render(briefMarkdown(text, null, en.tasks))
      .replace(/<[^>]+>|\u200B/g, "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .trim();

  it.each([
    "40*30*20cm, 长*宽*高, 5**2**3",
    "cp <source> <target>, a<b and c>d",
    "1. yes\n3. no\n5. later",
    "Regards\n--\nKelly",
    "[注意]: 明天放假",
    "C:\\Users\\kelly\\.ssh",
  ])("keeps every word of %j", (text) => {
    expect(words(text)).toBe(text);
  });

  it("closes bold words that end with a Chinese punctuation mark", () => {
    expect(words("**重点：**请看")).toBe("重点：请看");
  });
});

describe("the task on the web", () => {
  const serverUrl = "https://busabase.com/";
  it("is inside the chosen space on Cloud", () => {
    const selectedSpace = { id: "orgn1", name: "Team" };
    expect(taskWebUrl({ mode: "cloud", serverUrl, selectedSpace } as never, "tsk1")).toBe(URL);
  });

  it("is the local space on an own server", () => {
    expect(taskWebUrl({ mode: "self-hosted", serverUrl: "http://10.0.0.2:15419" }, "tsk1")).toBe(
      "http://10.0.0.2:15419/dashboard/local/tasks/tsk1",
    );
  });

  it("does not exist for the demo", () => {
    expect(taskWebUrl({ mode: "demo", serverUrl } as never, "tsk1")).toBeNull();
  });
});
