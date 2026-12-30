CREATE TABLE "busabase_personal_tasks" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"title" text NOT NULL,
	"note" text,
	"due_date" date,
	"time_zone" text,
	"link" jsonb,
	"follows_task_id" text,
	"done_at" timestamp,
	"source_meta" jsonb,
	"idempotency_key" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "busabase_tasks" ADD COLUMN "assignee_team_id" text;--> statement-breakpoint
CREATE INDEX "busabase_personal_tasks_user_idx" ON "busabase_personal_tasks" USING btree ("user_id","done_at");--> statement-breakpoint
CREATE INDEX "busabase_personal_tasks_due_open_idx" ON "busabase_personal_tasks" USING btree ("due_date") WHERE "busabase_personal_tasks"."done_at" is null and "busabase_personal_tasks"."due_date" is not null;--> statement-breakpoint
CREATE INDEX "busabase_personal_tasks_follows_idx" ON "busabase_personal_tasks" USING btree ("follows_task_id") WHERE "busabase_personal_tasks"."done_at" is null and "busabase_personal_tasks"."follows_task_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "busabase_personal_tasks_idempotency_unique" ON "busabase_personal_tasks" USING btree ("user_id","idempotency_key") WHERE "busabase_personal_tasks"."idempotency_key" is not null;--> statement-breakpoint
CREATE INDEX "busabase_tasks_space_unassigned_idx" ON "busabase_tasks" USING btree ("space_id") WHERE "busabase_tasks"."assignee_id" is null and "busabase_tasks"."closed_at" is null;