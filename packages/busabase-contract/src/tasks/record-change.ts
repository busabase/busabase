import type { BusabaseTaskClient, TaskDefinition } from "./types";

/**
 * Changing an existing record: update, delete (archive), restore, or revert
 * — one task with an `operation`, rather than four `records_*_change_request`
 * tools whose names differ by one word in the middle.
 *
 * Worth stating plainly in the tool description because the wire semantics are
 * not what the names suggest: `delete` archives (reversible), it does not erase.
 */

const OPERATIONS = ["update", "delete", "restore", "revert"] as const;
type RecordOperation = (typeof OPERATIONS)[number];

export interface RecordChangeInput {
  recordId: string;
  operation: RecordOperation;
  fields?: unknown;
  toBeforeChangeRequestId?: string;
  expectedPlanFingerprint?: string;
  message?: string;
  submittedBy?: string;
  autoMerge?: boolean;
  requireReview?: boolean;
}

/**
 * `autoMerge` is tri-state — unset (permission-aware default), forced on, forced
 * off — but a CLI boolean flag is presence-only, so `--auto-merge` alone could
 * never express "forced off". Same two-flag shape as `node_create`.
 */
const mergeIntent = (input: RecordChangeInput): { autoMerge?: boolean } => {
  if (input.requireReview) return { autoMerge: false };
  if (input.autoMerge !== undefined) return { autoMerge: input.autoMerge };
  return {};
};

export const recordChangeTask: TaskDefinition<RecordChangeInput> = {
  name: "record_change_request",
  cliPath: ["records", "change-request"],
  summary: "Propose a change to an existing record (update / delete / restore / revert)",
  guidance:
    "If this job may already have a playbook, call playbooks search first. " +
    "Review is permission-aware for every operation, decided server-side: the change merges " +
    "immediately when your key has write access on the Base's node and lands as a pending " +
    "ChangeRequest otherwise — check the response's `materialized` field to see which happened. " +
    "Pass `requireReview` (or explicit `autoMerge: false`) when the user asks to only propose and wait for a person — a write-capable key would otherwise publish immediately. " +
    "`delete` ARCHIVES the record — it is reversible with `restore`, not an erase. " +
    "To undo changes — the user says a change was wrong, or asks to undo or revert one — use `revert` " +
    "with `toBeforeChangeRequestId` (an id from records_list_change_requests) instead of re-applying old " +
    "values by hand: it returns the record to its state just before that change request by undoing it and " +
    "every later one in one new change request. Call records_revert_preview first to show the user what " +
    "it will undo, then pass its `planFingerprint` as `expectedPlanFingerprint` so the revert is refused if the " +
    "record changed in between. " +
    "For update, `fields` is keyed by field slug and only needs the fields you are changing; " +
    "if you set the Base's PRIMARY (first) field, keep it a short human-readable title.",
  annotations: { readOnly: false, destructive: false },
  params: [
    { name: "recordId", kind: "string", required: true, description: "Record to change." },
    {
      name: "operation",
      kind: "enum",
      required: true,
      choices: OPERATIONS,
      description: "What to propose. Choose this before the other arguments.",
    },
    {
      name: "fields",
      kind: "json",
      jsonType: "object",
      appliesWhen: { param: "operation", values: ["update"] },
      description: 'New values keyed by field slug, e.g. {"status":"published"} (update only).',
    },
    {
      name: "toBeforeChangeRequestId",
      kind: "string",
      appliesWhen: { param: "operation", values: ["revert"] },
      description:
        "Revert only: a merged change request from this record's history. It and every later change to the record are undone.",
    },
    {
      name: "expectedPlanFingerprint",
      kind: "string",
      appliesWhen: { param: "operation", values: ["revert"] },
      description:
        "Revert only: the `planFingerprint` from records_revert_preview. The revert is refused (409 plan_changed) if the record changed since that preview.",
    },
    {
      name: "message",
      kind: "string",
      description:
        'Explanation for the reviewer — imperative verb + what + why, e.g. "Update deal stage to qualified — demo booked".',
    },
    { name: "submittedBy", kind: "string", description: "Producer label recorded on the change." },
    {
      name: "autoMerge",
      kind: "boolean",
      description:
        "Skip review and apply the change immediately if you have write access. Not a permission override — a changeRequest-level key still gets a pending CR. Default is permission-aware: merge when you can, otherwise propose.",
    },
    {
      name: "requireReview",
      kind: "boolean",
      description:
        "Always propose a pending ChangeRequest instead of applying the change, even with write access.",
    },
  ],
  examples: [
    'busabase-cli records change-request --record-id rec_1 --operation update --fields-json \'{"status":"published"}\'',
    'busabase-cli records change-request --record-id rec_1 --operation update --fields-json \'{"status":"published"}\' --require-review',
    "busabase-cli records change-request --record-id rec_1 --operation delete",
    "busabase-cli records change-request --record-id rec_1 --operation revert --to-before-change-request-id crq_1",
  ],
  execute: async (client: BusabaseTaskClient, input: RecordChangeInput) => {
    // Straight pass-through: `records.changeRequest` carries the same
    // update/delete/restore/revert discriminator this task exposes.
    type RecordInput = Parameters<BusabaseTaskClient["records"]["changeRequest"]>[0];
    const common = {
      recordId: input.recordId,
      ...(input.message ? { message: input.message } : {}),
      ...(input.submittedBy ? { submittedBy: input.submittedBy } : {}),
    };
    if (input.operation === "update") {
      if (!input.fields || typeof input.fields !== "object") {
        throw new Error('operation "update" requires `fields` (an object keyed by field slug).');
      }
      return client.records.changeRequest({
        ...common,
        operation: "update",
        fields: input.fields,
        ...mergeIntent(input),
      } as RecordInput);
    }
    // delete/restore carry the merge intent too — their schemas used to have no
    // `autoMerge` at all, so this used to drop the caller's flag on the floor.
    if (input.operation === "delete") {
      return client.records.changeRequest({
        ...common,
        operation: "delete",
        deleteMode: "archive",
        ...mergeIntent(input),
      } as RecordInput);
    }
    if (input.operation === "revert") {
      if (!input.toBeforeChangeRequestId) {
        throw new Error('operation "revert" requires `toBeforeChangeRequestId`.');
      }
      // The same server-side revert the dashboard's History panel submits.
      return client.records.changeRequest({
        ...common,
        operation: "revert",
        toBeforeChangeRequestId: input.toBeforeChangeRequestId,
        ...(input.expectedPlanFingerprint
          ? { expectedPlanFingerprint: input.expectedPlanFingerprint }
          : {}),
        ...mergeIntent(input),
      } as RecordInput);
    }
    return client.records.changeRequest({
      ...common,
      operation: "restore",
      ...mergeIntent(input),
    } as RecordInput);
  },
};
