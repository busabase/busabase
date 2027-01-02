/**
 * Protocol-neutral chat UI.
 *
 * Nothing here knows about ACP or the AI SDK: components take plain values, so
 * a product built on either protocol renders the same rows, messages and
 * session list. `../transcript` adapts ACP blocks to it; buda-core adapts
 * `UIMessage` parts.
 */
export type { ChatCitation } from "./citation-markdown";
export {
  ChatCitationPill,
  type ChatSourceOpener,
  useChatCitations,
} from "./citation-pill";
export {
  ChatComposerFooter,
  ChatSendControls,
  chatComposerFrameClass,
  chatComposerTextClass,
  chatComposerToolClass,
  shouldAutoFocusComposer,
} from "./composer";
export { ChatImageLightbox, type ChatImageLightboxProps } from "./image-lightbox";
export { type ChatUiLabels, ChatUiProvider, DEFAULT_CHAT_UI_LABELS, useChatUi } from "./labels";
export {
  type ChatMarkdownComponents,
  ChatProse,
  type ChatProseProps,
  chatInlineCodeClass,
  chatMarkdownComponents,
  chatMarkdownHeadings,
} from "./markdown";
export {
  ChatCopyAction,
  ChatMessageAction,
  ChatMessageActions,
  ChatMessageCollapse,
  ChatMessageFooter,
  ChatMessageFrame,
  type ChatMessageRole,
  ChatMessageTime,
  chatRevealClass,
  isLongChatMessage,
} from "./message";
export { ChatOptionItem, chatOptionClass } from "./option-item";
export {
  ChatProcess,
  type ChatProcessProps,
  type ChatProcessStatus,
  formatChatDuration,
} from "./process";
export {
  ChatSessionAttentionDot,
  type ChatSessionFolder,
  type ChatSessionItem,
  type ChatSessionLabels,
  ChatSessionLeadIcon,
  ChatSessionList,
  type ChatSessionListProps,
  ChatSessionRenameField,
  ChatSessionRenameInput,
  ChatSessionRowContent,
  type ChatSessionStatus,
  ChatSessionStatusIcon,
  DEFAULT_CHAT_SESSION_LABELS,
  groupChatSessions,
  otherSessionsStatus,
} from "./session-list";
export {
  ChatSessionSwitcher,
  type ChatSessionSwitcherProps,
  ChatSessionTrigger,
} from "./session-switcher";
export { ChatThinking, type ChatThinkingLabels } from "./thinking";
export {
  type ChatDateGroup,
  chatDateGroup,
  formatChatDateTime,
  formatChatTime,
} from "./time";
export {
  CHAT_TOOL_BODIES,
  type ChatToolBody,
  type ChatToolBodyProps,
  chatToolBody,
} from "./tool-bodies";
export {
  ChatToolInputCard,
  type ChatToolInputCardProps,
  ChatToolOutputCard,
  type ChatToolOutputCardProps,
} from "./tool-cards";
export { ChatToolDetails } from "./tool-details";
export {
  type ChatToolStatus,
  clip,
  languageFromPath,
  normalizeToolName,
  readCommand,
  readFilePath,
  readString,
  toolDetail,
} from "./tool-fields";
export {
  ChatToolRow,
  type ChatToolRowProps,
  type ChatToolRunCounts,
  type ChatToolRunLabels,
  ChatToolRunRow,
  DEFAULT_CHAT_TOOL_RUN_LABELS,
  formatToolRunTitle,
} from "./tool-row";
export { WorkPulsePresence, WorkPulseStatus, WorkPulseText } from "./work-pulse";
