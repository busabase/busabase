CREATE TABLE "busabase_folder_focus" (
	"space_id" text NOT NULL,
	"actor_id" text NOT NULL,
	"focus_folder_node_id" text,
	"recent_folder_node_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "busabase_folder_focus_space_id_actor_id_pk" PRIMARY KEY("space_id","actor_id")
);
--> statement-breakpoint
CREATE TABLE "busabase_space_folder_focus_default" (
	"space_id" text PRIMARY KEY NOT NULL,
	"folder_node_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
