ALTER TABLE "busabase_change_requests" ADD COLUMN "reviewer_id" text;--> statement-breakpoint
ALTER TABLE "busabase_change_requests" ADD COLUMN "reviewer_team_id" text;--> statement-breakpoint
ALTER TABLE "busabase_nodes" ADD COLUMN "default_reviewer_id" text;--> statement-breakpoint
ALTER TABLE "busabase_nodes" ADD COLUMN "default_reviewer_team_id" text;