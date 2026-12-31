import { describe, expect, it } from "vitest";
import {
  markdownDrawing,
  markdownDrawingTitle,
  markdownOneLine,
  markInMarkdown,
  mayBeMarkdown,
  splitMarkers,
  typedMarkdown,
  writeOutCheckboxes,
  writeOutMarkdownDrawings,
} from "./markdown-preview";

describe("typedMarkdown", () => {
  it("keeps lines somebody typed one under the other", () => {
    expect(typedMarkdown("Phone: 1\r\nAddress: 2\n\nThanks")).toBe(
      "Phone: 1  \nAddress: 2\n\nThanks",
    );
  });

  it("does not touch code, also in a list or behind a quote", () => {
    for (const code of [
      "```mermaid\ngraph TD\nA-->B\n```",
      "~~~~\na\n~~~\nb\n~~~~",
      "- ```\n  a\n  b\n  ```",
      "> ```\n> a\n> b\n> ```",
      "```\nnever closed\nstill code",
    ]) {
      expect(typedMarkdown(code), code).toBe(code);
    }
  });

  it("goes on after the code, and takes inline code for text", () => {
    expect(typedMarkdown("```\na\n```\nb\nc")).toBe("```\na\n```\nb  \nc");
    expect(typedMarkdown("```a``` b\nc")).toBe("```a``` b  \nc");
  });

  it("leaves a break alone that is there already", () => {
    expect(typedMarkdown("a\\\nb  \nc")).toBe("a\\\nb  \nc");
  });

  it("does not take the answer below a quote for a part of it", () => {
    expect(typedMarkdown("> a\n> b\nmy answer\nmore")).toBe("> a  \n> b\n\nmy answer  \nmore");
  });
});

describe("mayBeMarkdown", () => {
  it("is false for ordinary sentences", () => {
    for (const text of [
      "Looks good, thanks!",
      "两行\n第二行：100 元 (含税)",
      "#123 is fixed - finally [sic]",
      "Is it 3.5 or 4? +1",
      "@Zhe is this the new price?",
    ]) {
      expect(mayBeMarkdown(text), text).toBe(false);
    }
  });

  it("is true for whatever could look different once formatted", () => {
    for (const text of [
      "a **b**",
      "`a`",
      "- a",
      "a\n2. b",
      "# a",
      "> a",
      "[a](b)",
      "| a | b |",
      "see https://busabase.com",
      "write to mia@example.com",
      "a\n---",
      "List<string>",
      "    code",
    ]) {
      expect(mayBeMarkdown(text), text).toBe(true);
    }
  });
});

describe("markers in Markdown", () => {
  const spansOf = (text: string, ...words: string[]) =>
    words.map((word) => ({ start: text.indexOf(word), end: text.indexOf(word) + word.length }));

  it("stand in for the spans and are found again", () => {
    const text = "**@Ben Li** and @Mia: ok";
    const marked = markInMarkdown(text, spansOf(text, "@Mia", "@Ben Li"));
    expect(splitMarkers(marked)).toEqual(["**", 1, "** and ", 0, ": ok"]);
  });

  it("are not put into code", () => {
    for (const text of ["run `mail @Ben`", "```\n@Ben\n```", "- ~~~\n  @Ben\n  ~~~"]) {
      expect(markInMarkdown(text, spansOf(text, "@Ben")), text).toBe(text);
    }
    const after = "```\nx\n```\n`y` @Ben";
    expect(splitMarkers(markInMarkdown(after, spansOf(after, "@Ben"))).at(-1)).toBe(0);
  });

  it("are left out for spans that overlap or lie outside the text", () => {
    const spans = [
      { start: 0, end: 3 },
      { start: 2, end: 4 },
      { start: 5, end: 99 },
    ];
    expect(splitMarkers(markInMarkdown("abcdefg", spans))).toEqual([0, "defg"]);
  });
});

describe("markdownOneLine", () => {
  it.each([
    ["**Fix** the _header_ of ~~this~~ *page*", "Fix the header of this page"],
    ["## Now\n\n- [ ] a\n- [x] b\n- c", "Now ☐ a ☑ b c"],
    ["| Pot | Price |\n| --- | ---: |\n| Big | **39** |", "Pot | Price Big | 39"],
    ["> **Ben:** quoted\n\nanswer", "Ben: quoted answer"],
    ["see [the plan](https://a.b/c_d_e) and ![Chart](/x.png)", "see the plan and [Chart]"],
    ["https://a.b/c_d_e*f and snake_case_name", "https://a.b/c_d_e*f and snake_case_name"],
    ["`__init__` and `a*b*c`\n```ts\nlet x\n```", "__init__ and a*b*c let x"],
    ["```mermaid\naccTitle: Steps\nA --> B\n```\nok", "[Steps] ok"],
    ["2 * 3 * 4, 3~5 天, \\*literal\\*", "2 * 3 * 4, 3~5 天, *literal*"],
    ["one<br>two", "one two"],
    [
      "Take B:\n\n| Who | Price |\n|---|---|\n| A | 42 |\n| B | 39 |\n\n- small stays",
      "Take B: small stays",
    ],
    ["yes | no\nmaybe | never", "yes | no maybe | never"],
    ["**Size** 40*30*20, 5**2**3", "Size 40*30*20, 5**2**3"],
    ["C:\\Users\\kelly\\.ssh", "C:\\Users\\kelly\\.ssh"],
    ["[a](https://b.example/c_(d)) e", "a e"],
    ["\uE0020\uE003 `x`", "\uFFFD0\uFFFD x"],
  ])("says what %j says", (markdown, words) => {
    expect(markdownOneLine(markdown)).toBe(words);
  });

  it("is quick with a long text that looks like the start of something", () => {
    const starts = [
      "|-",
      "| ",
      "a|b\n|--",
      "[a",
      "![a](",
      "**a",
      " _a",
      "`a",
      "> ",
      "- ",
      " ",
      "-",
      ":-",
    ];
    const started = performance.now();
    for (const start of starts) markdownOneLine(`${start.repeat(20_000)}x`);
    expect(performance.now() - started).toBeLessThan(3_000);
  });
});

describe("drawings in Markdown", () => {
  it("are Mermaid and SVG, however the language is written", () => {
    expect([" Mermaid", "SVG", "ts", "", undefined].map(markdownDrawing)).toEqual([
      "mermaid",
      "svg",
      null,
      null,
      null,
    ]);
  });

  it("are called what they say they show", () => {
    expect(markdownDrawingTitle("mermaid", "flowchart TD\n  accTitle: Who pays\n  A --> B")).toBe(
      "Who pays",
    );
    expect(markdownDrawingTitle("mermaid", "---\ntitle: 'Who pays'\n---\nflowchart TD")).toBe(
      "Who pays",
    );
    expect(markdownDrawingTitle("mermaid", "gantt\n  title The week\n")).toBe("The week");
    expect(markdownDrawingTitle("svg", "<svg><title>The booth</title></svg>")).toBe("The booth");
    expect(markdownDrawingTitle("mermaid", "flowchart TD\n  A[title] --> B")).toBeNull();
    expect(markdownDrawingTitle("svg", "<svg><title> </title></svg>")).toBeNull();
  });

  const write = (title: string | null) => `<${title ?? "?"}>`;
  const drawn = "```mermaid\naccTitle: Steps\nA --> B\n```";

  it("are written out where nothing can be drawn, and the text around them stays", () => {
    expect(writeOutMarkdownDrawings(`a\n\n${drawn}\n\nb`, write)).toBe("a\n\n<Steps>\n\nb");
    expect(writeOutMarkdownDrawings("~~~svg\n<svg/>\n~~~\nb", write)).toBe("<?>\nb");
    expect(writeOutMarkdownDrawings("```mermaid\nA --> B", write)).toBe("<?>");
  });

  it("are left alone when they are an example inside other code", () => {
    for (const text of ["```sh\nls\n```", `\`\`\`\`md\n${drawn}\n\`\`\`\``, "a\nb"]) {
      expect(writeOutMarkdownDrawings(text, write), text).toBe(text);
    }
  });
});

describe("typedMarkdown", () => {
  it.each([
    ["1. yes\n3. no", "1\\. yes  \n3\\. no"],
    ["1. a\n2. b\n\nThen:\n\n4. c\n5. d", "1. a  \n2. b\n\nThen:\n\n4. c  \n5. d"],
    ["1. a\n1. b", "1. a  \n1. b"],
    ["1. a\n- b\n1. c", "1. a  \n- b  \n1. c"],
    ["Regards\n--\nKelly", "Regards  \n\\--  \nKelly"],
    ["Above\n---\nbelow", "Above\n\n---  \nbelow"],
    ["[Note]: closed", "\\[Note]: closed"],
    ["[1]: https://a.example", "[1]: https://a.example"],
    ["**重点：**请看 **a:** b", "**重点：**&#8203;请看 **a:** b"],
    ["`2*3*4` 2*3*4", "`2*3*4` 2\\*3\\*4"],
    ["```\n1. a\n3. b\nx*y*z\n--\n```", "```\n1. a\n3. b\nx*y*z\n--\n```"],
  ])("keeps what %j says", (text, markdown) => {
    expect(typedMarkdown(text)).toBe(markdown);
  });
});

describe("writeOutCheckboxes", () => {
  it("shows what is done without a checkbox, and leaves code alone", () => {
    expect(writeOutCheckboxes("- [x] Shop\n  - [ ] Poster\n\n`- [ ] a`")).toBe(
      "- ☑ Shop\n  - ☐ Poster\n\n`- [ ] a`",
    );
  });
});

describe("a very long text", () => {
  it.each(["@", "**a ", "[", "`a", "*a", "<a", "3. a\n5. b\n", "[a](b(", "**：a", "&#"])(
    "of %j takes no time",
    (unit) => {
      const text = unit.repeat(40_000 / unit.length);
      const start = performance.now();
      mayBeMarkdown(text);
      typedMarkdown(text);
      markdownOneLine(text);
      expect(performance.now() - start).toBeLessThan(500);
    },
  );
});
