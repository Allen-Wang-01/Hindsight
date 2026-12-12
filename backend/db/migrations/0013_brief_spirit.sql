CREATE TABLE "suggestions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"goal_id" text,
	"source" text NOT NULL,
	"kind" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"facts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"basis" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"actions" jsonb,
	"chat_opener" text,
	"status" text DEFAULT 'active' NOT NULL,
	"dismiss_reason" text,
	"dismiss_note" text,
	"raised_at" timestamp with time zone NOT NULL,
	"snoozed_until" timestamp with time zone,
	"source_session_id" text,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "reflected_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "progress_events" ADD COLUMN "source_suggestion_id" text;--> statement-breakpoint
ALTER TABLE "memory_changes" ADD COLUMN "source_suggestion_id" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "origin_suggestion_id" text;--> statement-breakpoint
ALTER TABLE "suggestions" ADD CONSTRAINT "suggestions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suggestions" ADD CONSTRAINT "suggestions_goal_id_goals_id_fk" FOREIGN KEY ("goal_id") REFERENCES "public"."goals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "suggestions_user_dedupe_key_idx" ON "suggestions" USING btree ("user_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "suggestions_user_status_idx" ON "suggestions" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "suggestions_user_raised_idx" ON "suggestions" USING btree ("user_id","raised_at");