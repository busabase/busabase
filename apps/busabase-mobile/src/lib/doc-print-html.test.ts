import { describe, expect, it } from "vitest";
import { buildDocPrintHtml, pdfFileName } from "./doc-print-html";

const html = (body: string, title = "拜访计划") =>
  buildDocPrintHtml({ title, body, serverUrl: "http://127.0.0.1:15419" });

describe("buildDocPrintHtml", () => {
  it("prints the title once when the body already opens with it", () => {
    expect(html("# 拜访计划\n\n正文").match(/<h1>/g)).toHaveLength(1);
    expect(html("正文")).toContain("<h1>拜访计划</h1>");
  });

  it("keeps raw HTML as text, so a Doc cannot run a script while printing", () => {
    const page = html('<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">');
    expect(page).not.toContain("<script>");
    expect(page).not.toMatch(/<img[^>]*onerror/);
  });

  it("escapes the title and refuses script links", () => {
    const page = html("[点我](javascript:alert(1))", '<b>"A" & B</b>');
    expect(page).toContain("<h1>&#60;b&#62;&#34;A&#34; &#38; B&#60;/b&#62;</h1>");
    expect(page).not.toContain('href="javascript:');
  });

  it("keeps typed line breaks in a table cell, but not inside code", () => {
    const page = html("| 项 | 说明 |\n| --- | --- |\n| A | 一<br>二<br/>三 |\n\n`a<br>b`");
    expect(page).toContain("一<br>二<br>三");
    expect(page).toContain("<code>a&lt;br&gt;b</code>");
  });

  it("loads the server's own files from the server, and leaves full URLs alone", () => {
    const page = html(
      "![现场](/api/storage/a.png)\n\n![外部](https://x.test/b.png)\n\n[附件](/api/storage/c.pdf)",
    );
    expect(page).toContain('src="http://127.0.0.1:15419/api/storage/a.png"');
    expect(page).toContain('src="https://x.test/b.png"');
    expect(page).toContain('href="http://127.0.0.1:15419/api/storage/c.pdf"');
  });

  it("prints a video as a linked name", () => {
    const page = html("![现场视频](/api/storage/clip.mp4)");
    expect(page).toContain("▶ 现场视频</a>");
    expect(page).not.toContain("<img");
  });

  it("leaves brackets that are not a task alone", () => {
    const page = html("[x] 不是清单\n\n- 见 [x] 处");
    expect(page).toContain("[x] 不是清单");
    expect(page).not.toContain("☑");
  });

  it("prints task boxes and code blocks", () => {
    const page = html("- [ ] 约时间\n- [x] 发资料\n\n```js\nconst a = 1 < 2;\n```");
    expect(page).toContain('<li class="task">☐ 约时间');
    expect(page).toContain('<li class="task">☑ 发资料');
    expect(page).toContain("const a = 1 &lt; 2;");
  });
});

describe("pdfFileName", () => {
  it("drops characters a file system refuses", () => {
    expect(pdfFileName('方案 v1/2: "终稿"?')).toBe("方案 v1 2 终稿.pdf");
    expect(pdfFileName("a\u0000b\nc")).toBe("a b c.pdf");
  });
  it("always has a visible name of a sane length", () => {
    expect(pdfFileName("///")).toBe("document.pdf");
    expect(pdfFileName("..隐藏")).toBe("隐藏.pdf");
    expect([...pdfFileName("字".repeat(200))]).toHaveLength(84);
  });
});
