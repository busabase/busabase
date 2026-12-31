import type { LargeIndex } from "openlib/db/large-indexes";

/** Built before the migrations; why, and how to add one: `openlib/db/large-indexes`. */
export const LARGE_INDEXES: LargeIndex[] = [
  { name: "busabase_commits_space_idx", table: "busabase_commits", on: 'USING btree ("space_id")' },
  {
    name: "busabase_audit_events_change_request_idx",
    table: "busabase_audit_events",
    on: 'USING btree ("change_request_id") WHERE "busabase_audit_events"."change_request_id" is not null',
  },
  {
    name: "busabase_change_requests_space_updated_id_idx",
    table: "busabase_change_requests",
    on: 'USING btree ("space_id","updated_at","id")',
  },
  {
    name: "busabase_comments_space_author_created_idx",
    table: "busabase_comments",
    on: 'USING btree ("space_id","author_id","created_at")',
  },
  {
    name: "busabase_operations_merged_record_idx",
    table: "busabase_operations",
    on: 'USING btree ("merged_record_id") WHERE "busabase_operations"."merged_record_id" is not null',
  },
  {
    name: "busabase_operations_source_record_idx",
    table: "busabase_operations",
    on: 'USING btree ("source_record_id") WHERE "busabase_operations"."source_record_id" is not null',
  },
  {
    name: "busabase_operations_space_updated_id_idx",
    table: "busabase_operations",
    on: 'USING btree ("space_id","updated_at","id")',
  },
  {
    name: "busabase_records_space_updated_id_idx",
    table: "busabase_records",
    on: 'USING btree ("space_id","updated_at","id")',
  },
];
