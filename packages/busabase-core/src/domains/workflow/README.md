# Workflow runtime

Busabase stores a workflow as `graph.json` and also **runs** that graph — by hand from the canvas's Runs tab, or automatically from record events.

## Layout

| Path | Role |
| --- | --- |
| `schema/workflow-runs.ts` | `busabase_workflow_runs`: one row per run (cursor, step outputs, pause, lease) |
| `schema/workflow-triggers.ts` | `busabase_workflow_triggers`: event subscriptions projected from saved event-mode graphs |
| `logic/runs.ts` | The walker. Pure: every dependency (store, record reads, access checks, sandbox, HTTP) is injected |
| `logic/run-store.ts` / `run-store-db.ts` | The store interface; memory (demo, unit tests) and Postgres (real server) |
| `logic/run-service.ts` | Real dependencies + the cross-space scheduler tick `processDueWorkflowRuns` |
| `logic/triggers.ts` | Trigger sync on graph merge, and run queueing on record events |
| `logic/webhook-step.ts` | A webhook step's single guarded HTTP request |
| `logic/sandbox-step.ts` | A Function step's code on a sandbox machine |
| `logic/agent-step.ts` | An Agent step's bridge to the Agents domain (open, send, read the turn, decline, stop) |
| `logic/expression.ts` | The condition language |
| `components/` | The canvas Runs panel |

## Step order

Every stored step carries `sequence`, its 0-based execution order. Two steps can finish in the same millisecond, and Postgres jsonb sorts the keys of `outputs`, so neither timestamps nor key order say what ran first.

## Freshness

Mixed, on purpose.

Each step keeps the values it captured when it ran, including a function's return value and a webhook's response. A later step sees that snapshot, even if someone edits the record while a Wait or approval is paused.

The action name `read_record` is the reload. It reads the run's record at the moment that step runs. Put it **after** the Wait when the next branch must see current data. A `read_record` that already ran before the Wait stays frozen.

Resume re-reads the graph for steps that have not run yet. Stored outputs are not recomputed.

## Steps

| Step | Behavior |
| --- | --- |
| Trigger | Snapshots `payload` and, when the run has a record, the record head |
| Condition | Boolean expression over `input` (previous step) and `steps.<id>`; `&&`/`\|\|` short-circuit; `a["key"]`, `a[0]` |
| Wait | Pauses until `resumeAt`; the scheduler resumes it, or `resume` with `force` |
| Approval | Pauses until `decide` with `approved` or `rejected` |
| Action `read_record` | Reads the current record head |
| Other actions | Recorded and skipped |
| Function | Runs the step's code (or a saved `run_function` rule) in the webhook sandbox, or on a sandbox machine; reads the Vault items it names as `secrets` |
| Webhook | One HTTP request, SSRF-guarded on every redirect hop; keeps `status` and `body`; fills `{{secrets.NAME}}` in header values when it sends |
| Agent | Asks a connected agent as the person the run acts as; pauses until its turn ends, keeps the answer |
| End | Completes the run |

Function and webhook steps receive the same `input` (see `WorkflowStepInput`): `event: "workflow.step"`, `runId`, `workflowNodeId`, `stepId`, `payload`, `record`, `recordId`, `baseId`, `fields`, `steps`, `previous`. The `recordId`/`baseId`/`fields` names match a record webhook rule's payload so one function body serves both.

Error policy `stop` fails the run on a failed function or webhook step. `continue` stores `executed: false` and `error`, then follows the success branch.

## Who acts, and with what access

- `list` / `get` need **read** on the workflow node; `list` also answers `canRun` (write) so the Runs tab hides actions a viewer cannot take. `start`, `resume`, `decide`, `resumeElapsed` need **write**: a run reaches outside Busabase. Both the API-key level table (`api-key-level.ts`) and the handler (`authorizeWorkflow`) enforce this, so a signed-in viewer is refused the same as a read-level key.
- A step acts with the access of whoever drives it. In a request that is the caller. When the scheduler drives it, the host binds the run's `startedBy` (`WorkflowRunAs`): the cloud rebuilds that member's ACL context and fails the run if they left the space.
- An event run's `startedBy` is whoever submitted the event-mode version of the graph (`armedBy` on the trigger row).

## Approvers

`parseWorkflowApprovers` reads the member emails out of an approval step's `approver` text; anything else stays a label (graphs written before enforcement used names like "Sales lead"). With emails, `decide` needs read on the workflow plus being one of them or a space manager (`isNamedApprover`); without, it needs write. `list` answers `decidableRunIds` so the panel shows Approve/Reject only where they will work. A named approver who cannot edit the workflow gets a hand-off: the decision is recorded, the run goes back to `queued` at the next step, and the scheduler continues it as `startedBy` — the steps after the decision never run with the approver's narrower access.

## Concurrency

`settings.concurrency` caps runs of one workflow in status `running` (executing steps; Waits and approvals hold no slot). A manual start over the cap is stored `queued`; `startQueuedRun` leaves a queued run queued while the cap is reached. Best effort across replicas: two that count at the same instant can each start one.

## Durability and leases

A run is one row. A worker takes it with a conditional lease update (`claim`) before advancing and clears the lease when it stores the result, so two replicas — or a request and the scheduler — cannot advance the same run. A worker that dies leaves `status = running` with an expired lease; the next tick fails that run with "interrupted" rather than repeating a half-run step.

## Changing records

`update_record` calls `deps.updateRecord`, live: `updateRecordForWorkflow` in `run-service.ts`, which is `createUpdateChangeRequest` as the acting person inside `runWithoutWorkflowTriggers`. Merged: the step outputs the record after the change. Not merged (the actor may only propose): the step fails naming the change request, because later steps would otherwise read a record that did not change. The suppression is an `AsyncLocalStorage` flag read by `enqueueWorkflowRunsForRecordEvent`, so only changes merged inside the call are exempt; a reviewer approving that request later is an ordinary edit. Field values: JSON as written, `=formula` via `evaluateValue`, `==` for a literal `=`.

`create_record` and `delete_record` go the same way (`runRecordWriteStep`, `createRecordForWorkflow`, `deleteRecordForWorkflow`). `update_record` and `delete_record` take `targetRecordId` (empty is the run's record; a formula that gives no id fails the step). Delete archives, so it stays restorable. A step that deleted the run's own record leaves `deletedRecordId` in its output, and `recordForStep` then gives later steps `null` instead of failing them.

## Retrying a run

`retryWorkflowRun` takes the failed run's lease, checks `retryPoint` (failed, not yet retried, cursor step has no output, step still in the graph), inserts a new run with the earlier outputs copied and the cursor on the failed step, stamps the failed run with `payload.retriedAs`, and releases. The stamp is what makes a retry once-only, so a double click, a second tab, or an agent retrying on a timeout cannot send the step's request twice; the lease makes two simultaneous retries safe. The new run goes through `advanceHeld` (or waits as `queued` at the workflow's concurrency, then `startQueuedRun`), acts as the retrier, and carries `payload.retryOf`. `listWorkflowRuns` marks retryable runs in `retryableRunIds` with the same `retryPoint`, loading the graph once for this and for approvals.

## Code in a sandbox

A Function step with `runIn: "sandbox"` does not call `executeFunction`. `startSandboxStep` calls `deps.sandbox.start` (live: `startSandboxFunction` in `sandbox-step.ts`, over the AirApp engine's Sandock client and plan gate) and pauses the run with `kind: "sandbox"`. `run-store-db` writes `resume_at` for that pause as for a Wait, so `listDue` picks it up; `continueDueWorkflowRun` hands it to `continueSandboxStep`, which polls, re-pauses until `deadlineAt`, then deletes the machine and continues through `continueFrom` with the same output shape as an in-app function (`functionOutput`). `resumeElapsedWorkflowRuns` skips these pauses: they cannot be hurried. The runner writes `result.json` then `done` (`<phase> <status>`); an install failure or a crash without a result is reported from `install.log` / `run.log`.

## Agent step

`kind: "agent"` asks one of the space's connected agents (`agentSlug`, an Agents catalog id: a local Claude Code or Codex, a Buda connection, an ACPRouter computer) in the same kind of conversation a person opens in the Agents panel, owned by the person the run acts as. `runs.ts` only sees `deps.agentStep` (`start`, `poll`, `answer`, `cancel`); the live bridge is `agent-step.ts`, and the memory store and tests use a fake.

- **Start** (`startAgentStep`). The message is the step's `prompt`, then: read and follow the skill `skillNodeId` (file `skillFilePath`, else `SKILL.md`) first, or stop and say so; with `keepInternal`, keep results in Busabase and send nothing outside; and a closing line that this is an unattended run of the workflow (`run <runId>, step <stepId>`, which also lets a poll find the message), so the agent asks nothing and ends with its complete answer. It goes under `workflowAgentCommandId(runId, stepId)`: sending it again for the same run is the same command (a supervised conversation returns the existing receipt), and a retried run has a new run id, so it asks again. The run pauses with `kind: "agent"`, `deadlineAt` = now + `timeoutMinutes`, `agentSessionId`, and `agentWait`.
- **Not reachable.** The bridge sorts failures: an unknown agent, one not connected or signed out, a local agent on Cloud, or a person without write access is `refused`, and the step fails at once. A dropped connection, an offline computer, or a timeout is `unreachable`: the run waits with `agentWait: "online"` and sends again on every check until the deadline, then fails with "could not reach <agent> within N minutes".
- **Waiting.** `continueAgentStep` polls every `WORKFLOW_AGENT_POLL_MS`. `agentWait: "reply"` while the agent works. When it asks permission: `onPermission: "decline"` answers with a `reject_once` option (any `reject*` otherwise; with none, the turn is stopped and the step fails), and questions get a decline; `"ask"` sets `agentWait: "permission"` and notifies the person once (`workflow_run.agent_needs_input`), who answers in the Agents panel. Past the deadline the turn is cancelled (the conversation stays) and the step fails.
- **Done.** The output is `{ agentSlug, agentSessionId, reply, title, startedAt, finishedAt, durationMs }`. `reply` is the agent's last message in this run's turn. `title` is `<step label> <YYYY-MM-DD>`, the day the schedule was due in the schedule's `timezone` (payload), else UTC. An empty reply or a failed conversation fails the step; error policy `continue` stores `executed: false` and `error` as for other steps.
- **`session: "continue"`** goes on in the `agentSessionId` this step kept in the latest earlier run (of the last 20), when that conversation still exists, talks to the same agent, and has not ended; otherwise a new one opens.
- **Access.** The Busabase connection the agent gets is capped at `changeRequest`. `access: "read"` lowers it for a local agent, whose conversation lives in this process. A remote conversation can be reopened on any worker from what is stored, which holds no ceiling, so it keeps `changeRequest`.
- `cancel` stops the agent's turn. `resumeElapsed` and force-resume never hurry an agent pause.

## Vault items (secrets)

A Function step's `secrets` (names) and a Webhook step's `{{secrets.NAME}}` header placeholders are read when the step runs, from the Vault of the person the run acts as, through `deps.readSecrets` (live: `readContextVaultRuntimeEnvForNames`, so a host that reads only named items gets exactly these). A missing name fails the step: "the Vault of <person> has no <NAME>". The values reach the code as `secrets` (`runFunction` binds a frozen global; a sandbox machine gets `secrets.json` beside `input.json`, read and deleted before the code starts) and the request headers at send time. They are never in the graph, `input`, or the run: every occurrence of a value of four or more characters is replaced with `••••` (`maskSecretValues`) in the step's output, logs, and error, and the sandbox runner masks what it writes back as well. Hosts bind the person's Vault for the scheduler (`WorkflowRunAs`); a run an API key started reads only named items through that key.

## Finding records

`find_records` calls `deps.findRecords`, live: `findRecordsForWorkflow` in `run-service.ts`, which pages `listRecordsPage` (100 a page) as the acting person, so a View's filters and sort apply exactly as in the Base and only visible records come back. Without `forEach` the list is the step's output. With it, `runFindRecordsStep` returns `finish`: the run completes there and one queued run per record is inserted with a lapsed lease, starting at the step's success edge with a copy of the outputs (this step's `record` is that child's record) and `payload.parentRunId`. Children go through `startQueuedRun` like any queued run, so concurrency, the actor's access, and agent caps apply unchanged. The step refuses to fan out (no child inserted, error policy ignored) when more records match than `limit`, when the run is itself a child, or when 200 runs of the workflow are queued.

## Agents

`list`, `get`, `start`, `cancel`, and `decide` are public (`.route()`, so REST, MCP, CLI). `resume`, `resumeElapsed`, and `cancelQueued` stay app-only: hosts drop them from the public router. `getContextAgentCaller` says whether a request is an agent (`sourceProvenance.apiKey` or `.agent` on Cloud, `agentSurface` on the open-source `/api/v1` and MCP). Three rules:

- A decision needs `allowAgents` on the step, a write-level key, and the usual approver rule. `decidedVia` records the key.
- `start` stores `startedVia`. In the request, the key's `credentialPermissionCeiling` already caps every step. The scheduler has no request, so the Cloud `runAs` re-reads the key each time (`readLiveApiKeyLevel`), fails the run if it is gone, disabled, or expired, and binds its current level as the ceiling.
- An agent's owner is not at the keyboard, so `personAtKeyboard` leaves them in the alerts.

The open-source app has no auth on `/api/rpc`, so `agentSurface` guides agents that use the public surface and is not a security boundary there.

## Cancelling

`cancel` stops one run that is `queued`, `waiting`, or `waiting_approval`, and records `cancelledBy`. A sandbox machine is deleted and an agent's running turn is stopped with it. A run executing a step answers CONFLICT: the claim fails on its live lease, and a step already sent cannot be taken back. `cancelQueued` stops every queued run of a workflow in one conditional UPDATE, for the bulk import that queued too many.

## Alerts

`deps.notify` hands `workflow_run.approval_needed`, `workflow_run.agent_needs_input` (to the run's `startedBy`), and `workflow_run.failed` to the host's `onNotificationEvent` once the run is stored. `actorId` is whoever is at the keyboard, or null when the scheduler moved the run (`deps.background`), because then nobody is watching and nobody should be left out. Runs the tick fails outside any member context (interrupted, orphaned) go through `processDueWorkflowRuns({ notify })`. Recipients and coalescing belong to the host: see `node-subscription-notifications.ts` in the cloud app and its delivery policy. The links carry `#approval-<runId>` / `#agent-<runId>` / `#failed-<runId>`, which `parseWorkflowRunLink` reads to open the Runs tab on that run.

## Paging and retention

`list` pages by keyset on `(started_at, id)` and also answers for a single `runId`, so a link can open a run far beyond the first page and still know whether the caller may decide it. Only the first page is polled. The tick deletes up to 500 finished runs per pass once they are `WORKFLOW_RUN_RETENTION_DAYS` old, by `updated_at`; unfinished runs are never deleted.

## Function steps

A function node stores `webhookRuleId` and `functionName`, never source code. The runtime loads a webhook rule in the same space:

1. A non-empty rule id wins. The name is ignored.
2. Otherwise the function name must match exactly one `run_function` rule. Zero matches, several matches, a disabled rule, a non-function rule, or a rule scoped to a different base than the bound record fail the step.
3. The body is `config.code`, executed by `runFunction` in `domains/webhook/logic/sandbox.ts`. This path does not call `dispatchOneRule`, so it writes no webhook delivery.

The timeout is `min(rule.config.timeoutMs, settings.timeoutMs)`.

## Event triggers

`syncWorkflowTriggers` runs inside the merge of a `workflow_document_update`: it deletes the workflow's rows and, when `settings.executionMode` is `event`, inserts one per trigger whose `eventName` is `record.created` or `record.updated` (with the trigger's optional `baseId`), `schedule` (with its `nextRunAt`), or `webhook`. After a record merge, `enqueueWorkflowRunsForRecordEvent` asks one indexed question; when something listens it inserts `queued` runs, skipping archived or deleted workflows. The scheduler starts them.

A workflow in Manual mode keeps its schedule rows, paused: `config.paused: true` and no `nextRunAt`, so a list of schedules still shows it. Nothing queues a paused row: `enqueueDueScheduledRuns` selects by `nextRunAt` and skips the flag too, and record-event and webhook rows are not kept in Manual mode at all. A scheduled run's payload is `{ event: "schedule", scheduledFor, timezone }`, the schedule's own time zone.

## Follow-ups

- Execute actions other than `read_record` (for example creating a Change Request)
- Publish the procedures on the REST / MCP surface for agents
