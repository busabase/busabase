import { type AcpMessageBlock, type AcpUiEvent, reduceAcpEvents } from "@acp-ui/core/reduce";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { AcpTranscript } from "./acp-transcript";
import { citationPresentation, citationsInRun } from "./citations";

const source = {
  type: "resource_link",
  name: "Documentation",
  uri: "https://example.com/docs",
  _meta: { "bunny-agent/sourceId": "source" },
};
const contract = {
  schema_version: 1,
  offset_unit: "unicode-code-points",
  processing: "complete",
  annotations: [
    {
      type: "url_citation",
      start_index: 5,
      end_index: 8,
      url: "https://example.com/docs",
      title: "Documentation",
    },
  ],
  bindings: [
    {
      annotation_index: 0,
      source_id: "source",
      origin: "explicit_source_marker",
      tool_call_ids: [],
    },
  ],
};
const chunk = (content: unknown, metadata?: unknown): AcpUiEvent => ({
  type: "session_update",
  update: {
    sessionUpdate: "agent_message_chunk",
    messageId: "answer",
    content,
    ...(metadata
      ? {
          _meta: {
            "bunny-agent/providerMetadata": { "bunny-agent": { citation_contract: metadata } },
          },
        }
      : {}),
  } as never,
});
function answer(metadata: unknown = contract): AcpMessageBlock {
  return reduceAcpEvents(
    [],
    [
      chunk({ type: "text", text: "😀 中文 [1]" }),
      chunk(source),
      chunk({ type: "text", text: "" }, metadata),
    ],
  )[0] as AcpMessageBlock;
}

describe("citation contract adaptation", () => {
  it("preserves late metadata and converts code-point offsets without modifying canonical text", () => {
    const block = answer();
    expect(block.text).toBe("😀 中文 [1]");
    expect(block._meta).toHaveProperty("bunny-agent/providerMetadata");
    expect(block.content).toHaveLength(3);
    const presentation = citationPresentation(block);
    expect(presentation.kind).toBe("valid");
    expect(presentation.citations[0]).toMatchObject({
      start: 6,
      end: 9,
      sourceId: "source",
      generatedMarker: true,
    });
    expect(block.text).toBe("😀 中文 [1]");
  });
  it("names the source in the sentence and opens it on click, after a serialized replay", async () => {
    const replay = JSON.parse(JSON.stringify([answer()]));
    render(<AcpTranscript blocks={replay} onAnswerPermission={() => undefined} />);
    const pill = screen.getByRole("button", { name: "Open source: Documentation" });
    expect(pill).toHaveTextContent(/^Documentation$/);
    expect(screen.queryByText("[1]")).toBeNull();
    await userEvent.click(pill);
    expect(screen.getByRole("link", { name: /Documentation/ })).toHaveAttribute(
      "href",
      "https://example.com/docs",
    );
  });
  it("keeps the marker out of copied text", async () => {
    const user = userEvent.setup();
    render(
      <AcpTranscript blocks={[answer()]} onAnswerPermission={() => undefined} messageActions />,
    );
    await user.click(screen.getByRole("button", { name: "Copy message" }));
    expect(await navigator.clipboard.readText()).toBe("😀 中文");
  });
  it("rejects unmatched, unsafe, overlapping and malformed citations", () => {
    expect(
      citationPresentation(
        answer({
          ...contract,
          annotations: [{ ...contract.annotations[0], url: "https://different.example/" }],
        }),
      ).kind,
    ).toBe("invalid");
    expect(
      citationPresentation(
        answer({
          ...contract,
          annotations: [{ ...contract.annotations[0], url: "javascript:alert(1)" }],
        }),
      ).kind,
    ).toBe("invalid");
    expect(
      citationPresentation(
        answer({ ...contract, annotations: [{ ...contract.annotations[0], end_index: 99 }] }),
      ).kind,
    ).toBe("invalid");
    expect(
      citationPresentation(
        answer({ ...contract, bindings: [contract.bindings[0], contract.bindings[0]] }),
      ).kind,
    ).toBe("invalid");
    expect(citationPresentation(answer({ ...contract, schema_version: 2 })).kind).toBe("absent");
    const block = answer();
    block.content?.push({ ...source, uri: "https://conflicting.example/" } as never);
    expect(citationPresentation(block).kind).toBe("invalid");
  });
  it("gives each run of text only its own citations, counted from its start", () => {
    const at = (start: number, end: number) => ({
      start,
      end,
      url: "https://example.com/docs",
      title: "Docs",
      sourceId: "source",
    });
    expect(citationsInRun([at(1, 4), at(10, 12), at(19, 22)], 8, 12)).toEqual([at(2, 4)]);
  });
  it("projects a citation into the correct interleaved text segment", async () => {
    const metadata = {
      ...contract,
      annotations: [{ ...contract.annotations[0], start_index: 2, end_index: 3 }],
      bindings: [{ ...contract.bindings[0], origin: "provider" }],
    };
    const blocks = reduceAcpEvents(
      [],
      [
        chunk({ type: "text", text: "😀 " }),
        chunk({ type: "image", data: "eA==", mimeType: "image/png" }),
        chunk({ type: "text", text: "后" }),
        chunk(source),
        chunk({ type: "text", text: "" }, metadata),
      ],
    );
    render(<AcpTranscript blocks={blocks} onAnswerPermission={() => undefined} />);
    await userEvent.click(screen.getByRole("button", { name: "后" }));
    expect(screen.getByRole("link", { name: /Documentation/ })).toHaveAttribute(
      "href",
      "https://example.com/docs",
    );
    expect(screen.getByRole("img")).toBeVisible();
  });
});
