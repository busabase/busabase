import {
  type AcpBlock,
  type AcpPermissionBlock,
  type AcpUiEvent,
  type ContentBlock,
  reduceAcpEvents,
} from "@acp-ui/core/reduce";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AcpConversation, AcpTranscript } from "./acp-transcript";
import { AcpMessageView } from "./message-view";

const noop = () => undefined;

const renderBlocks = (
  blocks: AcpBlock[],
  onAnswer: (block: AcpPermissionBlock, optionId: string) => void = noop,
  props: Partial<React.ComponentProps<typeof AcpTranscript>> = {},
) => render(<AcpTranscript blocks={blocks} onAnswerPermission={onAnswer} {...props} />);

const message = (over: Partial<AcpBlock> = {}): AcpBlock =>
  ({
    kind: "message",
    id: "m1",
    role: "agent",
    variant: "message",
    text: "hello",
    ...over,
  }) as AcpBlock;

describe("messages", () => {
  it("renders a host resource card inside the message while ordinary files keep their default view", () => {
    renderBlocks(
      [
        message({
          role: "user",
          text: "inspect the page",
          attachments: [
            {
              kind: "file",
              data: "eA==",
              mimeType: "text/markdown",
              filename: "node-1",
              resource: {
                type: "resource",
                resource: { uri: "context:///node-1", text: "Reference snapshot" },
                _meta: { title: "My node" },
              },
            },
            { kind: "file", data: "eA==", mimeType: "text/plain", filename: "notes.txt" },
          ],
        }),
      ],
      noop,
      {
        slots: {
          Message: (props) => (
            <AcpMessageView
              {...props}
              renderAttachment={(attachment) =>
                attachment.resource ? <div data-testid="resource-card">My node</div> : undefined
              }
            />
          ),
        },
      },
    );
    const bubble = screen.getByTestId("acp-message-user");
    expect(bubble).toContainElement(screen.getByTestId("resource-card"));
    expect(bubble).toHaveTextContent("inspect the page");
    expect(bubble).toHaveTextContent("notes.txt");
    expect(bubble).not.toHaveTextContent("node-1");
  });

  it.each([false, true])(
    "renders custom cards in canonical content order with repeated URIs (replay=%s)",
    (replay) => {
      const content: ContentBlock[] = [
        { type: "text", text: "Before reference" },
        {
          type: "resource",
          resource: {
            uri: "context:///same-node",
            text: "Original snapshot",
            mimeType: "text/markdown",
          },
        },
        { type: "image", data: "aGVsbG8=", mimeType: "image/png" },
        { type: "text", text: "Between references" },
        {
          type: "resource",
          resource: {
            uri: "context:///same-node",
            text: "Updated snapshot",
            mimeType: "text/markdown",
          },
        },
        {
          type: "resource",
          resource: {
            uri: "context:///ordinary.txt",
            text: "Default resource content",
            mimeType: "text/plain",
          },
        },
        { type: "text", text: "After reference" },
      ];
      const events: AcpUiEvent[] = content.map((item) => ({
        type: "session_update",
        update: { sessionUpdate: "user_message_chunk", content: item },
      }));
      const blocks = reduceAcpEvents([], events);
      const renderAttachment = vi.fn((attachment: import("@acp-ui/core/reduce").AcpAttachment) => {
        const resource = attachment.resource?.resource;
        return resource?.uri === "context:///same-node" && "text" in resource ? (
          <div data-testid="resource-card">{resource.text}</div>
        ) : undefined;
      });
      // Persistence removes object identity; ordered snapshots must still match.
      const savedBlocks: AcpBlock[] = replay
        ? blocks.map((block) =>
            block.kind === "message"
              ? {
                  ...block,
                  content: structuredClone(block.content),
                  attachments: structuredClone(block.attachments),
                }
              : structuredClone(block),
          )
        : blocks;
      renderBlocks(savedBlocks, noop, {
        slots: {
          Message: (props) => <AcpMessageView {...props} renderAttachment={renderAttachment} />,
        },
      });
      const cards = screen.getAllByTestId("resource-card");
      expect(cards).toHaveLength(2);
      expect(cards[0]).toHaveTextContent("Original snapshot");
      expect(cards[1]).toHaveTextContent("Updated snapshot");
      const ordered = [
        screen.getByText("Before reference"),
        cards[0],
        screen.getByRole("img"),
        screen.getByText("Between references"),
        cards[1],
        screen.getByText("Default resource content"),
        screen.getByText("After reference"),
      ];
      for (let index = 1; index < ordered.length; index += 1) {
        expect(
          ordered[index - 1].compareDocumentPosition(ordered[index]) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      }
      expect(renderAttachment).toHaveBeenCalledTimes(4);
      expect(screen.getByRole("img")).toHaveAttribute("src", "data:image/png;base64,aGVsbG8=");
    },
  );

  // The headline capability neither prior ACP implementation had: both rendered
  // raw text, so an agent replying with a list or a code fence showed literal
  // asterisks and backticks.
  it("renders agent markdown as markdown", () => {
    renderBlocks([message({ text: "# Heading\n\n- one\n- two" })]);
    expect(screen.getByRole("heading", { name: "Heading" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("puts a user message on the user side and an agent message on the other", () => {
    renderBlocks([
      message({ id: "u1", role: "user", text: "hi" }),
      message({ id: "a1", role: "agent", text: "hello" }),
    ]);
    expect(screen.getByTestId("acp-message-user")).toHaveTextContent("hi");
    expect(screen.getByTestId("acp-message-agent")).toHaveTextContent("hello");
  });

  it("renders a thought as a reasoning panel, not as a reply bubble", () => {
    renderBlocks([message({ variant: "thought", text: "let me think" })]);
    expect(screen.getByTestId("acp-thought")).toBeInTheDocument();
    expect(screen.queryByTestId("acp-message-agent")).not.toBeInTheDocument();
  });

  it("localizes the reasoning label supplied by a host", () => {
    renderBlocks([message({ variant: "thought", text: "考え中" })], noop, {
      labels: {
        reasoning: {
          thinking: "考え中…",
          brief: "少し考えました",
          duration: (seconds) => `${seconds} 秒考えました`,
        },
      },
    });
    expect(screen.getByTestId("acp-thought")).toHaveTextContent("少し考えました");
  });
});

describe("conversation activity", () => {
  it("replaces the empty state with host activity inside the scroll surface", () => {
    render(
      <AcpConversation
        activity={<div data-testid="activity">Connecting</div>}
        blocks={[]}
        emptyTitle="Connected"
        onAnswerPermission={noop}
      />,
    );

    expect(screen.getByTestId("activity")).toHaveTextContent("Connecting");
    expect(screen.queryByText("Connected")).not.toBeInTheDocument();
  });

  it("preserves transcript spacing when activity is appended", () => {
    render(
      <AcpConversation
        activity={<div data-testid="activity">Working</div>}
        blocks={[
          message({ id: "a1", text: "First reply" }),
          message({ id: "a2", text: "Second reply" }),
        ]}
        onAnswerPermission={noop}
      />,
    );

    const transcript = screen.getAllByTestId("acp-message-agent")[0].parentElement;
    const activityContainer = screen.getByTestId("activity").parentElement;

    expect(transcript).toHaveClass("flex", "flex-col", "gap-4");
    expect(activityContainer).toHaveClass("flex", "flex-col", "gap-4");
  });
});

describe("attachments", () => {
  it("renders an image attachment inside the message bubble", () => {
    renderBlocks([
      message({
        text: "here's a screenshot",
        attachments: [{ kind: "image", data: "abc123", mimeType: "image/png" }],
      }),
    ]);
    const img = screen.getByRole("img");
    expect(img).toHaveAttribute("src", "data:image/png;base64,abc123");
  });

  it("renders text and an attachment together, not one or the other", () => {
    renderBlocks([
      message({
        text: "check this out",
        attachments: [{ kind: "image", data: "abc123", mimeType: "image/png" }],
      }),
    ]);
    expect(screen.getByText("check this out")).toBeInTheDocument();
    expect(screen.getByRole("img")).toBeInTheDocument();
  });

  it("renders an attachment-only message (no caption) without an empty paragraph", () => {
    renderBlocks([
      message({ text: "", attachments: [{ kind: "image", data: "x", mimeType: "image/png" }] }),
    ]);
    expect(screen.getByRole("img")).toBeInTheDocument();
  });

  it("renders multiple attachments on one message", () => {
    renderBlocks([
      message({
        text: "two shots",
        attachments: [
          { kind: "image", data: "one", mimeType: "image/png" },
          { kind: "image", data: "two", mimeType: "image/jpeg" },
        ],
      }),
    ]);
    expect(screen.getAllByRole("img")).toHaveLength(2);
  });

  it("renders nothing extra for a message with no attachments", () => {
    renderBlocks([message({ text: "plain text" })]);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("names a file attachment instead of showing an anonymous icon", () => {
    renderBlocks([
      message({
        text: "here you go",
        attachments: [
          {
            kind: "file",
            data: "JVBERi0=",
            mimeType: "application/pdf",
            filename: "q3-report.pdf",
          },
        ],
      }),
    ]);
    expect(screen.getByText("q3-report.pdf")).toBeInTheDocument();
    // A document is not an <img>, and must not materialise a data: URL it
    // would never display — that would double a multi-megabyte payload.
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("renders an image and a file side by side, each in its own strip", () => {
    renderBlocks([
      message({
        text: "both",
        attachments: [
          { kind: "image", data: "abc", mimeType: "image/png" },
          { kind: "file", data: "def", mimeType: "text/csv", filename: "rows.csv" },
        ],
      }),
    ]);
    expect(screen.getByRole("img")).toBeInTheDocument();
    expect(screen.getByText("rows.csv")).toBeInTheDocument();
  });
});

describe("tool calls", () => {
  const tool = (status: string): AcpBlock =>
    ({
      kind: "tool_call",
      id: "t1",
      title: "Read package.json",
      toolKind: "read",
      status,
    }) as AcpBlock;

  it.each([
    ["pending", "Pending"],
    ["in_progress", "Running"],
    ["completed", "Completed"],
    ["failed", "Error"],
  ])("shows %s as %s", (status, label) => {
    renderBlocks([tool(status)]);
    expect(screen.getByTestId("acp-tool-call")).toHaveTextContent(label);
    expect(screen.getByTestId("acp-tool-call")).toHaveTextContent("Read package.json");
  });

  it("localizes the visible state badge on an individual tool call", () => {
    renderBlocks([tool("completed")], noop, {
      labels: { toolStatuses: { "output-available": "已完成" } },
    });
    expect(screen.getByTestId("acp-tool-call")).toHaveTextContent("已完成");
    expect(screen.getByTestId("acp-tool-call")).not.toHaveTextContent("Completed");
  });

  it("distinguishes pending from running in a host-provided status catalog", () => {
    const labels = {
      toolStatuses: { "input-streaming": "等待中", "input-available": "运行中" },
    } as const;
    const pending = renderBlocks([tool("pending")], noop, { labels });
    expect(screen.getByTestId("acp-tool-call")).toHaveTextContent("等待中");
    pending.unmount();
    renderBlocks([tool("in_progress")], noop, { labels });
    expect(screen.getByTestId("acp-tool-call")).toHaveTextContent("运行中");
  });

  // The structural fix carried through from the core: one call is one row, no
  // matter how many `tool_call_update`s it received.
  it("renders one row per tool call", () => {
    renderBlocks([tool("completed")]);
    expect(screen.getAllByTestId("acp-tool-call")).toHaveLength(1);
  });

  // buda's "Explored N files, ran N commands" pattern: 2+ consecutive tool
  // calls collapse into one summary row rather than N flat rows.
  it("collapses consecutive tool calls into one run, buda-style", () => {
    renderBlocks([tool("completed"), tool("completed")]);
    expect(screen.getAllByTestId("acp-tool-run")).toHaveLength(1);
    expect(screen.queryByTestId("acp-tool-call")).not.toBeInTheDocument();
  });

  it("uses the host's tool-run labels", () => {
    renderBlocks([tool("completed"), tool("completed")], noop, {
      labels: {
        tools: {
          explored: (count) => `探索 ${count} 文件`,
          searched: (count) => `搜索 ${count} 次`,
          edited: (count) => `编辑 ${count} 文件`,
          ran: (count) => `执行 ${count} 命令`,
          usedTools: (count) => `使用 ${count} 工具`,
        },
      },
    });
    expect(screen.getByTestId("acp-tool-run")).toHaveTextContent("探索 2 文件");
  });

  it("does not merge tool calls separated by a message", () => {
    renderBlocks([tool("completed"), tool("completed"), message(), tool("completed")]);
    expect(screen.getAllByTestId("acp-tool-run")).toHaveLength(1);
    expect(screen.getAllByTestId("acp-tool-call")).toHaveLength(1);
  });
});

describe("permission", () => {
  const permission = (over: Partial<AcpPermissionBlock> = {}): AcpBlock =>
    ({
      kind: "permission",
      id: "p1",
      title: "Run `rm -rf build`?",
      options: [
        { optionId: "once", name: "Allow once", kind: "allow_once" },
        { optionId: "always", name: "Always allow", kind: "allow_always" },
        { optionId: "no", name: "Reject", kind: "reject_once" },
      ],
      resolution: "pending",
      ...over,
    }) as AcpBlock;

  // The reason the whole stack bypasses the AI SDK: a boolean `approved` cannot
  // carry these three distinct answers.
  it("offers every option as its own button", async () => {
    const onAnswer = vi.fn();
    renderBlocks([permission()], onAnswer);

    for (const name of ["Allow once", "Always allow", "Reject"]) {
      expect(screen.getByRole("button", { name })).toBeEnabled();
    }

    await userEvent.click(screen.getByRole("button", { name: "Always allow" }));
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer.mock.calls[0][1]).toBe("always");
  });

  // busabase blocks indefinitely and deliberately never auto-approves. If this
  // component ever answered on its own, that security property would be gone
  // and nothing else in the stack would notice.
  it("never answers on its own", () => {
    const onAnswer = vi.fn();
    renderBlocks([permission()], onAnswer);
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("disables the buttons while an answer is in flight", () => {
    renderBlocks([permission({ resolution: "answering" })]);
    expect(screen.getByRole("button", { name: "Allow once" })).toBeDisabled();
  });

  it("shows which option was chosen once resolved", () => {
    renderBlocks([permission({ resolution: { optionId: "always" } })]);
    expect(screen.getByTestId("acp-permission-answer")).toHaveTextContent("Always allow");
    expect(screen.queryByRole("button", { name: "Allow once" })).not.toBeInTheDocument();
  });

  it("uses translated permission status copy without changing the agent's options", () => {
    renderBlocks([permission({ resolution: { optionId: "always" } })], noop, {
      labels: { permissionAnswered: "已回答：" },
    });
    expect(screen.getByTestId("acp-permission-answer")).toHaveTextContent("已回答： Always allow");
  });

  it("shows no countdown when the host set no deadline (busabase)", () => {
    renderBlocks([permission()]);
    expect(screen.queryByTestId("acp-permission-countdown")).not.toBeInTheDocument();
  });

  it("counts down when the host set a deadline (acprouter)", () => {
    const timeoutAt = new Date(Date.now() + 90_000).toISOString();
    renderBlocks([permission({ timeoutAt })]);
    expect(screen.getByTestId("acp-permission-countdown")).toHaveTextContent(/Times out in 9\ds/);
  });

  it("localizes a countdown when the host provides deadline copy", () => {
    const timeoutAt = new Date(Date.now() + 60_000).toISOString();
    renderBlocks([permission({ timeoutAt })], noop, {
      labels: { permissionTimeout: (count) => `剩余 ${count} 秒` },
    });
    expect(screen.getByTestId("acp-permission-countdown")).toHaveTextContent(/剩余 \d+ 秒/);
  });
});

describe("notes", () => {
  it("renders a session note", () => {
    renderBlocks([{ kind: "note", id: "n1", text: "No workspace access." }]);
    expect(screen.getByTestId("acp-note")).toHaveTextContent("No workspace access.");
  });

  it("marks a terminal note distinctly", () => {
    renderBlocks([{ kind: "note", id: "n1", text: "Session ended", ended: true }]);
    expect(screen.getByTestId("acp-note-ended")).toBeInTheDocument();
  });
});

// The headless half of the design: a host swaps one renderer without
// reimplementing the reduction or forking the package.
describe("slots", () => {
  it("uses an injected block renderer instead of the default", () => {
    renderBlocks([{ kind: "note", id: "n1", text: "hi" }], noop, {
      slots: { Note: ({ block }) => <div data-testid="custom-note">{block.text}</div> },
    });
    expect(screen.getByTestId("custom-note")).toBeInTheDocument();
    expect(screen.queryByTestId("acp-note")).not.toBeInTheDocument();
  });

  it("uses an injected tool-run renderer instead of the default", () => {
    const tool = (id: string): AcpBlock =>
      ({ kind: "tool_call", id, title: id, toolKind: "read", status: "completed" }) as AcpBlock;
    renderBlocks([tool("t1"), tool("t2")], noop, {
      slots: { ToolRun: ({ blocks }) => <div data-testid="custom-run">{blocks.length}</div> },
    });
    expect(screen.getByTestId("custom-run")).toHaveTextContent("2");
    expect(screen.queryByTestId("acp-tool-run")).not.toBeInTheDocument();
  });

  it("uses an injected markdown engine", () => {
    renderBlocks([message({ text: "# Heading" })], noop, {
      slots: { Markdown: ({ children }) => <pre data-testid="raw">{children}</pre> },
    });
    expect(screen.getByTestId("raw")).toHaveTextContent("# Heading");
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });
});

describe("what can be done with a message", () => {
  const turn = (over: Partial<AcpBlock> = {}): AcpBlock =>
    ({ kind: "turn", id: "t1", status: "completed", ...over }) as AcpBlock;
  const tool = (over: Partial<AcpBlock> = {}): AcpBlock =>
    ({
      kind: "tool_call",
      id: "c1",
      title: "Read",
      status: "completed",
      turnId: "t1",
      ...over,
    }) as AcpBlock;
  const copied = () => {
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text: string) => void written.push(text) },
      configurable: true,
    });
    return written;
  };
  const show = (
    blocks: AcpBlock[],
    props: Partial<React.ComponentProps<typeof AcpTranscript>> = {},
  ) => renderBlocks(blocks, noop, { messageActions: true, ...props });
  const exchange = [
    message({ id: "u1", role: "user", text: "fix it", turnId: "t1" }),
    turn({ endedAt: "2020-01-01T00:00:00Z" } as Partial<AcpBlock>),
    message({ id: "a1", text: "Looking first.", turnId: "t1" }),
    tool(),
    message({ id: "a2", text: "Fixed.", turnId: "t1" }),
    message({ id: "a3", text: "Tests pass.", turnId: "t1" }),
  ];

  it("copies the question, and the answer without the talk that came before the work", async () => {
    const written = copied();
    show(exchange);
    const buttons = screen.getAllByRole("button", { name: "Copy message" });
    expect(buttons).toHaveLength(2);
    for (const button of buttons) await userEvent.click(button);
    expect(written).toEqual(["fix it", "Fixed.\n\nTests pass."]);
  });

  it("dates the answer by when the turn ended", () => {
    const { container } = show(exchange);
    expect(container.querySelector("time")).toHaveAttribute("datetime", "2020-01-01T00:00:00Z");
  });

  it("offers nothing on an answer that is still being written", () => {
    show(exchange.slice(0, 5), { streaming: true });
    expect(screen.getAllByRole("button", { name: "Copy message" })).toHaveLength(1);
  });

  it("adds nothing in a host that draws its own", () => {
    show(exchange, { messageActions: false });
    expect(screen.queryByRole("button", { name: "Copy message" })).not.toBeInTheDocument();
  });
});
