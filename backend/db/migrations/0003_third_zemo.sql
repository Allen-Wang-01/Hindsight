ALTER TABLE "sessions" ADD COLUMN "active_run_id" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "active_run_started_at" timestamp with time zone;