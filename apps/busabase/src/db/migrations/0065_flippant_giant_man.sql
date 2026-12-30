ALTER TABLE "busabase_tasks" ADD COLUMN "participant_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "busabase_tasks" ADD COLUMN "closed_by_id" text;--> statement-breakpoint
CREATE INDEX "busabase_tasks_participants_idx" ON "busabase_tasks" USING gin ("participant_ids");