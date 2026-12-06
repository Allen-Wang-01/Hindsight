CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
CREATE TABLE "evidence_embeddings" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"source_id" text NOT NULL,
	"goal_id" text,
	"session_id" text,
	"content" text NOT NULL,
	"embedding" vector(1536) NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "goals" ADD COLUMN "progress_summary" text;--> statement-breakpoint
ALTER TABLE "progress_events" ADD COLUMN "summarized_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "summary" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "summarized_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "evidence_embeddings" ADD CONSTRAINT "evidence_embeddings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence_embeddings" ADD CONSTRAINT "evidence_embeddings_goal_id_goals_id_fk" FOREIGN KEY ("goal_id") REFERENCES "public"."goals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence_embeddings" ADD CONSTRAINT "evidence_embeddings_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "evidence_embeddings_kind_source_idx" ON "evidence_embeddings" USING btree ("kind","source_id");--> statement-breakpoint
CREATE INDEX "evidence_embeddings_user_idx" ON "evidence_embeddings" USING btree ("user_id");