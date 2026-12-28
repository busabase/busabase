ALTER TYPE "public"."busabase_comment_subject" ADD VALUE 'task';--> statement-breakpoint
CREATE TABLE "busabase_tasks" (
	"id" text PRIMARY KEY NOT NULL,
	"space_id" text NOT NULL,
	"title" text NOT NULL,
	"brief" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"requester_id" text NOT NULL,
	"assignee_id" text,
	"visibility" text DEFAULT 'public' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"waiting_on_id" text,
	"due_date" date,
	"time_zone" text,
	"node_id" text,
	"record_id" text,
	"source_comment_id" text,
	"group_id" text,
	"group_title" text,
	"claimed_by" text,
	"claim_id" text,
	"claim_expires_at" timestamp,
	"turn_since" timestamp DEFAULT now() NOT NULL,
	"turn_known_at" timestamp,
	"closed_at" timestamp,
	"source_meta" jsonb,
	"idempotency_key" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "busabase_audit_events" ADD COLUMN "task_id" text;--> statement-breakpoint
ALTER TABLE "busabase_change_requests" ADD COLUMN "task_id" text;--> statement-breakpoint
ALTER TABLE "busabase_change_requests" ADD COLUMN "held_for" text;--> statement-breakpoint
ALTER TABLE "busabase_comments" ADD COLUMN "task_id" text;--> statement-breakpoint
CREATE INDEX "busabase_tasks_space_assignee_idx" ON "busabase_tasks" USING btree ("space_id","assignee_id","status");--> statement-breakpoint
CREATE INDEX "busabase_tasks_space_requester_idx" ON "busabase_tasks" USING btree ("space_id","requester_id","status");--> statement-breakpoint
CREATE INDEX "busabase_tasks_space_waiting_idx" ON "busabase_tasks" USING btree ("space_id","waiting_on_id","status");--> statement-breakpoint
CREATE INDEX "busabase_tasks_node_idx" ON "busabase_tasks" USING btree ("node_id");--> statement-breakpoint
CREATE INDEX "busabase_tasks_record_idx" ON "busabase_tasks" USING btree ("record_id");--> statement-breakpoint
CREATE INDEX "busabase_tasks_group_idx" ON "busabase_tasks" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "busabase_tasks_source_comment_idx" ON "busabase_tasks" USING btree ("source_comment_id");--> statement-breakpoint
CREATE INDEX "busabase_tasks_due_open_idx" ON "busabase_tasks" USING btree ("due_date") WHERE "busabase_tasks"."closed_at" is null and "busabase_tasks"."due_date" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "busabase_tasks_idempotency_unique" ON "busabase_tasks" USING btree ("space_id","requester_id","idempotency_key") WHERE "busabase_tasks"."idempotency_key" is not null;--> statement-breakpoint
ALTER TABLE "busabase_audit_events" ADD CONSTRAINT "busabase_audit_events_task_id_busabase_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."busabase_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "busabase_change_requests" ADD CONSTRAINT "busabase_change_requests_task_id_busabase_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."busabase_tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "busabase_comments" ADD CONSTRAINT "busabase_comments_task_id_busabase_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."busabase_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "busabase_audit_events_task_created_idx" ON "busabase_audit_events" USING btree ("task_id","created_at") WHERE "busabase_audit_events"."task_id" is not null;--> statement-breakpoint
CREATE INDEX "busabase_change_requests_task_idx" ON "busabase_change_requests" USING btree ("task_id") WHERE "busabase_change_requests"."task_id" is not null;--> statement-breakpoint
CREATE INDEX "busabase_comments_task_created_idx" ON "busabase_comments" USING btree ("task_id","created_at");