CREATE TABLE "goal_note_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"goal_id" text NOT NULL,
	"version" integer NOT NULL,
	"content" text NOT NULL,
	"source_session_id" text,
	"source_run_id" text,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "goal_notes" (
	"goal_id" text PRIMARY KEY NOT NULL,
	"content" text NOT NULL,
	"version" integer NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"source_session_id" text,
	"source_run_id" text
);
--> statement-breakpoint
ALTER TABLE "goal_note_versions" ADD CONSTRAINT "goal_note_versions_goal_id_goals_id_fk" FOREIGN KEY ("goal_id") REFERENCES "public"."goals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goal_notes" ADD CONSTRAINT "goal_notes_goal_id_goals_id_fk" FOREIGN KEY ("goal_id") REFERENCES "public"."goals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "goal_note_versions_goal_version_idx" ON "goal_note_versions" USING btree ("goal_id","version");--> statement-breakpoint
CREATE INDEX "goal_note_versions_goal_created_idx" ON "goal_note_versions" USING btree ("goal_id","created_at" DESC NULLS LAST);