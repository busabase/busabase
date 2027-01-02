# Agents: remote sessions and prompt context snapshots

## Supervised remote sessions

Legacy local-process and remote sessions remain supported. New remote sessions
can opt into the supervised journal after the owning application has applied its
generated migrations and the operator has completed the coordinated old-worker
drain:

```sh
BUSABASE_AGENT_SUPERVISOR_ENABLED=true
BUSABASE_AGENT_LEGACY_WRITERS_DRAINED=true
```

These settings require a persistent Node host with the registered supervisor
driver/runner. Known request-only runtimes are rejected. The Node startup hook
starts bounded demand scanning; shutdown begins a safe drain. Do not enable the
mode in a mixed deployment that still has unfenced legacy writers.

Each logical space/actor/session/binding has one journal writer epoch, covering
initialization, idle notifications, active turns and background output. Separate
sessions at the same endpoint remain concurrent. Requests received by another
worker enter a scoped durable command inbox; the existing one-prompt-at-a-time
behavior remains. Stop and interaction decisions use the independent control
lane, including separately negotiated targeted cancellation where available.

Command acceptance means immutable intent and its operation reservation have
committed. The pending presentation is readable on any worker. Only the journal
owner appends its user event, before remote dispatch; the browser replaces the
pending presentation using `commandId`. An identical command retry returns its
existing receipt; changed content under that identity is a conflict. Journal
sequence allocation, identity/content verification and checkpoint updates occur
inside a fenced parent-row transaction. No remote transcript event is published
before durable confirmation.

Connection, execution and history synchronization have separate VOs. An outage
does not prove that a remote run failed. Dispatch whose outcome cannot be proven
becomes `unknown` and is not automatically repeated under a new identity. A
different endpoint or explicit credential replacement invalidates the old session
binding; equivalent OAuth access-token refresh preserves it. Background work
rebuilds current host authorization/vault context. Scope, dispatch context and
diagnostic context remain consistent across independent Node module evaluations.

On a transient background query failure, the Agent Panel keeps previously read
history and unsent intent mounted, shows recovery feedback and blocks new
supervised sends until its authoritative queries recover. It does not replace
cached history with an initial-load error or invent a committed terminal event.
Explicit authorization/deletion errors still hide the formerly authorized view.
Session/connection query keys and component state are scoped by host, actor,
workspace and integration target so cached recovery never crosses those scopes.

### Negotiated recovery profiles

- Plain ACP v1 retains its advertised `session/load` support. Without stable
  source identities, replay is captured in a separate bounded read-only history
  snapshot, never appended as new live deltas. The UI marks a synchronization gap
  instead of inventing deduplication or command-execution guarantees.
- Buda `eventStream`/`replayCursor` features provide source identities and replay
  barriers. Live checkpoints advance only with separately negotiated
  `journalCoverage:1`; older profiles retain the last proven replay barrier.
  Replay from a null checkpoint starts at zero and verifies retained source
  history rather than treating `max(seq)` as a covered prefix.
- Buda durable command receipts, remote writer epochs and targeted cancellation
  are independent opt-in capabilities. The server must enable
  `BUDA_ACP_COMMAND_RECEIPTS_ENABLED=true`; clients never infer these guarantees
  from the endpoint URL or a message ID. A missing or expired receipt is not proof
  of non-execution. Router paths that suppress extensions use the truthful plain
  v1 profile.

- An agent on a person's computer (below) uses the plain v1 profile plus two
  answers its service gives: the agent is still replying to this message, or why
  the reply ended. So a dropped line marks that reply as interrupted and the
  conversation goes on; it is never locked as having lost its history, and the
  message is never sent a second time.

### Bounds and retention

- Writer TTL: 45 seconds; renewal: approximately 15 seconds; scanner: 500 ms.
  Connected idle owners use a scoped pending-command read before claiming;
  empty data/control lanes do not open locking transactions. This read is only
  a polling hint: new admission is seen by the next scan, and actual claims,
  maintenance and writes still validate the locked epoch. Unknown/nonterminal
  commands remain visible to maintenance and receipt reconciliation.
  Cross-worker discovery filters out valid writer leases before its capacity
  limit; each worker separately maintains its existing owners. Healthy sessions
  on one worker cannot fill another worker's discovery window and starve later
  demand. The actual claim transaction rechecks availability after locking.
- At most 100 active supervisors per process, four ordinary controls per owner,
  256 events per append and 500 pending events / 16 MiB per journal buffer.
- Immutable command JSON is bounded to 16 MiB. Prompt admission expires after
  30 minutes; ordinary queued controls/configuration expire after 30 seconds.
- `BUSABASE_AGENT_MAX_PENDING_COMMANDS` defaults to 128 and is bounded to
  2–1024 nonterminal commands per session, retaining an admission slot for
  interaction controls alongside the active prompt.
  Views retain the active receipt and all bounded nonterminal receipts, plus a
  bounded recent terminal window. This does not delete deduplication proof.
- Generic history snapshots have at most 500 updates / 4 MiB. Truncation is
  explicit. Transient storage retries retain the same identities and have a
  fixed three-retry budget; integrity/auth/schema/ownership failures do not enter
  that retry loop.
- Finished-session pruning remains `BUSABASE_AGENT_SESSION_RETENTION_DAYS`
  (default 30 days). Active/unknown sessions are not silently pruned. Buda command
  receipt capacity defaults to 10,000 per binding and retains existing proof
  rather than forgetting uncertain work to admit more commands.

The scanner performs real database and authorization work. Validate its overhead
and recovery timings in the intended host before broad activation; bounded local
acceptance is not a production capacity measurement.

## Shared conversation observation

`sessions.subscribe` follows one source per actual database object, space, actor
and session on each Node worker. Live sessions also carry their creation database
identity: matching session/space/actor strings in another injected database cannot
attach to that live buffer. Requests still pass the host's existing permission
gate; sharing IO never shares an authorization decision.

Non-owner workers read lightweight metadata instead of rebuilding full runtime:
supervised sessions use `journal_head`, while legacy sessions use the existing
`(session_id, seq)` index with descending `LIMIT 1`. An empty observation is one
SELECT, without command hydration or upstream JSONB aggregation. Recently changed
sessions use 500ms observation; unchanged sessions back off to at most 2s with
jitter, including a stale `busy` row. A local live owner uses its listener/buffer
without recurring database reads. Neither silence nor expired writer ownership
marks a remote conversation failed or causes a prompt to be resent.

Committed writes publish advisory scoped hints. Local notifications and optional
Redis delivery wake durable catch-up; repeated notifications collapse to one
pending invalidation/head. They never replace committed event data. Subscription
readiness gets a bounded 250ms barrier; an unavailable broker degrades to database
fallback, and late readiness/recovery triggers another catch-up. Broker errors do
not block an accepted writer. Transport keepalive does not read or mutate session
state, extend demand, or renew a writer lease.

Replay is scoped and strict: SQL failure is distinct from empty history. Reads
select at most 256 events per page, normally within 1MiB of serialized content;
metadata selects one extra continuation sentinel. A supported canonical 16MiB
event may travel alone with its bounded outer envelope. One shared object is
charged once while cache/readers retain it. Per process there are at most 256
observer lifetimes (including retired sources awaiting disposal), 64 subscribers
per source, four in-flight reads, 256 queued reads and 32MiB of retained serialized
cache/page data. The driver, parsing, transport and database have additional
bounded in-flight allocations; this is not an RSS guarantee.

Slow readers recover evicted durable events by their own cursor. An unavailable
uncommitted local event fails explicitly rather than advancing a database cursor
past it. Cancelling a tab removes its queued reads; already-issued IO retains its
permit until the driver settles. Abort also releases supervised demand while the
outer iterator is paused at `yield`. Last release clears timers, listeners,
caches and registry entries. Fatal sources stop their IO and notifications while
held page references remain counted until the consumer disposes them.

On EOF without a terminal event, the client calls additive `sessions.observation`.
It drains a confirmed terminal head ahead of its delivered cursor before stopping.
Confirmed absence or authorization denial stops retries; transient storage errors
preserve history and use capped jittered backoff. Confirmation has a 15s deadline,
and session/scope/connection generations reject late responses. A 404 from an older
worker is not mistaken for the endpoint's explicit scoped `absent` result.

Routine successful runtime reads are quiet by default. Explicit temporary
`BUSABASE_AGENT_SESSION_DEBUG_READS=true` enables them under the existing process
success limit; failures are not suppressed by that success budget. Shared
`observation_summary` records expose bounded probe, no-change, retry, subscriber
and cache counters without recording transcript or credential content.

The maintainer script `scripts/verify-agent-session-observation-performance.ts`
exercises this actual subscription path against fresh PGlite or guarded local
PostgreSQL fixtures. It separates follower/replay work from supervisor, UI list
refresh and host authorization. The older `bench-agent-session-observation.ts`
also retains the pre-optimization full-runtime/query-prototype comparison; do not
describe prototype measurements as product acceptance.

## Prompt context snapshots

`agents.sessions.prompt` accepts optional `resourceContext` alongside unchanged user
`text`, attachments and server-resolved node `contextReferences`. A context-only
request is valid. A node reference's `kind` is `reference` (default: reading
material), `invocation` (a Skill picked from the "/" menu: follow it) or `location`
(folder mode's folder, sent when no other node is open: the agent is asked to create
new nodes in it and to search playbooks nearest to it; only `folder` nodes qualify). Each prompt context contains `id`, `name`, `uri`, `mimeType:
"text/plain"`, complete `text`, and `metadata["busabase.agentPrompt"]`: the versioned
scenario, descriptive node target, source and ordered prompt segments.

Before acceptance, the server revalidates the shared bounded schema, exact segment
text equality and source edition/workspace against the execution context.
The captured page origin remains descriptive metadata: clipboard import and server
execution do not require it to match a request or background host origin.
It replaces the submitted URI with `busabase-agent-prompt:///<encoded insertion id>`.
The descriptive target grants no access and no URI or node is fetched for this
snapshot. Existing session ownership, workspace-write, lease and tool/node ACL
checks continue to apply.

The existing durable synthetic event is additive:

```ts
{
  sessionUpdate: "user_message",
  text: "Optional additional instruction",
  attachments: [], // optional, existing shape
  contextResources: [], // optional, existing server-resolved node snapshots
  resourceContext: [/* validated immutable prompt context DTOs */], // optional
}
```

In legacy mode the event is persisted before acceptance/ACP dispatch. Supervised
mode first accepts the durable command as described above and journals this event
before ACP dispatch. Live subscribers and late
replay translate the same stored DTO to ordinary ACP embedded text resources, with
`_meta["acp-ui.resourceContext"] = { id, name }`. The envelope remains in the durable
application event; it is not duplicated into the ACP resource metadata.
This preserves the full text for an inspectable transcript chip without expanding
the user bubble. Old text/file events need no migration.

ACP dispatch sends user text, prompt resources in insertion order, existing node
resources, then attachments. Only affirmative `embeddedContext` capability permits
resource blocks. Otherwise complete prompt context is sent exactly once as text,
with an explanatory note. This changes presentation, not model token cost.

A Cloud demo without a real target workspace cannot create a Cloud prompt envelope
and retains the ordinary full-text handoff.

## Agents on a person's computer

Somebody connects their computer once with `busabase-cli daemon start`, and the agents on
it can be used from the web app. This package knows only the shape of that:
`BusabaseContext.computerAgents` (`ComputerAgentsHost` in `logic/computer-agents.ts`).
Accepting computers, reaching them and issuing what an agent may use is the host's work.
A host that does not set it has no computers, and nothing about them is shown.

- **Address.** `computer:<computerId>:<agentSlug>`. It only ever resolves for the
  computer's owner; for everybody else it is an unknown agent.
- **Access.** Every conversation hands the agent a key for this one space that can read and
  propose, or only read. It is never `write`. What an agent may do on the computer itself
  is asked in the conversation and answered by the owner; nothing here approves it.
  Busabase's own tools are the exception, because that key already limits them: those of the
  connection the host names, never of another one the agent knows.
- **It asks first.** An agent whose own settings say to run anything unasked is switched to a
  mode that asks when the conversation starts, and the conversation ends there if it refuses.
  Its own mode is never stored as the person's choice (`modeUntilSettled`).
- **Away is not failed** (`AgentAwayError` in `logic/agent-session-supervisor.ts`). Computer
  off, agent not signed in, account at its limit: the conversation says so, keeps the
  waiting message and goes on by itself. Only an agent that cannot be started at all, or will
  not ask first, ends as `failed`, with what to do about it.
- **Not the ACP Router connection**, which goes through an account there, and not a
  `local-subprocess`, which is the machine Busabase itself runs on.

## Asking an agent from outside the web app

`agents.list`, `agents.ask`, `agents.getAnswer` and `agents.stop` are the only
published procedures of this domain (REST, CLI, MCP). `logic/ask-agent.ts` opens or
continues an ordinary conversation of the caller, so it appears on their Agents page,
and reads the answer back by the message id it sent.

- **Consent.** `ask` acts at once, on the account of whoever connected the agent. The rule
  "only with the user's explicit yes" is in the contract descriptions, which is what the
  CLI help and the MCP tool show. MCP reads `successDescription`, not `description`.
- **Access.** `access` is `read` or `changeRequest`, never `write`. It caps the connection
  handed to an agent on this machine. A remote agent uses its own key, whose level decides.
- **Permission requests** are answered by a person in the web app. `getAnswer` returns
  `needs_person` with the question and cannot answer it. Busabase's own tools are allowed
  automatically, as in a workflow's Agent step.
- **One implementation.** `logic/agent-turn.ts` starts, polls and answers one turn for both
  this and `workflow/logic/agent-step.ts`; `utils/agent-turn.ts` is its pure half.
- **The Busabase Cloud app** serves only the procedures its public router lists by name
  (`publicAgentsRouter`), so publishing another one here needs a line there too. A test in
  that app fails when a published operation is not served.
