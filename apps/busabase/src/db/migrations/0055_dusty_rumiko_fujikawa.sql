ALTER TYPE "public"."busabase_operation_kind" ADD VALUE 'record_layout_create';--> statement-breakpoint
ALTER TYPE "public"."busabase_operation_kind" ADD VALUE 'record_layout_update';--> statement-breakpoint
ALTER TYPE "public"."busabase_operation_kind" ADD VALUE 'record_layout_delete';--> statement-breakpoint
ALTER TYPE "public"."busabase_operation_kind" ADD VALUE 'record_layout_restore';--> statement-breakpoint
CREATE TABLE "busabase_record_layouts" (
	"id" text PRIMARY KEY NOT NULL,
	"space_id" text NOT NULL,
	"base_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"config" jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"archived_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "busabase_record_layouts" ADD CONSTRAINT "busabase_record_layouts_base_id_busabase_bases_id_fk" FOREIGN KEY ("base_id") REFERENCES "public"."busabase_bases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "busabase_record_layouts_active_name_uniq" ON "busabase_record_layouts" USING btree ("base_id","name") WHERE "busabase_record_layouts"."status" = 'active';--> statement-breakpoint
CREATE INDEX "busabase_record_layouts_base_order_idx" ON "busabase_record_layouts" USING btree ("base_id","status","created_at","id");