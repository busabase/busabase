import { compile } from "@mdx-js/mdx";
import { remarkImage } from "fumadocs-core/mdx-plugins/remark-image";
import { remarkLLMs } from "fumadocs-core/mdx-plugins/remark-llms";
import type { Root } from "mdast";
import { describe, expect, it } from "vitest";
import {
  countUnresolvedLlmsImages,
  hasLlmsImageTokens,
  needsLlmsImageSources,
  restoreLlmsImageSources,
} from "./llms-images";
import { getLlmsDocText } from "./llms-routes";
import { remarkLlmsImages } from "./remark-llms-images";

const token = `fd-llms-image-${"a".repeat(64)}-0`;
const image = `<img src="${token}" alt="Screenshot" />`;

/** Use Fumadocs' actual processed-text compiler, including its JSX indentation. */
const compileProcessedImages = async (source: string) => {
  let tree: Root | undefined;
  await compile(
    { value: source, path: "/virtual/content/docs/page.mdx" },
    {
      remarkPlugins: [
        [remarkImage, { publicDir: "/virtual/public", useImport: true, external: false }],
        remarkLlmsImages,
        remarkLLMs,
        () => (root: Root) => {
          tree = root;
        },
      ],
    },
  );
  let text = "";
  const tokens: string[] = [];
  for (const node of tree?.children ?? []) {
    if (node.type !== "mdxjsEsm") continue;
    for (const statement of node.data?.estree?.body ?? []) {
      if (
        statement.type !== "ExportNamedDeclaration" ||
        statement.declaration?.type !== "VariableDeclaration"
      )
        continue;
      for (const declaration of statement.declaration.declarations) {
        if (declaration.id.type !== "Identifier") continue;
        if (declaration.id.name === "_markdown" && declaration.init?.type === "Literal")
          text = String(declaration.init.value);
        if (
          declaration.id.name === "_llmsImageSources" &&
          declaration.init?.type === "ObjectExpression"
        )
          for (const property of declaration.init.properties)
            if (property.type === "Property" && property.key.type === "Literal")
              tokens.push(String(property.key.value));
      }
    }
  }
  const sources = Object.fromEntries(
    tokens.map((value, index) => [value, `/_next/static/media/screenshot-${index}.webp`]),
  );
  return { text, tokens, sources };
};

describe("MDX component image references", () => {
  it("restores every image from real nested Steps output and preserves fenced examples", async () => {
    const compiled = await compileProcessedImages(
      [
        "<Steps>\n<Step>\n\n### Write records\n\n![Grid](/assets/grid.webp)",
        "",
        '```html\n<img src="__img0" alt="Code example" />\n```',
        "",
        "<Callout>\n\n![History](/assets/history.webp)\n\n</Callout>",
        "",
        "</Step>\n</Steps>",
        "",
        "![Outside](/assets/outside.webp)",
      ].join("\n"),
    );
    expect(compiled.tokens).toHaveLength(3);
    expect(compiled.text).toMatch(/^ {4,}<img /m);
    expect(needsLlmsImageSources(compiled.text)).toBe(true);
    expect(countUnresolvedLlmsImages(compiled.text)).toBe(3);
    const restored = restoreLlmsImageSources(compiled.text, compiled.sources);
    for (const url of Object.values(compiled.sources)) expect(restored).toContain(url);
    expect(restored).not.toContain("fd-llms-image-");
    expect(restored).toContain('<img src="__img0" alt="Code example" />');
    expect(countUnresolvedLlmsImages(restored)).toBe(0);
    expect(needsLlmsImageSources(restored)).toBe(false);
  });

  it("finds lost mappings and uncompiled image attributes inside nested components", () => {
    const text = `<Steps>\n  <Step>\n    Text.\n\n        ${image}\n\n        <Image src="hero.src" />\n  </Step>\n</Steps>`;
    expect(countUnresolvedLlmsImages(text)).toBe(2);
    expect(needsLlmsImageSources(text)).toBe(true);
    expect(restoreLlmsImageSources(text, undefined)).toBe(text);
    expect(
      countUnresolvedLlmsImages(restoreLlmsImageSources(text, { [token]: "/assets/grid.png" })),
    ).toBe(1);
  });

  it("restores root images after a compiled self-closing iframe without hiding missing mappings", async () => {
    const compiled = await compileProcessedImages(
      [
        '<iframe src="https://www.youtube.com/embed/demo" title="Demo" />',
        "",
        "![Sales](/assets/sales.webp)",
        "",
        "![Inventory](/assets/inventory.webp)",
        "",
        '```html\n<img src="__img0" alt="Example" />\n```',
      ].join("\n"),
    );
    expect(compiled.tokens).toHaveLength(2);
    expect(compiled.text).toMatch(/<iframe[^>]*\/>/);
    expect(needsLlmsImageSources(compiled.text)).toBe(true);
    expect(countUnresolvedLlmsImages(compiled.text)).toBe(2);
    expect(restoreLlmsImageSources(compiled.text, undefined)).toBe(compiled.text);
    const data = { title: "Ecommerce", getText: async () => compiled.text };
    const page: Parameters<typeof getLlmsDocText>[0] = {
      type: "page",
      path: "ecommerce.mdx",
      url: "/docs/ecommerce",
      slugs: ["ecommerce"],
      data,
    };
    await expect(getLlmsDocText(page, "Documentation", true)).rejects.toMatchObject({
      phase: "image-validation",
      unresolvedImageCount: 2,
    });
    const restored = restoreLlmsImageSources(compiled.text, compiled.sources);
    for (const url of Object.values(compiled.sources)) expect(restored).toContain(url);
    expect(restored).not.toContain("fd-llms-image-");
    expect(restored).toContain('<img src="__img0" alt="Example" />');
    expect(countUnresolvedLlmsImages(restored)).toBe(0);
  });

  it("counts and replaces each attribute once when both HTML and MDX see it", () => {
    const text = `<Callout>\n${image}\n</Callout>\n\n${image}`;
    expect(countUnresolvedLlmsImages(text)).toBe(2);
    expect(restoreLlmsImageSources(text, { [token]: "/assets/grid.png" })).toBe(
      text.replaceAll(token, "/assets/grid.png"),
    );
  });

  it("restores a mixed HTML/MDX document without stale overlapping edits or changing examples", () => {
    const second = `fd-llms-image-${"b".repeat(64)}-xx12`;
    const example = `\`\`\`html\n${image}\n\`\`\``;
    const text = [
      `<div>${image}</div>`,
      "",
      `<Steps>\n  <Step>\n    Read the screenshot.\n\n        <img src='${second}' alt='History' />\n  </Step>\n</Steps>`,
      "",
      image,
      "",
      example,
    ].join("\n");
    expect(countUnresolvedLlmsImages(text)).toBe(3);
    expect(needsLlmsImageSources(text)).toBe(true);
    const restored = restoreLlmsImageSources(text, {
      [token]: "/assets/s.png",
      [second]: "https://images.example.com/a-much-longer-history-screenshot.webp",
    });
    expect(restored).toBe(
      [
        '<div><img src="/assets/s.png" alt="Screenshot" /></div>',
        "",
        "<Steps>\n  <Step>\n    Read the screenshot.\n\n        <img src='https://images.example.com/a-much-longer-history-screenshot.webp' alt='History' />\n  </Step>\n</Steps>",
        "",
        '<img src="/assets/s.png" alt="Screenshot" />',
        "",
        example,
      ].join("\n"),
    );
    expect(countUnresolvedLlmsImages(restored)).toBe(0);
    expect(needsLlmsImageSources(restored)).toBe(false);
  });

  it("uses a broad text probe but loads sources only for complete image tokens", () => {
    expect(hasLlmsImageTokens("Ordinary documentation without compiled images.")).toBe(false);
    expect(needsLlmsImageSources("Ordinary documentation without compiled images.")).toBe(false);
    const marker = `fd-llms-image-${"c".repeat(64)}-xxx7`;
    expect(hasLlmsImageTokens(`A literal ${marker} in prose.`)).toBe(true);
    expect(needsLlmsImageSources(`A literal ${marker} in prose.`)).toBe(false);
    expect(needsLlmsImageSources(`<img src="${marker}" />`)).toBe(true);
    expect(needsLlmsImageSources(`<img src="${marker}-authored-suffix" />`)).toBe(false);
    expect(
      restoreLlmsImageSources(`<img src="${marker}-authored-suffix" />`, {
        [marker]: "/assets/grid.webp",
      }),
    ).toBe(`<img src="${marker}-authored-suffix" />`);
  });

  it("preserves inline, fenced, indented and escaped markup examples", () => {
    const examples = [
      `\`${image}\``,
      `\`\`\`mdx\n<Steps>\n  <Step>\n    ${image}\n  </Step>\n</Steps>\n\`\`\``,
      `    <Steps>\n      <Step>\n        ${image}\n      </Step>\n    </Steps>`,
      `<Callout>\n  Text.\n\n    \`\`\`\n    ${image}\n    \`\`\`\n\n  \`${image}\`\n</Callout>`,
      `<Callout>\n  &lt;img src="${token}" /&gt;\n</Callout>`,
      `<Callout>\n  <pre><code>${image}</code></pre>\n  <script>${image}</script>\n  <style>${image}</style>\n</Callout>`,
      `<Callout>\n  <svg><image href="${token}" /></svg>\n</Callout>`,
      `Ordinary ${token} text.`,
    ].join("\n\n");
    expect(needsLlmsImageSources(examples)).toBe(false);
    expect(countUnresolvedLlmsImages(examples)).toBe(0);
    expect(restoreLlmsImageSources(examples, { [token]: "/assets/grid.png" })).toBe(examples);
  });

  it("retains legacy HTML parsing when the input is not valid JSX", () => {
    const html = `<!-- Legacy HTML -->\n<img src="${token}" alt="Screenshot">\n\n<div><img src="hero.src"></div>`;
    expect(countUnresolvedLlmsImages(html)).toBe(2);
    expect(needsLlmsImageSources(html)).toBe(true);
    const restored = restoreLlmsImageSources(html, { [token]: "/assets/grid.png" });
    expect(restored).toContain('<img src="/assets/grid.png" alt="Screenshot">');
    expect(countUnresolvedLlmsImages(restored)).toBe(1);
    const examples = `\`\`\`html\n${html}\n\`\`\``;
    expect(countUnresolvedLlmsImages(examples)).toBe(0);
  });
});
