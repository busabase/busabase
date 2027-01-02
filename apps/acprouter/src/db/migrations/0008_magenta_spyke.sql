CREATE TABLE "acprouter_grant_consumer_keys" (
	"id" text PRIMARY KEY NOT NULL,
	"grant_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"consumer_key_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"revoked_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "acprouter_grant_consumer_keys" ADD CONSTRAINT "acprouter_grant_consumer_keys_grant_id_acprouter_router_enrollment_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."acprouter_router_enrollment_grants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acprouter_grant_consumer_keys" ADD CONSTRAINT "acprouter_grant_consumer_keys_agent_id_acprouter_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."acprouter_agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acprouter_grant_consumer_keys" ADD CONSTRAINT "acprouter_grant_consumer_keys_consumer_key_id_acprouter_consumer_api_keys_id_fk" FOREIGN KEY ("consumer_key_id") REFERENCES "public"."acprouter_consumer_api_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "acprouter_grant_consumer_keys_key_idx" ON "acprouter_grant_consumer_keys" USING btree ("consumer_key_id");--> statement-breakpoint
CREATE INDEX "acprouter_grant_consumer_keys_grant_idx" ON "acprouter_grant_consumer_keys" USING btree ("grant_id");