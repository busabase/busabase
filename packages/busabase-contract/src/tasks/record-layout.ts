import { changeMessage } from "../contract/create-message";
import {
  createRecordLayoutInputSchema,
  deleteRecordLayoutInputSchema,
  RECORD_LAYOUT_GUIDANCE,
  restoreRecordLayoutInputSchema,
  updateRecordLayoutInputSchema,
} from "../domains/base/contract/record-layout-schemas";
import type { TaskDefinition, TaskParam } from "./types";

const baseId: TaskParam = {
  name: "baseId",
  kind: "string",
  required: true,
  description: "ID of the Base that owns the layout.",
};
const layoutId: TaskParam = {
  name: "layoutId",
  kind: "string",
  description: "Stable ID returned by record_layout_list.",
};

export const recordLayoutListTask: TaskDefinition<{
  baseId: string;
  status?: "active" | "archived";
}> = {
  name: "record_layout_list",
  cliPath: ["record-layouts", "list"],
  summary: "List named reading layouts in one Base",
  guidance:
    "Default is generated from the Base fields. List archived layouts to recover an ID for restore.",
  annotations: { readOnly: true, destructive: false },
  params: [
    baseId,
    {
      name: "status",
      kind: "enum",
      choices: ["active", "archived"],
      description: "Defaults to active.",
    },
  ],
  examples: ["busabase-cli record-layouts list --base-id bas_1"],
  execute: async (client, input) => client.bases.listRecordLayouts(input),
};

export const recordLayoutGetTask: TaskDefinition<{ baseId: string; layoutId: string }> = {
  name: "record_layout_get",
  cliPath: ["record-layouts", "get"],
  summary: "Read one active record layout and its ordered fields",
  annotations: { readOnly: true, destructive: false },
  params: [baseId, { ...layoutId, required: true }],
  examples: ["busabase-cli record-layouts get --base-id bas_1 --layout-id layout_sales"],
  execute: async (client, input) => client.bases.getRecordLayout(input),
};

const actions = ["create", "update", "delete", "restore"] as const;
interface LayoutChangeInput {
  action: (typeof actions)[number];
  baseId: string;
  layoutId?: string;
  name?: string;
  description?: string;
  config?: unknown;
  message?: string;
  submittedBy?: string;
  autoMerge?: boolean;
  requireReview?: boolean;
}

export const RECORD_LAYOUT_LINK_GUIDANCE =
  "To preview or share an active layout, use the record link the user supplied. " +
  'Set or replace the `layout` query parameter with `url.searchParams.set("layout", layoutId)`. ' +
  "Preserve all other query parameters and the URL fragment (hash).";

export const recordLayoutChangeTask: TaskDefinition<LayoutChangeInput> = {
  name: "record_layout_change_request",
  cliPath: ["record-layouts", "change-request"],
  summary: "Create, update, archive or restore a shared record reading layout",
  guidance:
    "Read the Base fields and `record_layout_list` first. Use each field once, by ID or slug. " +
    RECORD_LAYOUT_GUIDANCE +
    " An update replaces any supplied config in full. Read `record_layout_get` before revising it. " +
    "A write-capable caller merges by default. Check materialized before sharing. " +
    RECORD_LAYOUT_LINK_GUIDANCE,
  annotations: { readOnly: false, destructive: false },
  params: [
    {
      name: "action",
      required: true,
      kind: "enum",
      choices: actions,
      description: "delete archives the layout.",
    },
    baseId,
    { ...layoutId, appliesWhen: { param: "action", values: ["update", "delete", "restore"] } },
    {
      name: "name",
      kind: "string",
      description: "Required on create. Unique among active layouts in this Base.",
    },
    { name: "description", kind: "string", description: "The purpose of this layout." },
    {
      name: "config",
      kind: "json",
      jsonType: "object",
      description:
        'Required on create. Example: {"pinnedFieldIds":["stage","owner"],"sections":[{"title":"Next steps","collapsed":false,"fieldIds":["next_action","due"]}]}',
    },
    {
      name: "message",
      kind: "string",
      description: changeMessage("Show the next call first, as sales asked"),
    },
    { name: "submittedBy", kind: "string", description: "Producer label for the change." },
    { name: "autoMerge", kind: "boolean", description: "Merge immediately when authorized." },
    {
      name: "requireReview",
      kind: "boolean",
      description: "Submit for review even with write access.",
    },
  ],
  examples: [
    'busabase-cli record-layouts change-request --action create --base-id bas_1 --name Sales --config-json \'{"pinnedFieldIds":["stage"],"sections":[{"title":"Contacts","fieldIds":["owner","email"]}]}\'',
    'busabase-cli record-layouts change-request --action update --base-id bas_1 --layout-id layout_sales --name "Sales review" --require-review',
  ],
  execute: async (client, { action, requireReview, ...input }) => {
    if (requireReview) input.autoMerge = false;
    switch (action) {
      case "create":
        return client.bases.createRecordLayoutChangeRequest(
          createRecordLayoutInputSchema.parse(input),
        );
      case "update":
        return client.bases.updateRecordLayoutChangeRequest(
          updateRecordLayoutInputSchema.parse(input),
        );
      case "delete":
        return client.bases.deleteRecordLayoutChangeRequest(
          deleteRecordLayoutInputSchema.parse(input),
        );
      case "restore":
        return client.bases.restoreRecordLayoutChangeRequest(
          restoreRecordLayoutInputSchema.parse(input),
        );
    }
  },
};
