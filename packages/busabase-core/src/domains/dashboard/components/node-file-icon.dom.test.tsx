// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { nodeIconGlyph, resolveNodeIcon } from "../helpers/node-icons";

const file = { fileName: "notes.pdf", mimeType: "application/pdf" };

describe("File node sidebar icon", () => {
  it("draws the current file's format and keeps the sidebar's icon class", () => {
    const Icon = nodeIconGlyph(resolveNodeIcon({ type: "file", file }));
    const { container } = render(<Icon className="size-4" />);
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("data-attachment-file-kind")).toBe("pdf");
    expect(svg?.classList.contains("size-4")).toBe(true);
  });

  it("keeps a custom emoji over the format artwork", () => {
    expect(resolveNodeIcon({ type: "file", file, icon: { type: "emoji", value: "📘" } }).kind).toBe(
      "emoji",
    );
  });

  it("falls back to the type icon while the file is unknown", () => {
    expect(resolveNodeIcon({ type: "file" }).kind).toBe("type");
  });
});
