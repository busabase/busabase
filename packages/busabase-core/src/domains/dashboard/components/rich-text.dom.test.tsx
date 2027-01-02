// @vitest-environment jsdom

import { cleanup, render, waitFor } from "@testing-library/react";
import type { CommentMentionVO } from "busabase-contract/types";
import { afterEach, describe, expect, it } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { RichText } from "./rich-text";

afterEach(cleanup);

const mentionOf = (text: string, label: string, type: "agent" | "user" = "user") =>
  ({
    id: `mention-${label}`,
    type,
    label,
    start: text.indexOf(`@${label}`),
    end: text.indexOf(`@${label}`) + label.length + 1,
  }) as CommentMentionVO;

/** `done` is there once the Markdown is shown formatted. */
const show = async (text: string, done?: string, mentions: CommentMentionVO[] = []) => {
  const { container } = render(
    <CoreI18nProvider locale="en">
      <RichText mentions={mentions}>{text}</RichText>
    </CoreI18nProvider>,
  );
  if (done) await waitFor(() => expect(container.querySelector(done)).toBeTruthy());
  return container;
};

const chips = (container: HTMLElement) =>
  [...container.querySelectorAll("[data-mention]")].map(({ textContent }) => textContent);

describe("RichText", () => {
  it("shows a text without Markdown as it was typed", async () => {
    const text = "Phone: 1\nAddress:   2\n\nThanks @Mia";
    const container = await show(text, undefined, [mentionOf(text, "Mia")]);
    expect(container.textContent).toBe(text);
    expect(container.querySelector("p")).toBeNull();
    expect(chips(container)).toEqual(["@Mia"]);
  });

  it("formats lists, tables and quotes, and keeps an answer out of the quote", async () => {
    const container = await show(
      "> old price\nIt is **39** now:\n\n- [x] Shop\n- [ ] Poster\n\n| Pot | Price |\n| --- | --- |\n| Big | 39 |",
      "table",
    );
    expect(container.querySelector("blockquote")?.textContent?.trim()).toBe("old price");
    expect(container.querySelector("strong")?.textContent).toBe("39");
    expect(container.querySelectorAll("input[type=checkbox]")).toHaveLength(2);
  });

  it("marks who is mentioned anywhere but in code", async () => {
    const text = "**@Ben Li** please, and `@Zhe` is code\n\n- @Claude Code checks";
    const container = await show(text, "li", [
      mentionOf(text, "Claude Code", "agent"),
      mentionOf(text, "Ben Li"),
      mentionOf(text, "Zhe"),
    ]);
    expect(chips(container)).toEqual(["@Ben Li", "@Claude Code"]);
    expect(container.querySelector("strong")?.textContent).toBe("@Ben Li");
    expect(container.querySelector("code")?.textContent).toBe("@Zhe");
  });

  it("does not lose words that only look like HTML", async () => {
    const container = await show(
      "Use <Button> with `x` and List<string>, --id <id>\n\n<Page>\n  hi\n</Page>\n\na<br>b",
      "code",
    );
    expect(container.textContent).toContain("Use <Button> with x and List<string>, --id <id>");
    expect(container.querySelector("pre")?.textContent?.trim()).toBe("<Page>\n  hi\n</Page>");
    expect(container.querySelector("br")).toBeTruthy();
    expect(container.textContent).not.toContain("<br>");
  });

  it.each([
    [
      "sizes and powers",
      "**Size** 40*30*20cm, 长*宽*高, 5**2**3 and x**2 + y**2, https://a.example/b*c*d",
    ],
    ["tags with the name of a real one", "**Run** cp <source> <target> and cp <input> <output>"],
    ["a query", "**Try** SELECT * FROM <table> WHERE id = 1"],
    ["a word in brackets", "**Enter** <code> from the SMS, see <details> below"],
    ["a comparison", "**Stop** if a<b and c>d then"],
    ["a comment and a script tag", "**Use** <!-- note --> and <?php echo 1 ?>"],
    ["paths", "**Open** C:\\Users\\kelly\\.ssh or \\\\nas\\share\\_old"],
  ])("shows every word of %s", async (_, text) => {
    const container = await show(text, "strong");
    expect(container.textContent).toBe(text.replace(/^\*\*(.+?)\*\*/, "$1"));
    expect(container.querySelector("input, table, details, code")).toBeNull();
  });

  it("keeps the numbers of answers, and counts a list that only says 1.", async () => {
    const lines = (container: HTMLElement) =>
      container.textContent?.split(/\n+/).map((l) => l.trim());
    const answers = await show("1. yes\n3. **no**\n5. later", "strong");
    expect(lines(answers)).toEqual(["1. yes", "3. no", "5. later"]);
    cleanup();
    const counted = await show("1. a\n1. b\n1. c", "ol");
    expect(counted.querySelectorAll("ol > li")).toHaveLength(3);
    cleanup();
    const spread = await show("3. a\n\n   more\n\n4. b", "ol");
    expect(spread.querySelector("ol")?.start).toBe(3);
    expect(spread.querySelectorAll("ol > li")).toHaveLength(2);
  });

  it("keeps a signature and a note that Markdown would take for something else", async () => {
    const container = await show("**Hi**\nRegards\n--\nKelly\n\n[注意]: 明天放假", "strong");
    expect(container.querySelector("h1, h2, h3, h4, h5")).toBeNull();
    expect(container.textContent).toMatch(/Regards\s*--\s*Kelly\s*\[注意\]: 明天放假/);
  });

  it("closes bold words that end with a Chinese punctuation mark", async () => {
    const container = await show("**重点：**请看，他说**“可以”**就行", "strong");
    expect([...container.querySelectorAll("strong")].map((bold) => bold.textContent)).toEqual([
      "重点：",
      "“可以”",
    ]);
    expect(container.textContent).not.toContain("*");
  });

  it("marks nobody because of characters that look like a marker", async () => {
    const text = "@Mia **hi** \uE0000\uE001 \uE0025\uE003";
    const container = await show(text, "strong", [mentionOf(text, "Mia")]);
    expect(chips(container)).toEqual(["@Mia"]);
    expect(container.textContent).toBe("@Mia hi \uFFFD0\uFFFD \uFFFD5\uFFFD");
  });

  it("leaves an address whole that has a name in it", async () => {
    const text = "See https://x.example/@Mia/1 and `a\n@Mia` too\n\n    @Mia in code";
    const at = [...text.matchAll(/@Mia/g)].map(({ index }) => ({
      ...mentionOf(text, "Mia"),
      id: `mention-${index}`,
      start: index,
      end: index + 4,
    }));
    const container = await show(text, "a", at);
    expect(container.querySelector("a")?.getAttribute("href")).toBe("https://x.example/@Mia/1");
    expect(chips(container)).toEqual([]);
    expect(container.querySelector("pre")?.textContent?.trim()).toBe("@Mia in code");
  });

  it("shows a file as a file: opened where a browser can, otherwise saved", async () => {
    const link = (name: string) => `[${name}](/api/assets/ast_1/raw)`;
    const container = await show(
      `See ${link("offer.pdf")} and [the plan](/tasks/tsk_1)\n\n${link("\\_\\_init\\_\\_.py")}`,
      "[data-attached-file]",
    );
    const files = [...container.querySelectorAll<HTMLAnchorElement>("[data-attached-file]")];
    expect(files.map((file) => [file.textContent, file.getAttribute("href")])).toEqual([
      ["offer.pdf", "/api/assets/ast_1/raw"],
      ["__init__.py", "/api/assets/ast_1/raw?download=1"],
    ]);
    expect(container.querySelector("a[href='/tasks/tsk_1']")?.textContent).toBe("the plan");
  });

  it("does not tell a picture's server which page shows it", async () => {
    const container = await show("![Shop](https://pictures.example/a.png)", "img");
    expect(container.querySelector("img")?.getAttribute("referrerpolicy")).toBe("no-referrer");
  });

  it("runs nothing somebody wrote into it", async () => {
    const container = await show(
      '**a** <img src="x" onerror="alert(1)"> <script>alert(1)</script> [b](javascript:alert(1))',
      "strong",
    );
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img, [onerror]")).toBeNull();
    expect(container.querySelector("a[href^=javascript]")).toBeNull();
  });

  it("keeps ranges, unfinished marks and the number an item was given", async () => {
    const container = await show("3. Agreed: 3~5 days, 10~20 people, and **open", "ol");
    expect(container.querySelector("ol")?.start).toBe(3);
    expect(container.querySelector("del")).toBeNull();
    expect(container.querySelector("li")?.textContent).toBe(
      "Agreed: 3~5 days, 10~20 people, and **open",
    );
  });
});
