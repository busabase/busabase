import { AUDIT_ACTIONS, type AuditAction } from "./audit-actions";

/**
 * What the activity feed can be narrowed to. Pure data: read by the browser and
 * by the server.
 */
export const ACTIVITY_TYPES = [
  "changes",
  "tasks",
  "comments",
  "views",
  "agents",
  "access",
  "settings",
] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];

type Subject<Action extends string> = Action extends `${infer Name}.${string}` ? Name : never;

/** By what the action is about. A new subject does not compile until it has a place here. */
const TYPE_OF_SUBJECT: Record<Subject<AuditAction>, ActivityType> = {
  record: "changes",
  change_request: "changes",
  base: "changes",
  field: "changes",
  doc: "changes",
  file: "changes",
  skill: "changes",
  drive: "changes",
  airapp: "changes",
  asset: "changes",
  node: "changes",
  form: "changes",
  task: "tasks",
  comment: "comments",
  agent: "agents",
  workflow: "agents",
  member: "access",
  invite_link: "access",
  team: "access",
  embed_link: "access",
  app_user: "access",
  site: "settings",
  space: "settings",
  vault: "settings",
  webhook: "settings",
  integration: "settings",
};

/** The ones that are about something else than the rest of their subject. */
const TYPE_OF_ACTION: Partial<Record<AuditAction, ActivityType>> = {
  "record.viewed": "views",
  "node.access_granted": "access",
  "node.access_revoked": "access",
  "node.visibility_updated": "access",
  "node.share_updated": "access",
  "node.share_stopped": "access",
  "app_user.settings_updated": "settings",
};

export const activityTypeOf = (action: AuditAction): ActivityType =>
  TYPE_OF_ACTION[action] ?? TYPE_OF_SUBJECT[action.split(".")[0] as Subject<AuditAction>];

export const auditActionsOfType = (type: ActivityType): AuditAction[] =>
  AUDIT_ACTIONS.filter((action) => activityTypeOf(action) === type);
