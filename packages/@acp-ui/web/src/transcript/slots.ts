import type {
  AcpAttachment,
  AcpMessageBlock,
  AcpNoteBlock,
  AcpPermissionBlock,
  AcpToolCallBlock,
  ContentBlock,
} from "@acp-ui/core/reduce";
import type { ToolPart } from "kui/ai-elements/tool";
import type { ComponentType, ReactNode } from "react";
import type { ChatCitation } from "../chat/citation-markdown";
import type { ChatThinkingLabels } from "../chat/thinking";
import type { AcpResourceLabels, AcpResourceResolver } from "./resource-view";
import type { AcpToolDetailLabels } from "./tool-call-view";
import type { AcpToolRunLabels } from "./tool-run-view";

export type AcpReasoningLabels = ChatThinkingLabels;

/**
 * The markdown renderer. Defaults to `ChatProse` (kui's Streamdown with the
 * shared chat typography).
 *
 * Injectable because the *engine* is a binding concern, not a core one: buda
 * ships a heavily customised Streamdown with its own link/code/image overrides,
 * and a consumer that wants that look passes it here rather than forking this
 * package.
 */
export type AcpMarkdownComponent = ComponentType<{
  children: string;
  /** Sources cited in exactly this text; a renderer that rewrites it must drop them. */
  citations?: readonly ChatCitation[];
}>;

export interface AcpMessageViewProps {
  block: AcpMessageBlock;
  /** True while this block is the tail of a still-streaming turn. */
  streaming?: boolean;
  /** Text for the message's copy button; no footer without it. */
  copyText?: string;
  /** When it was sent or finished; shown next to the copy button. */
  at?: string;
  /** Fold the message: it is long, and no longer the latest one. */
  collapsible?: boolean;
  Markdown: AcpMarkdownComponent;
  reasoningLabel?: AcpReasoningLabels;
  resolveResource?: AcpResourceResolver;
  resourceLabels?: Partial<AcpResourceLabels>;
  /** Host-specific resource cards; undefined retains the default attachment view. */
  renderAttachment?: (attachment: AcpAttachment, index: number) => ReactNode | undefined;
  /** Host-specific non-text content; undefined retains the shared content view. */
  renderContent?: (content: ContentBlock, index: number) => ReactNode | undefined;
}

export interface AcpToolCallViewProps {
  block: AcpToolCallBlock;
  outcomeLabels?: { cancelled?: string; interrupted?: string };
  resolveResource?: AcpResourceResolver;
  resourceLabels?: Partial<AcpResourceLabels>;
  statusLabels?: Partial<Record<ToolPart["state"], string>>;
  detailLabels?: Partial<AcpToolDetailLabels>;
}

export interface AcpToolRunViewProps {
  /** Two or more consecutive tool calls, collapsed into one row. */
  blocks: AcpToolCallBlock[];
  detailLabels?: Partial<AcpToolDetailLabels>;
  outcomeLabels?: { cancelled?: string; interrupted?: string };
  resolveResource?: AcpResourceResolver;
  resourceLabels?: Partial<AcpResourceLabels>;
  labels?: AcpToolRunLabels;
  statusLabels?: Partial<Record<ToolPart["state"], string>>;
}

export interface AcpPermissionViewProps {
  block: AcpPermissionBlock;
  onAnswer: (optionId: string) => void;
  answeredLabel?: string;
  cancelledLabel?: string;
  confirmationUnknownLabel?: string;
  retryLabel?: string;
  timeoutLabel?: (count: number) => string;
  timingOutLabel?: string;
}

export interface AcpNoteViewProps {
  block: AcpNoteBlock;
}

/**
 * Per-block renderer overrides.
 *
 * This is the headless half of the design: `@acp-ui/core` decides *what* the
 * conversation contains, and a host that needs a different look replaces one
 * renderer without reimplementing the reduction. Every slot is optional; the
 * defaults are the components in this package.
 */
export interface AcpTranscriptSlots {
  Message?: ComponentType<AcpMessageViewProps>;
  ToolCall?: ComponentType<AcpToolCallViewProps>;
  /** Renders a run of 2+ consecutive tool calls. A lone tool call uses `ToolCall` instead. */
  ToolRun?: ComponentType<AcpToolRunViewProps>;
  Permission?: ComponentType<AcpPermissionViewProps>;
  Note?: ComponentType<AcpNoteViewProps>;
  Markdown?: AcpMarkdownComponent;
  /** Shown when there are no blocks yet. */
  empty?: ReactNode;
}
