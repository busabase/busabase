# @acp-ui/web

Tailwind hosts must include this package's source in class discovery. For example,
the Busabase app stylesheet includes `@source "../../../../packages/@acp-ui/web/src";`.
Scanning only the host's components omits binding-specific utility classes, which
can clip long ACP messages and tool/permission titles in compact panels.

The web binding layer for [`@acp-ui/core`](../core). The core decides *what* an ACP conversation
contains; this package decides what it looks like, using `kui` and `kui/ai-elements`.

## Usage

```tsx
import { reduceAcpEvent, reduceAcpEvents } from "@acp-ui/core/reduce";
import { AcpComposer } from "@acp-ui/web/composer";
import { AcpConversation } from "@acp-ui/web/transcript";

const [blocks, setBlocks] = useState(() => reduceAcpEvents([], persistedEvents));
// …then per live event: setBlocks((prev) => reduceAcpEvent(prev, event))

<AcpConversation
  blocks={blocks}
  streaming={sending}
  onAnswerPermission={(block, optionId) => answerPermission(block, optionId)}
  onAnswerInput={(block, response) => answerInput(block, response)}
  resolveResource={(resource) => resolveAuthorizedResource(resource)}
/>;
<AcpComposer disabled={!sessionId || sending} onSend={sendPrompt} sending={sending} />;
```

The entry points are separate, so a migration can be split into independently verifiable steps:

| | |
| --- | --- |
| `./chat` | The chat UI itself, for any protocol: messages, process and thinking, tool rows and their bodies, prose, sources, answer options, the look of the input box, session list. See "One chat UI for two protocols". |
| `./transcript`'s `AcpTranscript` | Just the block list. Drops into an existing scroll container. |
| `./transcript`'s `AcpConversation` | `AcpTranscript` inside kui's stick-to-bottom `Conversation`, with the scroll-to-latest button and an empty state. Needs a height-bounded parent. |
| `./composer`'s `AcpComposer` | The prompt box. A host computes `disabled`/`placeholder` from its own richer session state. See "One composer per conversation". |

## What each block becomes

| Block | Rendered as | Notably |
| --- | --- | --- |
| `message` | `Message` + `MessageContent` + `Response` | **Markdown.** Both implementations this replaces rendered raw text. |
| `message` (`variant: "thought"`) | `ChatThinking` from `./chat` | Open while it streams, then one quiet line: "Thought for N seconds". |
| `tool_call` (solo) | `ChatToolRow` + `ChatToolDetails` from `./chat` | One row per call, status updating in place; commands, reads, searches and fetches get their own body, with Raw one click away. |
| `tool_call` (2+ consecutive) | `AcpToolRunView` — a `Collapsible` wrapping the same per-call rows | buda's "Explored 3 files, ran 2 commands" pattern — see below. |
| `permission` | `Alert` + `Button` per option | The one block that does **not** reuse an `ai-elements` component — see below. |
| `note` | `Alert` (`destructive` when `ended`) | Session-level messages. |
| `plan` | Full checklist snapshot | Shows actual pending/in-progress/completed entries. |
| `turn` / `step` | `ChatProcess` from `./chat`, and step rows | Running processes expand; completed processes collapse while all final answer blocks stay visible. |
| `resource` | Named preview/download card | A host resolves remote URIs into authorized URLs; remote `file://` paths never become browser links. |
| `job` | Background job status card | Updates one card by stable identity. |
| `input_request` | Primitive structured form, answers as `ChatOptionItem` rows from `./chat` | Supports single/multiple choices and free text; confirmed answers and cancelled requests are read-only. |

## One chat UI for two protocols

Buda's own agent streams AI SDK `UIMessage` parts; Busabase, ACP Router and Buda's Codex and
Claude Code sessions stream ACP. The data stays apart (see "On the AI SDK"), but what the user
sees is the same chat, so it is written once, in `src/chat/`:

| Who | Turns | Into |
| --- | --- | --- |
| `src/transcript/` here | ACP blocks | props of the `./chat` components |
| `buda-core/src/components/agents/task/` | `UIMessage` parts | props of the same components |

Three rules keep it shareable:

1. **Plain values in.** A `./chat` component takes strings, dates and callbacks, never a protocol
   type. `src/__tests__/boundary.test.ts` fails when `src/chat/` imports ACP code.
2. **No words of its own.** English defaults live in `labels.tsx`; a product passes its
   translations once through `<ChatUiProvider labels={…} locale={…}>`.
3. **What a product adds, it slots in.** Buda's file cards, forwarding and deletion are passed as
   children or actions; they do not become flags here.

What is shared, so that nobody writes it a second time:

| Part | Component |
| --- | --- |
| Message frame, folding, copy, time | `ChatMessageFrame`, `ChatMessageCollapse`, `ChatMessageActions` |
| "Working for 12s", waiting, stopped, failed | `ChatProcess` |
| Thoughts, and the line shown before anything arrives | `ChatThinking`, `WorkPulseStatus` |
| Tool rows, grouped rows, command / file / search / fetch bodies | `ChatToolRow`, `ChatToolRunRow`, `ChatToolDetails` |
| Answers and the sources in their sentences | `ChatProse`, `ChatCitationPill` |
| A question's answers, one or several | `ChatOptionItem` |
| Input box: frame, text, footer, send / queue / stop | `chatComposer*Class`, `ChatComposerFooter`, `ChatSendControls` |
| Sessions: list with search, days and folders, menu behind the title, rename | `ChatSessionList`, `ChatSessionSwitcher`, `ChatSessionRenameField`, `ChatSessionRenameInput` |
| Whether a chat that just opened may take the caret | `shouldAutoFocusComposer` |

React Native cannot render these, but reads the same sources from an answer:
`@acp-ui/web/chat/citation-markdown` has no React in it.

To change how chats look, change `src/chat/`. If a change only makes sense for one product, it
belongs in that product's adapter.

```tsx
import { ChatSessionSwitcher, ChatUiProvider } from "@acp-ui/web/chat";

<ChatUiProvider labels={translated} locale="zh-CN">
  <ChatSessionSwitcher
    title={current.title}
    sessions={sessions}
    activeId={current.id}
    onSelect={open}
    onRename={rename}
  />
</ChatUiProvider>;
```

Hosts also import the animations and scrollbar once, in their global stylesheet:
`@import "@acp-ui/web/chat.css";` (or by relative path inside this monorepo).

`AcpConversation` puts a copy button and the time under a message; `AcpTranscript` leaves them out
(`messageActions`), because its host usually draws its own.

A session list shows what the host has loaded. When there are more, the host passes `folders` for
groups of its own (Buda's projects), `onQueryChange` to search on its server, and `searchResults`
for what came back; the list merges them with the loaded ones and keeps filtering by what is typed.

## One composer per conversation

Give `AcpComposer` a `key` per conversation, so that one session's text never lands in another:

- `onUnsent(text)` hands over what was not sent when it goes away, and `initialText` puts it back.
- `holdSend` keeps the field open while the agent works: the next message can be written, not sent.
- `autoFocus` puts the caret in it, except on touch devices and when the user is already in a menu
  or another field.

A new session should open at the click, not at the server's answer. Keep the `key` when it gets its
real id, or the composer is replaced while the user types; Busabase's `useOpeningSession` does this.

## Tool-run grouping

`@acp-ui/core/group`'s `groupConsecutiveToolCalls` collapses runs of 2+ consecutive `tool_call`
blocks before this package ever renders them; a lone tool call still renders solo. The group
opens by default while any call in it is still `pending`/`in_progress` (matching buda's
`defaultOpen={isRunning}` — once opened by the user, or by having been live, it stays open
until toggled, it does not auto-collapse the instant the last call settles) and shows a check
once every call has. The summary title ("Explored 2 files, ran 1 command") is built from
`AcpToolRunView`'s `labels` prop, English by default and overridable — same "core owns
arithmetic, app owns string" split as `@kaiui/core`.

## Fidelity and host callbacks

Tool details render ACP text/media, file diffs, affected locations and terminal references.
Known parent tool metadata produces expandable subtask groups. Raw values remain available
in an explicit disclosure alongside structured output.

`resolveResource` receives the original stable resource descriptor and returns a refreshed
URI/preview URI with the same identity. Images, audio, video, PDFs and bounded text previews
stay in the panel; opening or downloading uses only allowed URLs. A failed resolution is
retryable without exposing the agent credential to the browser.

The isolated citation adapter accepts only matching versioned source bindings and code-point
ranges. It turns them into `ChatCitation`s, and `./chat` draws those as pills in the sentence they
support; code, HTML, existing links and the canonical text stay as they are. Unsupported metadata
falls back to the original content.

`onAnswerInput` handles elicitation responses (`accept`, `decline`, `cancel`) separately from
`onAnswerPermission`. During delivery, fields and options are disabled. If acknowledgement
is uncertain, retry uses the recorded answer/option rather than offering a different decision.
Process, resource, input and permission labels are configurable by the host; source labels come
from `ChatUiProvider`.

## Why permission is hand-built

`kui` ships `<Confirmation>`, but it renders the AI SDK's approval state, which is
`approved: boolean`. ACP's `session/request_permission` carries a *list* of options — "allow
once", "always allow", "reject" — and a boolean cannot express which one the user picked. This
is the same mismatch that is the reason `@acp-ui/*` exists apart from `@kaiui/*`, showing up at
the component layer.

Nothing in this package ever answers on the user's behalf: busabase blocks indefinitely and
deliberately never auto-approves, which is a security property, so the timeout hint renders only
when the host supplied a deadline (acprouter's 5 minutes). A test pins both halves.

## Swapping renderers

`AcpMessageContent` exposes the same canonical content body used by the default
`AcpMessageView`. A host can put that body inside its existing message shell
without copying attachment order, resource or citation rendering. Buda uses
this seam with its existing message actions and Markdown renderer.

The `@acp-ui/web/model-picker` entry also exports `AcpModePicker`. Hosts pass
confirmed mode values, native labels and the configuration callback; the shared
control does not optimistically change the host's selected mode.

Message, tool, tool-group, permission and note renderers, plus the Markdown engine, are optional slots. Rich resource access uses the host resolver callback:

```tsx
<AcpConversation
  blocks={blocks}
  onAnswerPermission={answer}
  slots={{
    Markdown: BudaMarkdownRenderer, // buda's customised Streamdown
    Permission: MyPermissionCard,
  }}
/>
```

This is the headless half of the design: a host that needs a different look replaces one
renderer instead of reimplementing the reduction or forking the package.

## On the AI SDK

`kui` depends on `ai` for its own types, so the AI SDK is unavoidably in this package's
*transitive* type graph — unlike `@acp-ui/core`, which forbids it outright. What this package
must not do is reach past `kui` and model anything on `UIMessage`; the moment it does, the
reason `@acp-ui/*` is separate from `@kaiui/*` has quietly evaporated.
`src/__tests__/boundary.test.ts` enforces that no `ai` / `@ai-sdk/*` / `@kaiui/core` import or
dependency appears here.

`src/transcript/tool-status.ts` is the sanctioned seam: ACP's four tool statuses map onto four
kui states whose labels already read correctly, declared as a structural subset rather than an
`ai` import.

## Status

Wired into Buda, `acprouter` and `busabase` — hosts drive their transcript, composer, tool-run
grouping, attachments, cancel/stop and session-level usage/title through this package.
Package tests cover reduction parity, rich content, forms, resource resolution, process
collapse, citations and interaction receipt races. Host applications own transport and
browser acceptance against their real ACP services.

## Optional text context drafts

Hosts may pass `draft: { id, text, resourceContext?: AcpResourceContext[] }` or
`decodePaste(clipboardData: DataTransfer)` to stage complete text snapshots. The host
owns schema, size, origin and plain-text consistency validation. Returning `undefined`
or an empty array (or throwing) preserves ordinary text/file paste. The composer never
reads the clipboard proactively. Each explicit insertion should have a fresh context
id; each draft id is applied at most once per mounted composer and acknowledged with
`onDraftApplied`, so the host must retire acknowledged drafts to prevent remount replay.

`AcpResourceContext` is exported by `@acp-ui/core/reduce` and `@acp-ui/core/prompt`:
`{ id, name, uri, mimeType, text, metadata? }`. The URI identifies the snapshot; neither
staging nor inspection fetches it. Context chips share the attachment strip, wrap and
truncate long names, support keyboard inspection/removal, and display the escaped full
text in a read-only region. `labels.inspectContext`, `labels.removeContext` and
`labels.contextContent` customize their controls. `AcpResourceContextChip` is also
exported for host transcript renderers; omitting `onRemove` makes it read-only.

`onResourceContextChange(contexts)` reports staged snapshots (including initial empty
state, removal and accepted sends). A context-only draft can be submitted. With contexts,
`onSend(text, attachments, resourceContext)` receives a third argument; ordinary callers
still receive exactly the original two arguments. Returning a rejected Promise retains
text, files and contexts for retry. Acceptance removes only the submitted contexts,
preserving any later host handoff. Staging never sends automatically.

For compact live/history messages, keep each snapshot as a standard ACP embedded text
resource and add `_meta["acp-ui.resourceContext"]: { id, name }` to its content block.
The existing reducer preserves the entire resource and metadata. The default message
renderer shows the inspectable context chip, without duplicating the text in Markdown;
`renderAttachment` overrides still take precedence. `resourceLabels.preview` localizes
inspection in transcripts. Unmarked or malformed markers keep ordinary resource display.

`validateResourceContext(contexts: readonly AcpResourceContext[])` optionally checks the
combined staged list before either paste or draft insertion. Hosts own cumulative count
and byte limits. A false result (or exception) leaves paste native; a rejected host draft
merges every incoming snapshot's complete text into the ordinary field while preserving
existing chips/files/text. Its one-shot id is still acknowledged, so no content is hidden,
truncated or repeatedly inserted when a handoff exceeds the context budget.
