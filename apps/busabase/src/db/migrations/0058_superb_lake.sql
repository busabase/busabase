ALTER TYPE "public"."busabase_comment_subject" ADD VALUE 'node';--> statement-breakpoint
ALTER TABLE "busabase_comments" ADD COLUMN "node_id" text;--> statement-breakpoint
ALTER TABLE "busabase_comments" ADD COLUMN "root_comment_id" text;--> statement-breakpoint
ALTER TABLE "busabase_comments" ADD COLUMN "source_meta" jsonb;--> statement-breakpoint
ALTER TABLE "busabase_comments" ADD COLUMN "resolved_at" timestamp;--> statement-breakpoint
ALTER TABLE "busabase_comments" ADD COLUMN "resolved_by" text;--> statement-breakpoint
ALTER TABLE "busabase_comments" ADD COLUMN "edited_at" timestamp;--> statement-breakpoint
ALTER TABLE "busabase_comments" ADD COLUMN "deleted_at" timestamp;--> statement-breakpoint
ALTER TABLE "busabase_comments" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "busabase_comments" ADD CONSTRAINT "busabase_comments_node_id_busabase_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."busabase_nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "busabase_comments_node_created_idx" ON "busabase_comments" USING btree ("node_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "busabase_comments_idempotency_unique" ON "busabase_comments" USING btree ("space_id","author_id","idempotency_key") WHERE "busabase_comments"."idempotency_key" is not null;